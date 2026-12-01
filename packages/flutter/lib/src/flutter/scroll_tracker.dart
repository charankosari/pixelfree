import 'dart:math' as math;

import 'package:flutter/widgets.dart';

import '../core/analytics_core.dart';
import 'layout_scope.dart';
import 'pixelfree.dart';

/// Coalesces each vertical scroll gesture of the scrollable below it into a
/// single `scroll_summary` event (sent on [ScrollEndNotification]).
///
/// Uses a [NotificationListener] that always returns `false`, so
/// notifications keep bubbling to ancestors — scrolling behaviour is
/// unchanged. A drag followed by a fling is one Start…End sequence in
/// Flutter, so it produces one event.
///
/// `max_offset_y` is the deepest scroll offset reached during the gesture
/// (logical px, clamped to the scroll extent), `duration_ms` the gesture
/// duration. Scrolls on sensitive screens are dropped by the core.
///
/// Any scroll that ends below the tracker (any depth or axis) also asks the
/// enclosing [PixelfreeLayoutScope] to recapture its wireframe, since the
/// registered nodes have moved.
class AnalyticsScrollTracker extends StatefulWidget {
  const AnalyticsScrollTracker({
    super.key,
    required this.targetId,
    required this.child,
    this.depth = 0,
    this.core,
  });

  /// Stable identifier for the scrollable.
  final String targetId;
  final Widget child;

  /// Which nested scrollable to track; 0 = the nearest one below.
  final int depth;

  /// Defaults to [Pixelfree.core].
  final AnalyticsCore? core;

  @override
  State<AnalyticsScrollTracker> createState() => _AnalyticsScrollTrackerState();
}

class _AnalyticsScrollTrackerState extends State<AnalyticsScrollTracker> {
  Stopwatch? _stopwatch;
  double _maxOffset = 0;

  double _offsetOf(ScrollMetrics m) {
    var v = m.pixels;
    if (m.hasContentDimensions) v = math.min(v, m.maxScrollExtent);
    return math.max(0.0, v);
  }

  bool _onNotification(ScrollNotification n) {
    try {
      if (n is ScrollEndNotification) {
        findLayoutScope(context)?.requestCapture();
      }
      if (n.depth != widget.depth || n.metrics.axis != Axis.vertical) {
        return false;
      }
      if (n is ScrollStartNotification) {
        _stopwatch = Stopwatch()..start();
        _maxOffset = _offsetOf(n.metrics);
      } else if (n is ScrollUpdateNotification) {
        if (_stopwatch == null) {
          _stopwatch = Stopwatch()..start();
          _maxOffset = 0;
        }
        _maxOffset = math.max(_maxOffset, _offsetOf(n.metrics));
      } else if (n is ScrollEndNotification) {
        final sw = _stopwatch;
        _stopwatch = null;
        if (sw != null) {
          sw.stop();
          _maxOffset = math.max(_maxOffset, _offsetOf(n.metrics));
          (widget.core ?? Pixelfree.core)?.scroll(
            widget.targetId,
            maxOffsetY: _maxOffset,
            durationMs: sw.elapsedMilliseconds,
          );
        }
      }
    } catch (_) {
      // Never interfere with scrolling.
    }
    return false; // don't absorb
  }

  @override
  Widget build(BuildContext context) {
    return NotificationListener<ScrollNotification>(
      onNotification: _onNotification,
      child: widget.child,
    );
  }
}
