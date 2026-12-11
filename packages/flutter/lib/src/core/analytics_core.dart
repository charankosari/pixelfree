// AnalyticsCore — the pure-Dart heart of the SDK.
//
// No package:flutter imports allowed here. The Flutter bindings in
// lib/src/flutter/ only translate framework callbacks into calls on this
// class.
//
// Contract: protocol/README.md, protocol/consent.md and the conformance
// scenarios in protocol/fixtures/conformance/.

import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'backoff.dart';
import 'config.dart';
import 'consent.dart';
import 'interfaces.dart';
import 'layout.dart';
import 'network.dart';
import 'queue.dart';
import 'tree.dart';
import 'validator.dart';

const String kSdkName = 'pixelfree-flutter';
const String kSdkVersion = '0.1.0';
const int kProtocolVersion = 1;

class _Session {
  _Session(this.id, {required this.analytics});

  final String id;

  /// `false` for a diagnostics-only session (has an id, no session_start).
  final bool analytics;

  int seq = 0;

  /// Screen id of the last `screen_view` emitted in this session; becomes
  /// the next `prev_screen_id`.
  String? lastScreen;

  /// Signature of the last `layout_keyframe` emitted per screen in this
  /// session (dedupe, protocol §4b rule 4). A new session starts empty.
  final Map<String, String> lastKeyframe = <String, String>{};

  /// Hash of the last `screen_tree` per screen in this session (§4e).
  final Map<String, String> lastTree = <String, String>{};
}

/// Positions are replay data: kept only with replay consent.
void _stripPosition(Map<String, Object?> event) {
  for (final k in const ['x', 'y', 'node', 'nx', 'ny', 'tree_hash']) {
    event.remove(k);
  }
}

class AnalyticsCore {
  AnalyticsCore(
    this.config, {
    required Transport transport,
    required KeyValueStorage storage,
    required DeviceInfo deviceInfo,
    Clock? clock,
    IdGenerator? idGenerator,
    Random? random,
    void Function(String message)? logger,
  })  : _transport = transport,
        _storage = storage,
        _deviceInfo = deviceInfo,
        _clock = clock ?? systemClock,
        _ids = idGenerator ?? RandomIdGenerator(),
        _random = random ?? Random(),
        _logger = logger ?? _printLogger {
    _foregroundSince = _clock();
    if (!RegExp(r'^pk_[A-Za-z0-9_]{4,64}$').hasMatch(config.projectKey)) {
      _log(
          'projectKey "${config.projectKey}" does not match ^pk_[A-Za-z0-9_]{4,64}\$; '
          'the server will reject batches.');
    }
  }

  final AnalyticsConfig config;
  final Transport _transport;
  final KeyValueStorage _storage;
  DeviceInfo _deviceInfo;
  final Clock _clock;
  final IdGenerator _ids;
  final Random _random;
  final void Function(String) _logger;

  // ---- state -------------------------------------------------------------
  Consent _consent = Consent.none;
  bool _consentSetBeforeInit = false;
  bool _initStarted = false;
  bool _initCompleted = false;
  bool _disposed = false;
  String? _anonId;
  _Session? _session;

  /// Current screen, kept in memory only (never persisted) so a session that
  /// starts later can emit the right `screen_view`.
  String? _currentScreen;
  String? _currentLayout;

  bool _inBackground = false;
  int? _backgroundAt;
  late int _foregroundSince;

  final EventQueue _queue = EventQueue();

  /// Unsent events of an earlier run were loaded.
  bool _restored = false;

  // ---- sending -----------------------------------------------------------
  Future<void>? _draining;
  bool _rerunRequested = false;
  bool _rerunExplicit = false;
  int _consecutiveFailures = 0;
  int _nextRetryAtMs = 0;
  int _rateLimitedUntilMs = 0;
  bool _paused = false;
  Timer? _timer;
  Future<void> _persistChain = Future<void>.value();
  Timer? _persistDebounce;

  // ---- health counters (never sent in v1) --------------------------------
  int _droppedInvalid = 0;
  int _droppedOverflow = 0;
  int _droppedByServer = 0;
  int _discardedOnRestore = 0;

