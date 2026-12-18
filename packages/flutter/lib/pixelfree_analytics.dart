/// pixelfree — privacy-first, screenshot-free mobile analytics for
/// Flutter.
///
/// No screen capture, no text-input capture, nothing collected before
/// consent. See README.md and the protocol in /protocol.
library;

export 'pixelfree_core.dart';
export 'src/flutter/analytics_tap.dart' show AnalyticsTap;
export 'src/flutter/pixelfree.dart' show Pixelfree;
export 'src/flutter/device_info.dart' show detectDeviceInfo;
export 'src/flutter/http_client.dart' show PixelfreeHttpClient;
export 'src/flutter/http_transport.dart' show HttpTransport, parseRetryAfter;
export 'src/flutter/layout_scope.dart'
    show PixelfreeLayoutScope, PixelfreeNode, kLayoutCaptureDebounce;
export 'src/flutter/navigator_observer.dart'
    show PixelfreeNavigatorObserver, ScreenNameExtractor;
export 'src/flutter/render_tree_reader.dart' show PixelfreePrivate;
export 'src/flutter/scroll_tracker.dart' show AnalyticsScrollTracker;
export 'src/flutter/performance.dart'
    show kSlowFrameThreshold, kFrozenFrameThreshold;
export 'src/flutter/shared_preferences_storage.dart'
    show SharedPreferencesStorage;
export 'src/flutter/tap_observer.dart'
    show
        PixelfreeTapObserver,
        kAutoTapMaxMovement,
        kAutoTapMaxDuration,
        gridTargetId;
