import 'dart:async';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';

import '../core/analytics_core.dart';
import '../core/tree.dart';
import 'render_tree_reader.dart';

class _Shown {
  _Shown(this.screen, this.hash, this.built);
  final String screen;
  final String hash;
  final BuiltTree built;
}

class _Track {
  _Track(this.node, this.handle, this.x, this.y);
  final String node;
  final Object? handle;
  double x;
  double y;
  int startedAt = 0;
  List<List<double>> samples = <List<double>>[];
}

/// A finger (or mouse button) as reported by the engine, before any widget
/// sees the event.
typedef PointerListener = void Function(
    ui.PointerData data, Offset position, int pointer);

/// Sends the layout and style of each settled screen (protocol §4e), places
/// taps on it and follows scrolling. Reads only; needs nothing in the app's
/// widget tree. Package-internal.
class ScreenCapturer {
  ScreenCapturer(this._core, {required this.trees, this.onPointer}) {
    final dispatcher = ui.PlatformDispatcher.instance;
    _previous = dispatcher.onPointerDataPacket;
    _ours = (ui.PointerDataPacket packet) {
      _onPacket(packet);
      _previous?.call(packet);
    };
    dispatcher.onPointerDataPacket = _ours;
  }

  final AnalyticsCore _core;

  /// Whether screen trees are captured (`setup(screenTrees: ...)`).
  final bool trees;
  final PointerListener? onPointer;

  final RenderTreeReader _reader = RenderTreeReader();
  final Set<Timer> _timers = <Timer>{};
  ui.PointerDataPacketCallback? _previous;
  ui.PointerDataPacketCallback? _ours;

  _Shown? _shown;

  /// Runs for a second after a tree was sent: no new one for that screen.
  Timer? _cooldown;
  Timer? _poll;
  String? _trackedScreen;
  List<_Track> _tracks = const <_Track>[];
  final Set<int> _touching = <int>{};
  int _still = 0;
  bool _moved = false;
  bool _disposed = false;

  static int _now() => DateTime.now().millisecondsSinceEpoch;

  RenderView? get _view {
    for (final v in RendererBinding.instance.renderViews) {
      if (v.hasConfiguration && !v.size.isEmpty) return v;
    }
    return null;
  }

  /// Another screen (or consent): what was captured no longer describes what
  /// is visible.
  void onScreen() {
    _endScroll();
    _shown = null;
    // Settled, then again for content that loads late. Identical screens are
    // not sent twice.
    _schedule(const <int>[400, 1500, 3500]);
  }

  void _schedule(List<int> delaysMs) {
    if (_disposed || !trees || !_core.wantsTree) return;
    _cancelTimers();
    for (final ms in delaysMs) {
      late final Timer t;
      t = Timer(Duration(milliseconds: ms), () {
        _timers.remove(t);
        _capture();
      });
      _timers.add(t);
    }
  }

  void _cancelTimers() {
    for (final t in _timers) {
      t.cancel();
    }
    _timers.clear();
  }

  /// Reads the screen now; at most one new tree per second per screen.
  void _capture() {
    try {
      if (_disposed || !trees || !_core.wantsTree) return;
      final screen = _core.currentScreen!;
      final view = _view;
      if (view == null) return;
      if (_shown?.screen == screen && (_cooldown?.isActive ?? false)) {
        if (_timers.isEmpty) _schedule(const <int>[1000]);
        return;
      }
      final source = _reader.read(view);
      if (source == null) return;
      final built = buildTree(source, view.size.width, view.size.height);
      final r = _core.screenTree(built.viewport, built.nodes);
      if (r != null) {
        _shown = _Shown(screen, r.hash, built);
        if (r.sent) {
          _cooldown?.cancel();
          _cooldown = Timer(const Duration(seconds: 1), () {});
        }
      }
    } catch (_) {
      // A Flutter version we cannot read must never affect the app.
    }
  }

  _Shown? _current() {
    if (!trees || !_core.wantsTree) return null;
    final screen = _core.currentScreen;
    // Touched before the screen settled: read it now, while it still shows.
    if (_shown?.screen != screen) _capture();
    return _shown?.screen == screen ? _shown : null;
  }

