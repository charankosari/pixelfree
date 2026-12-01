import 'package:flutter/widgets.dart';

import '../core/analytics_core.dart';
import 'layout_scope.dart';
import 'pixelfree.dart';

/// Maps a route to a stable screen id, or null to skip it.
typedef ScreenNameExtractor = String? Function(RouteSettings settings);

/// Emits `screen(...)` for navigator changes.
///
/// * `didPush` → the pushed route; `didPop` → the route that becomes
///   visible again; `didReplace` → the new route.
/// * Only [PageRoute]s are tracked by default. Dialogs, bottom sheets and
///   menus ([PopupRoute]s) are ignored — and popping them does not re-emit
///   the page underneath — unless [trackPopupRoutes] is true.
/// * Routes whose extracted name is null/empty are skipped.
///
/// The default extractor uses `RouteSettings.name` and strips any `?query`
/// or `#fragment` part. Route names must be *stable ids* (e.g. `product`),
/// not concrete paths with ids (`/product/42`) — supply
/// [screenNameExtractor] if your router produces those.
///
/// ```dart
/// MaterialApp(navigatorObservers: [PixelfreeNavigatorObserver()]);
/// ```
class PixelfreeNavigatorObserver extends NavigatorObserver {
  PixelfreeNavigatorObserver({
    this.screenNameExtractor,
    this.trackPopupRoutes = false,
    AnalyticsCore? core,
  }) : _core = core;

  final ScreenNameExtractor? screenNameExtractor;
  final bool trackPopupRoutes;
  final AnalyticsCore? _core;

  AnalyticsCore? get _target => _core ?? Pixelfree.core;

  bool _isTracked(Route<dynamic>? route) {
    if (route == null) return false;
    if (route is PageRoute) return true;
    return trackPopupRoutes && route is PopupRoute;
  }

  static String? defaultScreenName(RouteSettings settings) {
    final name = settings.name;
    if (name == null) return null;
    final cut = name.indexOf(RegExp(r'[?#]'));
    final clean = cut >= 0 ? name.substring(0, cut) : name;
    return clean.isEmpty ? null : clean;
  }

  void _record(Route<dynamic> route) {
    try {
      final extractor = screenNameExtractor ?? defaultScreenName;
      final name = extractor(route.settings);
      if (name == null || name.isEmpty) return;
      recordScreen(_target, name);
      // The newly visible screen's layout scope (if any) should capture.
      PixelfreeLayoutScopeState.requestCaptureAll();
    } catch (_) {
      // Never break navigation.
    }
  }

  @override
  void didPush(Route<dynamic> route, Route<dynamic>? previousRoute) {
    super.didPush(route, previousRoute);
    if (_isTracked(route)) _record(route);
  }

  @override
  void didPop(Route<dynamic> route, Route<dynamic>? previousRoute) {
    super.didPop(route, previousRoute);
    // Only a tracked route leaving reveals a "new" screen.
    if (_isTracked(route) &&
        previousRoute != null &&
        _isTracked(previousRoute)) {
      _record(previousRoute);
    }
  }

  @override
  void didReplace({Route<dynamic>? newRoute, Route<dynamic>? oldRoute}) {
    super.didReplace(newRoute: newRoute, oldRoute: oldRoute);
    if (newRoute != null && _isTracked(newRoute)) _record(newRoute);
  }
}