  /// Events dropped by local validation.
  int get droppedInvalid => _droppedInvalid;

  /// Events dropped because the queue overflowed.
  int get droppedOverflow => _droppedOverflow;

  /// Events dropped because the server answered 400/401/unsplittable 413
  /// (`sdk_dropped` in the protocol).
  int get droppedByServer => _droppedByServer;

  Consent get consent => _consent;
  String? get anonId => _anonId;
  String? get currentScreen => _currentScreen;
  int get queueLength => _queue.length;

  /// True after a 401: sending is paused for the lifetime of this instance.
  bool get isSendingPaused => _paused;

  String get _consentKey => 'pixelfree.${config.projectKey}.consent';
  String get _anonIdKey => 'pixelfree.${config.projectKey}.anon_id';
  String get _queueKey => 'pixelfree.${config.projectKey}.queue';

  // ========================================================================
  // Public API — none of these may throw into host-app code.
  // ========================================================================

  /// Loads persisted consent + anon id. If a stored analytics grant exists a
  /// session is started immediately.
  Future<void> init() async {
    if (_initStarted || _disposed) return;
    _initStarted = true;
    try {
      String? storedConsent;
      String? storedAnon;
      String? storedQueue;
      try {
        storedConsent = await _storage.get(_consentKey);
        storedAnon = await _storage.get(_anonIdKey);
        storedQueue = await _storage.get(_queueKey);
      } catch (e) {
        _log('storage read failed: $e');
      }
      if (_disposed) return;
      _foregroundSince = _now();
      final validStoredAnon =
          (storedAnon != null && isUuid(storedAnon)) ? storedAnon : null;
      if (_consentSetBeforeInit) {
        // An explicit setConsent() before/while init ran wins over the
        // stored value; events may already be queued under the in-memory
        // anon id, so only adopt the stored one if we have none.
        if (_anonId == null && validStoredAnon != null && _consent.any) {
          _anonId = validStoredAnon;
        }
        _restoreQueue(storedQueue);
        return;
      }
      _consent = Consent.decode(storedConsent);
      if (validStoredAnon != null) _anonId = validStoredAnon;
      // Restore unsent events before anything new is captured.
      _restoreQueue(storedQueue);
      if (_consent.any && _anonId == null) {
        _anonId = _ids.newId();
        _persistAnonId();
      }
      if (_consent.analytics) _startAnalyticsSession();
      _updateTimer();
    } catch (e) {
      _log('init failed: $e');
    } finally {
      _initCompleted = true;
      // Left over from the last time the app was used: send now.
      if (_restored && !_queue.isEmpty) _scheduleDrain(explicit: true);
      if (_discardedOnRestore > 0) _persistQueue(immediate: true);
    }
  }

  /// Applies a new consent state (see protocol/consent.md transitions).
  /// State changes happen synchronously; the returned future completes when
  /// the decision has been persisted.
  Future<void> setConsent(Consent next) {
    if (_disposed) return Future<void>.value();
    try {
      if (!_initCompleted) _consentSetBeforeInit = true;
      final prev = _consent;
      _consent = next;
      if (prev != next) {
        _applyConsentTransition(prev, next);
      }
      _persistConsent();
      _persistQueue(immediate: true);
      _updateTimer();
    } catch (e) {
      _log('setConsent failed: $e');
    }
    return _persistChain;
  }

  /// Records the current screen. Always remembered in memory; a
  /// `screen_view` is emitted only with analytics consent.
  void screen(String screenId, {String? layoutId}) => _guard('screen', () {
        if (!isIdentifier(screenId) ||
            (layoutId != null && !isIdentifier(layoutId))) {
          // Don't attribute later events to a stale screen.
          _currentScreen = null;
          _currentLayout = null;
          if (_consent.analytics) {
            _countInvalid('screen_view', 'invalid screen/layout id');
          }
          return;
        }
        _currentScreen = screenId;
        _currentLayout = layoutId;
        if (!_consent.analytics) return;
        _emitScreenView();
      });

