import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:flutter/scheduler.dart';

import '../core/analytics_core.dart';

/// A frame whose total span exceeds this is slow (protocol §4d).
const Duration kSlowFrameThreshold = Duration(microseconds: 16700);

/// A frame whose total span exceeds this is frozen (protocol §4d).
const Duration kFrozenFrameThreshold = Duration(milliseconds: 700);

/// Startups longer than this are treated as bogus (e.g. a wrong `appStart`).
const Duration _kMaxStartup = Duration(minutes: 10);

/// Startup time (`startup_summary`) and per-screen frame statistics
/// (`frame_summary`) for the `Pixelfree` singleton. Package-internal.
///
/// Nothing here sends anything by itself: the core applies the consent
/// rules (both events need `diagnostics`; `frame_summary` also needs
/// `analytics` because it carries the screen).
class PerformanceMonitor {
  PerformanceMonitor(
    this.core, {
    required Stopwatch sinceSetup,
    int startOffsetMs = 0,
    SchedulerBinding? binding,
    bool listenToTimings = true,
  })  : _sinceSetup = sinceSetup,
        _startOffsetMs = startOffsetMs,
        _binding = binding ?? SchedulerBinding.instance {
    if (listenToTimings) {
      _binding.addTimingsCallback(_onTimings);
      _listening = true;
    }
  }

  final AnalyticsCore core;
  final Stopwatch _sinceSetup;
  final int _startOffsetMs;
  final SchedulerBinding _binding;
  bool _listening = false;
  bool _disposed = false;

  // ---- startup -------------------------------------------------------------
  bool _firstScreenSeen = false;
  int? _startupMs;
  bool _startupSent = false;

  // ---- frames --------------------------------------------------------------
  String? _visitScreen;
  final Stopwatch _visit = Stopwatch();
  int _frames = 0;
  int _slow = 0;
  int _frozen = 0;
  bool _inBackground = false;

  /// Measured startup in ms (null until the first screen was shown).
  @visibleForTesting
  int? get startupMs => _startupMs;

  /// Call **before** the core switches to [nextScreen]: closes the current
  /// screen visit (emitting its `frame_summary`) if the screen changes.
  void willShowScreen(String nextScreen) {
    if (_disposed) return;
    if (_visitScreen != null && _visitScreen != nextScreen) _endVisit();
  }

  /// Call **after** the core recorded a screen.
  void didShowScreen() {
    if (_disposed) return;
    final screen = core.currentScreen;
    if (screen != _visitScreen) {
      _visitScreen = screen;
      _resetCounters();
    }
    if (!_firstScreenSeen) {
      _firstScreenSeen = true;
      // "First screen shown" = the end of the first frame that includes it.
      _binding.addPostFrameCallback((_) => _measureStartup());
      _binding.ensureVisualUpdate();
    }
  }

  void _measureStartup() {
    if (_disposed || _startupMs != null) return;
    final ms = _startOffsetMs + _sinceSetup.elapsedMilliseconds;
    if (ms < 0 || ms > _kMaxStartup.inMilliseconds) return;
    _startupMs = ms;
    maybeSendStartup();
  }

  /// Sends the cold `startup_summary` once, as soon as it is measured and
  /// `diagnostics` consent is granted (which may be much later).
  void maybeSendStartup() {
    final ms = _startupMs;
    if (_disposed || _startupSent || ms == null) return;
    if (!core.consent.diagnostics) return;
    _startupSent = true;
    core.startup(ms, 'cold');
  }

  /// App hidden: close the visit (before the core's `app_background`, so the
  /// summary goes out with the background flush) and stop counting.
  void onBackground() {
    if (_disposed || _inBackground) return;
    _endVisit();
    _inBackground = true;
    _visit.stop();
  }

  /// App visible again: a new visit of the same screen starts.
  void onForeground() {
    if (_disposed || !_inBackground) return;
    _inBackground = false;
    _resetCounters();
  }

  void _onTimings(List<ui.FrameTiming> timings) {
    try {
      addFrameDurations(timings.map((t) => t.totalSpan));
    } catch (_) {}
  }

  /// Counts frames for the current visit. Test seam for real `FrameTiming`s.
  @visibleForTesting
  void addFrameDurations(Iterable<Duration> totalSpans) {
    if (_disposed || _inBackground || _visitScreen == null) return;
    // Nothing is counted without the consents the summary would need.
    final c = core.consent;
    if (!c.diagnostics || !c.analytics) return;
    for (final d in totalSpans) {
      _frames++;
      if (d > kSlowFrameThreshold) _slow++;
      if (d > kFrozenFrameThreshold) _frozen++;
    }
  }

  void _endVisit() {
    if (_frames > 0 &&
        _visitScreen != null &&
        core.currentScreen == _visitScreen) {
      core.frames(_frames, _slow, _frozen, _visit.elapsedMilliseconds);
    }
    _resetCounters();
  }

  void _resetCounters() {
    _frames = 0;
    _slow = 0;
    _frozen = 0;
    _visit
      ..reset()
      ..start();
  }

  void dispose() {
    if (_disposed) return;
    _disposed = true;
    if (_listening) {
      _binding.removeTimingsCallback(_onTimings);
      _listening = false;
    }
    _visit.stop();
  }
}
