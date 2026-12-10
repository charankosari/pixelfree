import 'dart:async';

import 'package:flutter/widgets.dart';

import '../core/analytics_core.dart';
import '../core/layout.dart';
import 'pixelfree.dart';
import 'render_tree_reader.dart';

/// Debounce window between a capture trigger and the keyframe capture.
const Duration kLayoutCaptureDebounce = Duration(milliseconds: 300);

/// Marks the subtree of one screen for wireframe replay (`layout_keyframe`,
/// protocol §4b).
///
/// Only [PixelfreeNode]s (and [AnalyticsTap]s) **explicitly placed** below
/// the scope are captured — there is no tree walk, no text, no pixels. A
/// keyframe is captured only while:
///
/// * `analytics` **and** `replay` consent are granted,
/// * the core's current screen equals [screenId] (so pages underneath a
///   pushed route are never captured), and
/// * the screen is not configured as sensitive (enforced by the core).
///
/// Captures are debounced ([kLayoutCaptureDebounce]) and run in a post-frame
/// callback, after: the scope or a node mounting/unmounting, a route change
/// (via [PixelfreeNavigatorObserver] or `Pixelfree.screen`), a consent
/// change through `Pixelfree.setConsent`, and a scroll ending inside an
/// [AnalyticsScrollTracker] below the scope. Identical consecutive keyframes
/// are deduplicated by the core.
///
/// ```dart
/// PixelfreeLayoutScope(
///   screenId: 'product',
///   child: Column(children: [
///     PixelfreeNode(id: 'hero', kind: 'image', child: HeroImage()),
///     AnalyticsTap(targetId: 'add_to_cart', child: AddToCartButton()),
///   ]),
/// )
/// ```
class PixelfreeLayoutScope extends StatefulWidget {
  const PixelfreeLayoutScope({
    super.key,
    required this.screenId,
    required this.child,
    this.core,
  });

  /// Must equal the id passed to `screen(...)` for this screen.
  final String screenId;
  final Widget child;

  /// Defaults to [Pixelfree.core].
  final AnalyticsCore? core;

  /// Asks the nearest scope above [context] to recapture its layout (e.g.
  /// after content finished loading). Debounced; a no-op outside a scope or
  /// without replay consent.
  static void recapture(BuildContext context) {
    try {
      context
          .getInheritedWidgetOfExactType<_LayoutScopeMarker>()
          ?.state
          .requestCapture();
    } catch (_) {}
  }

  @override
  State<PixelfreeLayoutScope> createState() => PixelfreeLayoutScopeState();
}

/// State of a [PixelfreeLayoutScope]. Public only so that bindings in this
/// package can reach it; not part of the supported API.
class PixelfreeLayoutScopeState extends State<PixelfreeLayoutScope> {
  static final Set<PixelfreeLayoutScopeState> _mounted =
      <PixelfreeLayoutScopeState>{};

  /// Requests a (debounced) capture from every mounted scope. Each scope
  /// only captures if it belongs to the core's current screen.
  static void requestCaptureAll() {
    for (final s in List<PixelfreeLayoutScopeState>.of(_mounted)) {
      s.requestCapture();
    }
  }

  /// Window-space (global, logical px) boxes of the registered nodes of
  /// every mounted scope whose [PixelfreeLayoutScope.screenId] is
  /// [screenId]. Used to resolve auto-captured taps (protocol §4c); nodes
  /// that are not laid out are skipped. Never throws.
  static List<({String id, Rect rect})> nodeRectsForScreen(String screenId) {
    final out = <({String id, Rect rect})>[];
    try {
      for (final scope in _mounted) {
        if (!scope.mounted || scope.widget.screenId != screenId) continue;
        for (final n in scope._nodes) {
          final r = n._globalRect();
          if (r != null) out.add((id: n.widget.id, rect: r));
        }
      }
    } catch (_) {}
    return out;
  }

  // Insertion-ordered => deterministic node order in the keyframe.
  final Set<_PixelfreeNodeState> _nodes = <_PixelfreeNodeState>{};
  Timer? _debounce;
  bool _frameCallbackPending = false;
  ModalRoute<Object?>? _route;

  AnalyticsCore? get _core => widget.core ?? Pixelfree.core;

  bool get _replayAllowed => _core?.consent.effectiveReplay ?? false;

  void _register(_PixelfreeNodeState node) {
    if (_nodes.add(node)) requestCapture();
  }

  void _unregister(_PixelfreeNodeState node) {
    if (_nodes.remove(node)) requestCapture();
  }

  /// Schedules a capture after [kLayoutCaptureDebounce] and the next frame.
  void requestCapture() {
    if (!mounted || !_replayAllowed) return; // cheap early-out
    _debounce?.cancel();
    _debounce = Timer(kLayoutCaptureDebounce, _onDebounced);
  }

  void _onDebounced() {
    _debounce = null;
    if (!mounted || _frameCallbackPending) return;
    _frameCallbackPending = true;
    final binding = WidgetsBinding.instance;
    binding.addPostFrameCallback((_) {
      _frameCallbackPending = false;
      _capture();
    });
    // Make sure a frame actually runs so geometry is final when we read it.
    binding.ensureVisualUpdate();
  }

  bool get _routeAnimating {
    final route = _route;
    if (route == null) return false;
    final a = route.animation?.status;
    final s = route.secondaryAnimation?.status;
    return (a != null && a != AnimationStatus.completed) ||
        (s != null && s != AnimationStatus.dismissed);
  }

