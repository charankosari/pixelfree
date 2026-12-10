import 'dart:math' as math;

import 'package:flutter/gestures.dart';
import 'package:flutter/widgets.dart';

import '../core/analytics_core.dart';
import 'layout_scope.dart';
import 'pixelfree.dart';
import 'tap_observer.dart';

/// Records completed taps on [child] as `tap` events with [targetId].
///
/// Implemented with a raw [Listener], which observes pointer events but
/// does **not** enter the gesture arena — the child's buttons, gesture
/// detectors and scrolling behave exactly as without the wrapper. With the
/// default [HitTestBehavior.deferToChild] the wrapper is only hit where the
/// child is, so it doesn't change hit testing for siblings either.
///
/// A "completed tap" is a primary pointer that goes down and up within
/// [kTouchSlop] logical pixels and [kLongPressTimeout], without being
/// cancelled. (A tap on a disabled button still counts — that is a real user
/// action.) Taps on an `AnalyticsTap` are never counted a second time by a
/// root `PixelfreeTapObserver`.
///
/// Coordinates are the pointer's global position divided by the view's
/// logical size (0..1). They are passed to the core, which validates them and
/// **only attaches them if replay consent is granted**; otherwise the event is
/// sent without `x`/`y`. Taps on sensitive screens are dropped by the core.
///
/// Inside a [PixelfreeLayoutScope] the child is also registered as a
/// wireframe node (kind [layoutKind], default `button`) with [targetId] as
/// its id, so replayed taps line up with the right box. Set
/// [registerLayoutNode] to false to opt out (e.g. when you already wrap it in
/// a [PixelfreeNode]). Outside a scope nothing changes.
class AnalyticsTap extends StatefulWidget {
  const AnalyticsTap({
    super.key,
    required this.targetId,
    required this.child,
    this.recordCoordinates = true,
    this.behavior = HitTestBehavior.deferToChild,
    this.core,
    this.registerLayoutNode = true,
    this.layoutKind = 'button',
  });

  /// Stable identifier, `^[A-Za-z0-9_.:/-]{1,128}$` — never user content.
  final String targetId;
  final Widget child;

  /// Set false to never pass coordinates, even with replay consent.
  final bool recordCoordinates;
  final HitTestBehavior behavior;

  /// Defaults to [Pixelfree.core].
  final AnalyticsCore? core;

  /// Inside a [PixelfreeLayoutScope], register the child as a layout node.
  final bool registerLayoutNode;

  /// Node kind used when registered as a layout node.
  final String layoutKind;

  @override
  State<AnalyticsTap> createState() => _AnalyticsTapState();
}

class _PointerDown {
  _PointerDown(this.position, this.timeStamp);
  final Offset position;
  final Duration timeStamp;
}

class _AnalyticsTapState extends State<AnalyticsTap> {
  final Map<int, _PointerDown> _downs = <int, _PointerDown>{};

  void _onDown(PointerDownEvent e) {
    if ((e.buttons & kPrimaryButton) == 0) return;
    // This pointer is ours: a root PixelfreeTapObserver must not count it.
    markExplicitTapPointer(e.pointer);
    _downs[e.pointer] = _PointerDown(e.position, e.timeStamp);
  }

  void _onUp(PointerUpEvent e) {
    final down = _downs.remove(e.pointer);
    if (down == null) return;
    if ((e.position - down.position).distance > kTouchSlop) return;
    if (e.timeStamp - down.timeStamp > kLongPressTimeout) return;
    _record(e.position);
  }

  void _onCancel(PointerCancelEvent e) => _downs.remove(e.pointer);

  void _record(Offset globalPosition) {
    try {
      final core = widget.core ?? Pixelfree.core;
      if (core == null) return;
      double? x;
      double? y;
      if (widget.recordCoordinates && mounted) {
        final view = View.maybeOf(context);
        if (view != null && view.devicePixelRatio > 0) {
          final size = view.physicalSize / view.devicePixelRatio;
          if (size.width > 0 && size.height > 0) {
            x = _unit(globalPosition.dx / size.width);
            y = _unit(globalPosition.dy / size.height);
          }
        }
      }
      core.tap(widget.targetId,
          x: x, y: y, hit: Pixelfree.hitFor(core, globalPosition));
    } catch (_) {
      // Never break the host app's input handling.
    }
  }

  static double _unit(double v) => math.min(1.0, math.max(0.0, v));

  @override
  Widget build(BuildContext context) {
    return Listener(
      behavior: widget.behavior,
      onPointerDown: _onDown,
      onPointerUp: _onUp,
      onPointerCancel: _onCancel,
      child: widget.registerLayoutNode && dependOnLayoutScope(context) != null
          ? PixelfreeNode(
              id: widget.targetId,
              kind: widget.layoutKind,
              child: widget.child,
            )
          : widget.child,
    );
  }
}