  /// Records a completed tap. [x]/[y] are normalized 0..1 viewport
  /// coordinates and [hit] the position on the screen tree (§4e); they are
  /// validated, then attached only if replay consent is granted.
  void tap(String targetId, {double? x, double? y, TreeHit? hit}) =>
      _guard('tap', () {
        if (!_consent.analytics || _isSensitiveScreen) return;
        _emit(
          'tap',
          'analytics',
          <String, Object?>{
            'target_id': targetId,
            'x': x,
            'y': y,
            'node': hit?.node,
            'nx': hit?.nx,
            'ny': hit?.ny,
            'tree_hash': hit?.treeHash,
          },
          stripCoordinates: !_consent.effectiveReplay,
        );
      });

  /// Records a layout keyframe (protocol §4b) for the current screen: where
  /// the developer-registered components are, as viewport-normalized
  /// geometry. [viewportWidth]/[viewportHeight] are logical px.
  ///
  /// Requires `analytics` **and** `replay` consent; dropped on sensitive
  /// screens and when no screen is known. Coordinates are rounded to 4
  /// decimals and the viewport to 1 decimal before validation; an invalid
  /// keyframe is dropped entirely; a keyframe identical to the previous one
  /// for the same screen in the same session is skipped.
  void layout({
    required double viewportWidth,
    required double viewportHeight,
    required List<LayoutNode> nodes,
  }) =>
      _guard('layout', () {
        if (!_consent.effectiveReplay || _isSensitiveScreen) return;
        final screenId = _currentScreen;
        if (screenId == null) return;
        final session = _session;
        if (session == null || !session.analytics) return;

        final viewport = <String, Object?>{
          'w': roundTo(viewportWidth, 1),
          'h': roundTo(viewportHeight, 1),
        };
        final nodeMaps = <Map<String, Object?>>[
          for (final n in nodes)
            <String, Object?>{
              'id': n.id,
              'kind': n.kind,
              'x': roundTo(n.x, 4),
              'y': roundTo(n.y, 4),
              'w': roundTo(n.w, 4),
              'h': roundTo(n.h, 4),
            },
        ];
        final err = validateViewport(viewport) ?? validateLayoutNodes(nodeMaps);
        if (err != null) {
          _countInvalid('layout_keyframe', err);
          return;
        }
        final signature =
            jsonEncode(<String, Object?>{'v': viewport, 'n': nodeMaps});
        if (session.lastKeyframe[screenId] == signature) return;
        final ok = _emit('layout_keyframe', 'replay', <String, Object?>{
          'screen_id': screenId,
          'viewport': viewport,
          'nodes': nodeMaps,
        });
        if (ok) session.lastKeyframe[screenId] = signature;
      });

  /// Whether a screen tree would be accepted right now; check before reading
  /// the UI.
  bool get wantsTree =>
      !_disposed &&
      _consent.effectiveReplay &&
      _currentScreen != null &&
      !_isSensitiveScreen &&
      (_session?.analytics ?? false);

  /// Records the whole current screen (protocol §4e), as built by
  /// `buildTree`. Returns null if it was refused; an unchanged screen is not
  /// sent twice in a session.
  TreeResult? screenTree(
      Map<String, Object?> viewport, List<Map<String, Object?>> nodes) {
    TreeResult? result;
    _guard('screenTree', () {
      if (!wantsTree) return;
      final screenId = _currentScreen!;
      final session = _session!;
      final err = validateViewport(viewport) ?? validateTreeNodes(nodes);
      if (err != null) {
        _countInvalid('screen_tree', err);
        return;
      }
      final hash = treeHash(viewport, nodes);
      if (session.lastTree[screenId] == hash) {
        result = TreeResult(hash, sent: false);
        return;
      }
      final ok = _emit('screen_tree', 'replay', <String, Object?>{
        'screen_id': screenId,
        'tree_hash': hash,
        'viewport': viewport,
        'nodes': nodes,
      });
      if (!ok) return;
      session.lastTree[screenId] = hash;
      result = TreeResult(hash, sent: true);
    });
    return result;
  }