  void _capture() {
    try {
      if (!mounted) return;
      final core = _core;
      if (core == null || !core.consent.effectiveReplay) return;
      if (core.currentScreen != widget.screenId) return;
      if (_nodes.isEmpty) return;
      if (_routeAnimating) {
        // Geometry is mid-transition; try again once it settles.
        requestCapture();
        return;
      }
      final view = View.maybeOf(context);
      if (view == null || view.devicePixelRatio <= 0) return;
      final viewport = view.physicalSize / view.devicePixelRatio;
      if (viewport.width <= 0 || viewport.height <= 0) return;

      final nodes = <LayoutNode>[];
      for (final n in _nodes) {
        final node = n._measure(viewport);
        if (node != null) nodes.add(node);
        if (nodes.length >= kMaxLayoutNodes) break;
      }
      if (nodes.isEmpty) return;
      core.layout(
        viewportWidth: viewport.width,
        viewportHeight: viewport.height,
        nodes: nodes,
      );
    } catch (_) {
      // Never break the host app.
    }
  }

  @override
  void initState() {
    super.initState();
    _mounted.add(this);
    requestCapture();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _route = ModalRoute.of(context);
  }

  @override
  void didUpdateWidget(PixelfreeLayoutScope oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.screenId != widget.screenId ||
        oldWidget.core != widget.core) {
      requestCapture();
    }
  }

  @override
  void dispose() {
    _mounted.remove(this);
    _debounce?.cancel();
    _debounce = null;
    _nodes.clear();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) =>
      _LayoutScopeMarker(state: this, child: widget.child);
}

class _LayoutScopeMarker extends InheritedWidget {
  const _LayoutScopeMarker({required this.state, required super.child});

  final PixelfreeLayoutScopeState state;

  @override
  bool updateShouldNotify(_LayoutScopeMarker oldWidget) =>
      !identical(oldWidget.state, state);
}

/// The nearest scope above [context], registering a dependency on it (for
/// use in `build`).
PixelfreeLayoutScopeState? dependOnLayoutScope(BuildContext context) =>
    context.dependOnInheritedWidgetOfExactType<_LayoutScopeMarker>()?.state;

/// The nearest scope above [context] without creating a dependency.
PixelfreeLayoutScopeState? findLayoutScope(BuildContext context) =>
    context.getInheritedWidgetOfExactType<_LayoutScopeMarker>()?.state;

/// Registers [child] as one box of the wireframe of the enclosing
/// [PixelfreeLayoutScope]. Outside a scope it does nothing.
///
/// Only the child's window-space rectangle is recorded (normalized by the
/// view's logical size), together with [id] and [kind] — never its content.
/// Nodes that are not laid out, zero-sized, or far off-screen (beyond the
/// protocol's ±10 viewport range) are skipped for that keyframe.
class PixelfreeNode extends StatefulWidget {
  const PixelfreeNode({
    super.key,
    required this.id,
    required this.kind,
    required this.child,
  });

  /// Stable identifier, `^[A-Za-z0-9_.:/-]{1,128}$` — use the same id as the
  /// component's `AnalyticsTap.targetId` so taps light up the right box.
  /// An invalid id makes the core drop the whole keyframe.
  final String id;

  /// One of `button`, `text`, `image`, `input`, `list`, `card`,
  /// `container`, `other`.
  final String kind;
  final Widget child;

  @override
  State<PixelfreeNode> createState() => _PixelfreeNodeState();
}

class _PixelfreeNodeState extends State<PixelfreeNode> {
  final GlobalKey _key = GlobalKey(debugLabel: 'PixelfreeNode');
  PixelfreeLayoutScopeState? _scope;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final scope =
        context.dependOnInheritedWidgetOfExactType<_LayoutScopeMarker>()?.state;
    if (!identical(scope, _scope)) {
      _scope?._unregister(this);
      _scope = scope;
      scope?._register(this);
    }
  }

  @override
  void didUpdateWidget(PixelfreeNode oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.id != widget.id || oldWidget.kind != widget.kind) {
      _scope?.requestCapture();
    }
  }

  @override
  void dispose() {
    _scope?._unregister(this);
    _scope = null;
    super.dispose();
  }

  /// Window rect of the child in logical px; null if not laid out.
  Rect? _globalRect() {
    final ro = _key.currentContext?.findRenderObject();
    if (ro is! RenderBox || !ro.attached || !ro.hasSize) return null;
    if (ro.size.isEmpty) return null;
    return ro.localToGlobal(Offset.zero) & ro.size;
  }

  /// Window rect of the child, normalized by [viewport]; null to skip.
  LayoutNode? _measure(Size viewport) {
    final ro = _key.currentContext?.findRenderObject();
    if (ro is! RenderBox || !ro.attached || !ro.hasSize) return null;
    final size = ro.size;
    if (size.isEmpty) return null;
    final origin = ro.localToGlobal(Offset.zero);
    final x = origin.dx / viewport.width;
    final y = origin.dy / viewport.height;
    final w = size.width / viewport.width;
    final h = size.height / viewport.height;
    if (!x.isFinite || !y.isFinite || !w.isFinite || !h.isFinite) return null;
    if (x < -10 || x > 10 || y < -10 || y > 10 || w > 10 || h > 10) {
      return null;
    }
    return LayoutNode(id: widget.id, kind: widget.kind, x: x, y: y, w: w, h: h);
  }

  @override
  Widget build(BuildContext context) => NodeMarker(
      key: _key, id: widget.id, kind: widget.kind, child: widget.child);
}
