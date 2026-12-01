/// app_analytics — privacy-first, screenshot-free mobile analytics for
/// Flutter.
///
/// No screen capture, no text-input capture, nothing collected before
/// consent. See README.md and the protocol in /protocol.
library;

export 'app_analytics_core.dart';
export 'src/flutter/analytics_tap.dart' show AnalyticsTap;
export 'src/flutter/app_analytics.dart' show AppAnalytics;
export 'src/flutter/device_info.dart' show detectDeviceInfo;
export 'src/flutter/http_transport.dart' show HttpTransport, parseRetryAfter;
export 'src/flutter/navigator_observer.dart'
    show AppAnalyticsNavigatorObserver, ScreenNameExtractor;
export 'src/flutter/scroll_tracker.dart' show AnalyticsScrollTracker;
export 'src/flutter/shared_preferences_storage.dart'
    show SharedPreferencesStorage;