  /// Offsets of one scroll container: `[ms since startedAtMs, y, x]`, 1–50
  /// samples (protocol §4e).
  void scrollSample(String screenId, String node, int startedAtMs,
          List<List<double>> samples) =>
      _guard('scrollSample', () {
        if (!_consent.effectiveReplay ||
            config.sensitiveScreens.contains(screenId)) {
          return;
        }
        _emit('scroll_sample', 'replay', <String, Object?>{
          'screen_id': screenId,
          'node': node,
          'ts': startedAtMs,
          'samples': <List<double>>[
            for (final s in samples)
              <double>[roundTo(s[0], 0), roundTo(s[1], 1), roundTo(s[2], 1)],
          ],
        });
      });

  /// Records one coalesced scroll gesture.
  void scroll(String targetId,
          {required double maxOffsetY, required int durationMs}) =>
      _guard('scroll', () {
        if (!_consent.analytics || _isSensitiveScreen) return;
        _emit('scroll_summary', 'analytics', <String, Object?>{
          'target_id': targetId,
          'max_offset_y': maxOffsetY,
          'duration_ms': durationMs,
        });
      });

  /// Records a custom event. Kept on sensitive screens (explicit intent).
  void track(String name, [Map<String, Object?>? props]) => _guard('track', () {
        if (!_consent.analytics) return;
        _emit('custom', 'analytics', <String, Object?>{
          'name': name,
          // Shallow copy so later host mutations don't leak into the queue.
          if (props != null) 'props': Map<String, Object?>.of(props),
        });
      });

  /// Whether a request to [url] would be summarized: `diagnostics` consent
  /// is granted and the URL's host is on [AnalyticsConfig.networkHosts].
  /// Cheap; bindings call it before timing a request.
  bool wantsRequest(String url) {
    try {
      if (_disposed || !_consent.diagnostics || config.networkHosts.isEmpty) {
        return false;
      }
      final host = hostOf(url);
      return host != null && hostAllowed(host, config.networkHosts);
    } catch (_) {
      return false;
    }
  }

  /// HTTP request summary (protocol §4d). Only for allowlisted hosts; the
  /// URL is reduced here to host + route template (never the raw URL,
  /// query or fragment). [status] 0 = network error / no response.
  void request(String method, String url, int status, num durationMs) =>
      _guard('request', () {
        if (!wantsRequest(url)) return;
        final st = status ~/ 100;
        _emit('request_summary', 'diagnostics', <String, Object?>{
          'method': normalizeMethod(method),
          'host': hostOf(url),
          'route': templateRoute(url),
          'status_class': st >= 1 && st <= 5 ? st : 0,
          'duration_ms': _durationMs(durationMs),
        });
      });

  /// Time to first screen (protocol §4d), [startKind] `cold` or `warm`.
  /// Needs `diagnostics` consent.
  void startup(num durationMs, String startKind) => _guard('startup', () {
        if (!_consent.diagnostics) return;
        _emit('startup_summary', 'diagnostics', <String, Object?>{
          'duration_ms': _durationMs(durationMs),
          'start_kind': startKind,
        });
      });

  /// Frame statistics for the current screen visit (protocol §4d). Needs
  /// `diagnostics` consent, and — because the event requires a screen —
  /// `analytics` consent and a known current screen.
  void frames(int frames, int slowFrames, int frozenFrames, num durationMs) =>
      _guard('frames', () {
        if (!_consent.diagnostics) return;
        if (!_consent.analytics || _currentScreen == null) return;
        _emit('frame_summary', 'diagnostics', <String, Object?>{
          'frames': frames,
          'slow_frames': slowFrames,
          'frozen_frames': frozenFrames,
          'duration_ms': _durationMs(durationMs),
        });
      });

  /// Whole milliseconds, never negative (non-finite values fail validation).
  static Object _durationMs(num v) => v.isFinite ? max(0, v.round()) : v;

  /// Records an error *kind*. Never pass messages or stack traces.
  void captureError(String errorType, {required bool handled}) =>
      _guard('captureError', () {
        if (!_consent.diagnostics) return;
        _emit('error_summary', 'diagnostics', <String, Object?>{
          'error_type': errorType,
          'handled': handled,
        });
      });

