import 'dart:collection';
import 'dart:math' as math;

import 'package:flutter/gestures.dart';
import 'package:flutter/widgets.dart';

import '../core/analytics_core.dart';
import 'layout_scope.dart';
import 'pixelfree.dart';

/// A movement larger than this (logical px) between down and up is a drag,
/// not a tap (protocol §4c).
const double kAutoTapMaxMovement = 10;

/// A press longer than this is a long press, not a tap (protocol §4c).
const Duration kAutoTapMaxDuration = Duration(milliseconds: 600);

// Pointer ids already handled by an explicit `AnalyticsTap`. Flutter pointer
// ids are unique per down/up sequence, so this is exact; bounded so an app
// without an observer doesn't grow it.
final LinkedHashSet<int> _explicitPointers = LinkedHashSet<int>();
const int _kMaxExplicitPointers = 32;

/// Called by `AnalyticsTap` on pointer down so the root observer never
/// double counts that tap. Package-internal.
void markExplicitTapPointer(int pointer) {
  _explicitPointers.add(pointer);
  while (_explicitPointers.length > _kMaxExplicitPointers) {
    _explicitPointers.remove(_explicitPointers.first);
  }
}

class _Down {
  _Down(this.position, this.timeStamp, this.screen, this.boxes);
  final Offset position;
  final Duration timeStamp;
  final String screen;
  final List<({String id, Rect rect})> boxes;
}

/// Auto-captures completed taps anywhere below it (protocol §4c), so you
/// don't have to wrap every button in an `AnalyticsTap`.
///
/// Place it once at the app root, e.g.
///
/// ```dart
/// MaterialApp(
///   navigatorObservers: [PixelfreeNavigatorObserver()],
///   builder: (context, child) => PixelfreeTapObserver(child: child!),
/// )
/// ```
///
/// It is a raw [Listener] with [HitTestBehavior.translucent]: it observes
/// pointer events but never enters the gesture arena, so buttons, gesture
/// detectors and scrolling behave exactly as without it.
///
/// A tap (one pointer, primary button, moved ≤ [kAutoTapMaxMovement] px,
/// released within [kAutoTapMaxDuration], screen unchanged) is recorded as a
/// `tap` whose `target_id` is:
///
/// 1. the id of the **smallest** `PixelfreeNode` / `AnalyticsTap` node
///    registered in the current screen's `PixelfreeLayoutScope` whose box
///    contains the point; otherwise
/// 2. `auto:c<col>r<row>` — the cell of an 8 × 16 grid over the viewport.
///
/// Ids are never derived from text, semantics labels or widget names. Taps
/// already recorded by an `AnalyticsTap` are skipped. Nothing is measured or
/// recorded without `analytics` consent; the core drops taps on sensitive
/// screens and strips the coordinates unless `replay` consent is granted.
///
/// Disable globally with `Pixelfree.setup(..., autocaptureTaps: false)` or
/// per instance with [enabled].
class PixelfreeTapObserver extends StatefulWidget {
  const PixelfreeTapObserver({
    super.key,
    required this.child,
    this.enabled = true,
    this.core,
  });

  final Widget child;

  /// Set false to turn this observer off.
  final bool enabled;

  /// Defaults to `Pixelfree.core` (then also honouring
  /// `Pixelfree.autocaptureTaps`).
  final AnalyticsCore? core;

  @override
  State<PixelfreeTapObserver> createState() => _PixelfreeTapObserverState();
}

class _PixelfreeTapObserverState extends State<PixelfreeTapObserver> {
  final Set<int> _active = <int>{};
  final Map<int, _Down> _downs = <int, _Down>{};

  AnalyticsCore? get _core {
    if (!widget.enabled) return null;
    final explicit = widget.core;
    if (explicit != null) return explicit;
    return Pixelfree.autocaptureTaps ? Pixelfree.core : null;
  }

  void _onDown(PointerDownEvent e) {
    try {
      _active.add(e.pointer);
      if (_active.length > 1) {
        // Multi-touch (pinch, two-finger scroll) is never a tap.
        _downs.clear();
        return;
      }
      if ((e.buttons & kPrimaryButton) == 0) return;
      final core = _core;
      if (core == null || !core.consent.analytics) return;
      final screen = core.currentScreen;
      if (screen == null) return;
      _downs[e.pointer] = _Down(e.position, e.timeStamp, screen,
          PixelfreeLayoutScopeState.nodeRectsForScreen(screen));
    } catch (_) {
      // Never break the host app's input handling.
    }
  }

  void _onUp(PointerUpEvent e) {
    try {
      _active.remove(e.pointer);
      final down = _downs.remove(e.pointer);
      final explicit = _explicitPointers.remove(e.pointer);
      if (down == null || explicit) return;
      if ((e.position - down.position).distance > kAutoTapMaxMovement) return;
      if (e.timeStamp - down.timeStamp > kAutoTapMaxDuration) return;
      final core = _core;
      if (core == null || core.currentScreen != down.screen) return;

      final view = View.maybeOf(context);
      if (view == null || view.devicePixelRatio <= 0) return;
      final size = view.physicalSize / view.devicePixelRatio;
      if (size.width <= 0 || size.height <= 0) return;

      final p = e.position;
      String? target;
      var bestArea = double.infinity;
      for (final b in down.boxes) {
        final r = b.rect;
        final area = r.width * r.height;
        if (p.dx >= r.left &&
            p.dx <= r.right &&
            p.dy >= r.top &&
            p.dy <= r.bottom &&
            area < bestArea) {
          target = b.id;
          bestArea = area;
        }
      }
      final nx = _unit(p.dx / size.width);
      final ny = _unit(p.dy / size.height);
      target ??= gridTargetId(nx, ny);
      core.tap(target, x: nx, y: ny);
    } catch (_) {
      // Never break the host app's input handling.
    }
  }

  void _onCancel(PointerCancelEvent e) {
    _active.remove(e.pointer);
    _downs.remove(e.pointer);
    _explicitPointers.remove(e.pointer);
  }

  static double _unit(double v) => math.min(1.0, math.max(0.0, v));

  @override
  Widget build(BuildContext context) => Listener(
        behavior: HitTestBehavior.translucent,
        onPointerDown: _onDown,
        onPointerUp: _onUp,
        onPointerCancel: _onCancel,
        child: widget.child,
      );
}

/// `auto:c<col>r<row>` on the 8 × 16 grid for normalized [nx], [ny].
String gridTargetId(double nx, double ny) {
  final col = math.min(7, (nx * 8).floor());
  final row = math.min(15, (ny * 16).floor());
  return 'auto:c${col}r$row';
}