  /// Where a window point (logical px) lies on the captured screen.
  TreeHit? hit(Offset p) {
    try {
      final s = _current();
      return s?.built.hit(p.dx, p.dy, s.hash, RenderTreeReader.box);
    } catch (_) {
      return null;
    }
  }

  /// The tap may change the screen.
  void afterTap() => _schedule(const <int>[450, 1600]);

  // ---- pointers and scrolling ---------------------------------------------

  void _onPacket(ui.PointerDataPacket packet) {
    try {
      final view = _view;
      if (view == null) return;
      final ratio = view.flutterView.devicePixelRatio;
      for (final d in packet.data) {
        if (d.viewId != view.flutterView.viewId) continue;
        switch (d.change) {
          case ui.PointerChange.down:
            _touching.add(d.pointerIdentifier);
            _watchScroll();
          case ui.PointerChange.up:
          case ui.PointerChange.cancel:
          case ui.PointerChange.remove:
            _touching.remove(d.pointerIdentifier);
          default:
            // Mouse wheel and trackpad.
            if (d.signalKind == ui.PointerSignalKind.scroll ||
                d.change == ui.PointerChange.panZoomUpdate) {
              _watchScroll();
            }
        }
        onPointer?.call(
            d, Offset(d.physicalX, d.physicalY) / ratio, d.pointerIdentifier);
      }
    } catch (_) {
      // Never break the host app's input handling.
    }
  }

  void _watchScroll() {
    _still = 0;
    if (_trackedScreen != null) return;
    final s = _current();
    if (s == null) return;
    final tracks = <_Track>[];
    for (var i = 0; i < s.built.nodes.length; i++) {
      final n = s.built.nodes[i];
      if (n['sy'] == null) continue;
      final handle = s.built.handles[i];
      final at = RenderTreeReader.offset(handle);
      if (at == null) continue;
      tracks.add(_Track(n['id']! as String, handle, at.$1, at.$2));
    }
    if (tracks.isEmpty) return;
    _tracks = tracks;
    _trackedScreen = s.screen;
    _moved = false;
    _poll =
        Timer.periodic(const Duration(milliseconds: 100), (_) => _pollScroll());
  }

  void _pollScroll() {
    final screen = _trackedScreen;
    if (screen == null) return;
    try {
      var moving = false;
      final now = _now();
      for (final t in _tracks) {
        final at = RenderTreeReader.offset(t.handle);
        if (at == null) continue;
        final (x, y) = at;
        if ((x - t.x).abs() < 1 && (y - t.y).abs() < 1) continue;
        moving = true;
        _moved = true;
        if (t.samples.isEmpty) {
          t.startedAt = now - 100;
          t.samples.add(<double>[0, t.y, t.x]);
        }
        t.samples.add(<double>[(now - t.startedAt).toDouble(), y, x]);
        t.x = x;
        t.y = y;
        if (t.samples.length >= 50) _flush(screen, t);
      }
      _still = moving ? 0 : _still + 1;
      if (_still >= 5 && _touching.isEmpty) _endScroll();
    } catch (_) {
      _endScroll();
    }
  }

  void _flush(String screen, _Track t) {
    if (t.samples.isNotEmpty) {
      _core.scrollSample(screen, t.node, t.startedAt, t.samples);
    }
    t.samples = <List<double>>[];
  }

  void _endScroll() {
    final screen = _trackedScreen;
    if (screen == null) return;
    _trackedScreen = null;
    _poll?.cancel();
    _poll = null;
    for (final t in _tracks) {
      _flush(screen, t);
    }
    _tracks = const <_Track>[];
    // Scrolling builds new rows.
    if (_moved && _core.currentScreen == screen) _schedule(const <int>[300]);
  }

  /// Before the final flush of a session in the foreground.
  void onBackground() => _endScroll();

  void dispose() {
    _endScroll();
    _disposed = true;
    _cancelTimers();
    _cooldown?.cancel();
    final dispatcher = ui.PlatformDispatcher.instance;
    if (identical(dispatcher.onPointerDataPacket, _ours)) {
      dispatcher.onPointerDataPacket = _previous;
    }
  }
}