  /// App is no longer visible.
  void onBackground() => _guard('onBackground', () {
        if (_inBackground) return;
        _inBackground = true;
        final now = _now();
        _backgroundAt = now;
        if (_consent.analytics) {
          _emit('app_background', 'analytics', <String, Object?>{
            'foreground_ms': max(0, now - _foregroundSince),
          });
        }
        // App opened/backgrounded: send now, skipping retry backoff (429 still honoured),
        // so events queued while offline don't wait minutes once the network is back.
        if (config.sendOnBackground && !_queue.isEmpty) {
          _scheduleDrain(explicit: true);
        }
        _persistQueue(immediate: true);
      });

  /// App is visible again.
  void onForeground() => _guard('onForeground', () {
        if (!_inBackground) return;
        _inBackground = false;
        final now = _now();
        final bgAt = _backgroundAt;
        _backgroundAt = null;
        if (bgAt != null && now - bgAt >= config.sessionTimeoutMs) {
          _session = null; // ends analytics and diagnostics-only sessions
        }
        if (_consent.analytics) {
          final s = _session;
          if (s == null || !s.analytics) {
            _startAnalyticsSession(fromForeground: true);
          } else {
            _emit('app_foreground', 'analytics', const <String, Object?>{});
          }
        }
        _foregroundSince = now;
        // Back from a failed upload (e.g. offline spell): retry now instead of waiting out backoff.
        // Also sends what was only saved when the app was closed.
        if ((_nextRetryAtMs > 0 || !config.sendOnBackground) &&
            !_queue.isEmpty) {
          _scheduleDrain(explicit: true);
        }
      });

  /// Sends everything queued now. Retries a failed batch immediately
  /// (ignoring backoff) but respects a 429 `Retry-After` window and a 401
  /// pause. Never throws.
  Future<void> flush() async {
    if (_disposed) return;
    try {
      await _scheduleDrain(explicit: true);
    } catch (e) {
      _log('flush failed: $e');
    }
  }

  /// Logout: rotates `anon_id` and starts a new session (if analytics is
  /// granted). Already-queued events keep their old anon id and are sent in
  /// separate batches.
  Future<void> reset() {
    if (_disposed) return Future<void>.value();
    try {
      _session = null;
      if (_consent.any) {
        _anonId = _ids.newId();
      } else {
        _anonId = null;
      }
      _persistAnonId();
      if (_consent.analytics) _startAnalyticsSession();
      _persistQueue(immediate: true);
    } catch (e) {
      _log('reset failed: $e');
    }
    return _persistChain;
  }

  /// Completes when no send is in flight / scheduled and pending storage
  /// writes are done. Intended for tests.
  Future<void> idle() async {
    while (_draining != null) {
      try {
        await _draining;
      } catch (_) {}
    }
    try {
      await _persistChain;
    } catch (_) {}
  }

  /// Replaces device context (e.g. once the first frame has a real size).
  void updateDeviceInfo(DeviceInfo info) => _deviceInfo = info;

  /// Stops timers; all further calls are no-ops.
  /// Does not flush or persist: a process kill does neither.
  void dispose() {
    _disposed = true;
    _timer?.cancel();
    _timer = null;
    _persistDebounce?.cancel();
    _persistDebounce = null;
  }

  // ========================================================================
  // Consent transitions
  // ========================================================================

  void _applyConsentTransition(Consent prev, Consent next) {
    // --- revocations -------------------------------------------------------
    if (prev.analytics && !next.analytics) {
      // Purge analytics + replay, end the session locally (no event).
      _queue.removeWhere(
          (e) => e.purpose == 'analytics' || e.purpose == 'replay');
      _session = null;
    } else if (prev.effectiveReplay && !next.effectiveReplay) {
      _queue.removeWhere((e) => e.purpose == 'replay');
      for (final e in _queue.items) {
        if (e.type == 'tap') {
          _stripPosition(e.event);
        }
      }
    }
    if (prev.diagnostics && !next.diagnostics) {
      _queue.removeWhere((e) => e.purpose == 'diagnostics');
      final s = _session;
      if (s != null && !s.analytics) _session = null;
    }

    // --- grants ------------------------------------------------------------
    if (next.any && _anonId == null) {
      _anonId = _ids.newId();
      _persistAnonId();
    }
    if (!prev.analytics && next.analytics) {
      // A (re-)grant always starts a fresh session, replacing any
      // diagnostics-only one.
      _session = null;
      _startAnalyticsSession();
    }
  }

  // ========================================================================
  // Sessions & event construction
  // ========================================================================

  bool get _isSensitiveScreen {
    final s = _currentScreen;
    return s != null && config.sensitiveScreens.contains(s);
  }

  void _startAnalyticsSession({bool fromForeground = false}) {
    _session = _Session(_ids.newId(), analytics: true);
    _foregroundSince = _now();
    _emit('session_start', 'analytics', const <String, Object?>{});
    if (fromForeground) {
      _emit('app_foreground', 'analytics', const <String, Object?>{});
    }
    if (_currentScreen != null) _emitScreenView();
  }

  void _emitScreenView() {
    final screenId = _currentScreen;
    final s = _session;
    if (screenId == null || s == null || !s.analytics) return;
    final ok = _emit('screen_view', 'analytics', <String, Object?>{
      'screen_id': screenId,
      'prev_screen_id': s.lastScreen,
      'layout_id': _currentLayout,
      if (config.sensitiveScreens.contains(screenId)) 'sensitive': true,
    });
    if (ok) s.lastScreen = screenId;
  }

  _Session? _sessionFor(String purpose) {
    final s = _session;
    if (purpose == 'diagnostics') {
      return s ?? (_session = _Session(_ids.newId(), analytics: false));
    }
    return (s != null && s.analytics) ? s : null;
  }

  /// Builds, validates and enqueues one event. Returns true if enqueued.
  /// `seq` is only consumed by events that are actually enqueued.
  bool _emit(
    String type,
    String purpose,
    Map<String, Object?> fields, {
    bool stripCoordinates = false,
  }) {
    final anonId = _anonId;
    if (anonId == null) return false;
    final session = _sessionFor(purpose);
    if (session == null) return false;

    final event = <String, Object?>{
      'id': _ids.newId(),
      'type': type,
      'session_id': session.id,
      'seq': session.seq + 1,
      'ts': _now(),
      'purpose': purpose,
      // Current screen as context; for diagnostics only when analytics
      // consent is also granted (navigation is an analytics signal).
      if (_currentScreen != null &&
          (purpose == 'analytics' || _consent.analytics))
        'screen_id': _currentScreen,
    };
    fields.forEach((k, v) {
      if (v == null) {
        event.remove(k);
      } else {
        event[k] = v;
      }
    });

    // Validate the raw input (incl. coordinates) before stripping, so an
    // out-of-range x drops the event even without replay consent.
    final err = validateEvent(event);
    if (err != null) {
      _countInvalid(type, err);
      return false;
    }
    if (stripCoordinates) {
      _stripPosition(event);
    }

    session.seq++;
    final dropped = _queue.add(QueuedEvent(event, anonId), config.maxQueueSize);
    if (dropped > 0) {
      _droppedOverflow += dropped;
      _log('queue full: dropped $dropped oldest event(s)');
    }
    if (_queue.length >= config.flushAt) _scheduleDrain(explicit: false);
    _persistQueue(immediate: false);
    return true;
  }

  void _countInvalid(String type, String reason) {
    _droppedInvalid++;
    _log('dropped invalid $type event: $reason');
  }

  // ========================================================================
  // Sending
  // ========================================================================

  /// One drain loop at a time ⇒ at most one request in flight. Requests that
  /// arrive while draining are folded into a re-run of the loop.
  Future<void> _scheduleDrain({required bool explicit}) {
    if (_disposed) return Future<void>.value();
    if (!explicit && _inBackground && !config.sendOnBackground) {
      return Future<void>.value();
    }
    final running = _draining;
    if (running != null) {
      _rerunRequested = true;
      if (explicit) _rerunExplicit = true;
      return running;
    }
    final f = _drainLoop(explicit);
    _draining = f;
    f.whenComplete(() {
      if (identical(_draining, f)) _draining = null;
    });
    return f;
  }

  Future<void> _drainLoop(bool explicit) async {
    var isExplicit = explicit;
    try {
      while (true) {
        _rerunRequested = false;
        _rerunExplicit = false;
        await _drainPass(isExplicit);
        if (!_rerunRequested || _disposed) break;
        isExplicit = _rerunExplicit;
      }
    } catch (e) {
      _log('drain failed: $e');
    }
  }

  Future<void> _drainPass(bool explicit) async {
    // Events captured while this is uploading wait for the next round instead
    // of following one by one.
    final last = _queue.isEmpty ? null : _queue.items.last;
    while (!_disposed && !_paused) {
      final now = _now();
      if (now < _rateLimitedUntilMs) return;
      if (!explicit && now < _nextRetryAtMs) return;
      final batch = _queue.nextBatch(config.maxBatchSize, _ids.newId);
      if (batch == null || batch.entries.isEmpty) return;

      final envelope = _buildEnvelope(batch, now);
      TransportResult result;
      try {
        result = await _transport.send(envelope);
      } catch (e) {
        _log('transport error: $e');
        result = const TransportResult(0);
      }
      if (!_handleResult(batch, result)) return;
      if (_queue.length < config.flushAt &&
          (last == null || !_queue.containsEntry(last))) {
        return;
      }
    }
  }

  Map<String, dynamic> _buildEnvelope(PendingBatch batch, int now) {
    return <String, dynamic>{
      'protocol_version': kProtocolVersion,
      'project_key': config.projectKey,
      'batch_id': batch.batchId,
      'sent_at': now,
      'sdk': <String, Object?>{'name': kSdkName, 'version': kSdkVersion},
      'app': <String, Object?>{
        'version': config.appVersion,
        if (config.appBuild != null) 'build': config.appBuild,
      },
      'device': _deviceInfo.toJson(),
      'anon_id': batch.anonId,
      // Copies: the queued maps may still be mutated (x/y strip) while this
      // request is in flight.
      'events': batch.entries
          .map((e) => Map<String, Object?>.of(e.event))
          .toList(growable: false),
    };
  }

  /// Applies the server's answer and persists the resulting queue immediately
  /// (a kill right after an acknowledged send must not resend it).
  bool _handleResult(PendingBatch batch, TransportResult r) {
    final cont = _applyResult(batch, r);
    _persistQueue(immediate: true);
    return cont;
  }

  bool _applyResult(PendingBatch batch, TransportResult r) {
    final code = r.statusCode;
    if (code >= 200 && code < 300) {
      _queue.removeEntries(batch.entries);
      _consecutiveFailures = 0;
      _nextRetryAtMs = 0;
      return true;
    }
    switch (code) {
      case 400:
        _droppedByServer += _queue.removeEntries(batch.entries);
        _log('batch ${batch.batchId} rejected (400); dropped');
        return true;
      case 401:
        _droppedByServer += _queue.removeEntries(batch.entries);
        _paused = true;
        _log('project key rejected (401); sending paused');
        return false;
      case 413:
        final remaining =
            batch.entries.where(_queue.containsEntry).toList(growable: false);
        if (remaining.length <= 1) {
          _droppedByServer += _queue.removeEntries(remaining);
          _log('single event too large (413); dropped');
          return true;
        }
        final half = (remaining.length + 1) ~/ 2;
        final a = _ids.newId();
        final b = _ids.newId();
        for (var i = 0; i < remaining.length; i++) {
          remaining[i].batchId = i < half ? a : b;
        }
        return true;
      case 429:
        final wait = r.retryAfter?.inMilliseconds ?? kDefaultRetryAfterMs;
        _rateLimitedUntilMs = _now() + max(0, wait);
        _log('rate limited (429); retrying in ${wait}ms');
        return false;
      default:
        if (code >= 400 && code < 500 && code != 408) {
          // Other client errors will not succeed on retry (protocol §1).
          _droppedByServer += _queue.removeEntries(batch.entries);
          _log('batch ${batch.batchId} rejected ($code); dropped');
          return true;
        }
        // 5xx, 408 and network error (0): transient.
        _consecutiveFailures++;
        final delay = computeBackoffMs(_consecutiveFailures, _random);
        _nextRetryAtMs = _now() + delay;
        _log('send failed ($code); retry #$_consecutiveFailures in ${delay}ms');
        return false;
    }
  }

  void _updateTimer() {
    final want = !_disposed && config.flushIntervalMs > 0 && _consent.any;
    if (!want) {
      _timer?.cancel();
      _timer = null;
      return;
    }
    _timer ??= Timer.periodic(
      Duration(milliseconds: config.flushIntervalMs),
      (_) => _guard('timer', () {
        if (!_queue.isEmpty) _scheduleDrain(explicit: false);
      }),
    );
  }

  // ========================================================================
  // Persistence
  // ========================================================================

  void _persistConsent() {
    final value = _consent.encode();
    _enqueueWrite(() => _storage.set(_consentKey, value));
  }

  void _persistAnonId() {
    final value = _anonId;
    _enqueueWrite(() => value == null
        ? _storage.remove(_anonIdKey)
        : _storage.set(_anonIdKey, value));
  }

  /// Saves the unsent queue: immediately for lifecycle/consent/send results,
  /// otherwise debounced (at most 1 s) after enqueues.
  void _persistQueue({required bool immediate}) {
    if (_disposed || !_initCompleted) return;
    if (!immediate) {
      _persistDebounce ??= Timer(const Duration(milliseconds: 1000), () {
        _persistDebounce = null;
        _persistQueue(immediate: true);
      });
      return;
    }
    _persistDebounce?.cancel();
    _persistDebounce = null;
    String json;
    try {
      json = jsonEncode(_queue.toJson());
    } catch (e) {
      _log('queue serialize failed: $e');
      return;
    }
    _enqueueWrite(() => _storage.set(_queueKey, json));
  }

  /// Loads the persisted queue, keeping only purposes still granted.
  /// Discards are counted so init() can re-persist the filtered queue.
  void _restoreQueue(String? raw) {
    if (raw == null || raw.isEmpty) return;
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map || decoded['v'] != kQueueFormat) return;
      final list = decoded['entries'];
      if (list is! List) return;
      final restored = <QueuedEvent>[];
      for (final item in list) {
        if (item is! Map || item['e'] is! Map || item['a'] is! String) {
          _discardedOnRestore++;
          continue;
        }
        final event = Map<String, Object?>.from(item['e'] as Map);
        final purpose = event['purpose'];
        final allowed = purpose == 'diagnostics'
            ? _consent.diagnostics
            : purpose == 'replay'
                ? _consent.effectiveReplay
                : _consent.analytics;
        if (!allowed || event['id'] is! String) {
          _discardedOnRestore++;
          continue;
        }
        if (!_consent.effectiveReplay) {
          _stripPosition(event);
        }
        final q = QueuedEvent(event, item['a'] as String);
        final b = item['b'];
        if (b is String) q.batchId = b;
        restored.add(q);
      }
      _droppedOverflow += _queue.restoreFront(restored, config.maxQueueSize);
      _restored = restored.isNotEmpty;
    } catch (e) {
      _log('stored queue unreadable; discarded: $e');
    }
  }

  /// Serializes writes so the last decision always wins on disk.
  void _enqueueWrite(Future<void> Function() write) {
    _persistChain = _persistChain.then((_) async {
      try {
        await write();
      } catch (e) {
        _log('storage write failed: $e');
      }
    });
  }

  // ========================================================================
  // Helpers
  // ========================================================================

  int _now() => _clock();

  void _guard(String op, void Function() body) {
    if (_disposed) return;
    try {
      body();
    } catch (e) {
      _log('$op failed: $e');
    }
  }

  void _log(String message) {
    if (!config.debug) return;
    try {
      _logger('[pixelfree] $message');
    } catch (_) {}
  }

  static void _printLogger(String message) {
    // ignore: avoid_print
    print(message);
  }
}
