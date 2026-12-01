import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';

import '../core/analytics_core.dart';
import '../core/config.dart';
import '../core/consent.dart';
import '../core/interfaces.dart';
import 'device_info.dart';
import 'http_transport.dart';
import 'layout_scope.dart';
import 'performance.dart';
import 'shared_preferences_storage.dart';

/// Singleton facade wiring [AnalyticsCore] to Flutter.
///
/// ```dart
/// await Pixelfree.setup(const AnalyticsConfig(
///   projectKey: 'pk_live_abc123',
///   endpoint: 'https://ingest.example.com',
///   appVersion: '1.2.0',
/// ));
/// // after your consent UI:
/// Pixelfree.setConsent(const Consent(analytics: true));
/// ```
///
/// Wrap the app root once in a `PixelfreeTapObserver` to auto-capture taps
/// (protocol §4c) and add a `PixelfreeNavigatorObserver` for screens:
///
/// ```dart
/// MaterialApp(
///   navigatorObservers: [PixelfreeNavigatorObserver()],
///   builder: (context, child) => PixelfreeTapObserver(child: child!),
/// )
/// ```
///
/// Every static method is safe to call before [setup] (it is a no-op) and
/// never throws into app code.
///
/// Lifecycle mapping: protocol `app_background` / `app_foreground` are bound
/// to [AppLifecycleListener.onHide] / [AppLifecycleListener.onShow], i.e. the
/// app becoming invisible / visible. `onHide` fires on every platform
/// (including desktop and web, where `paused` may never be reached) and fires
/// *before* `onPause`, giving the background flush the best chance to finish
/// before the OS suspends the process. `inactive` alone (iOS control centre,
/// incoming-call banner, Android multi-window focus loss) is deliberately
/// *not* treated as background because the app is still visible.
class Pixelfree {
  Pixelfree._();

  static AnalyticsCore? _core;
  static Future<void>? _ready;
  static AppLifecycleListener? _lifecycle;
  static FlutterExceptionHandler? _prevFlutterOnError;
  static FlutterExceptionHandler? _ourFlutterOnError;
  static ui.ErrorCallback? _prevPlatformOnError;
  static ui.ErrorCallback? _ourPlatformOnError;
  static PerformanceMonitor? _performance;
  static bool _autocaptureTaps = true;

  /// Whether `PixelfreeTapObserver`s bound to the singleton record taps
  /// (`setup(autocaptureTaps: ...)`, default true).
  static bool get autocaptureTaps => _autocaptureTaps;

  /// Startup / frame monitor of the singleton. Test seam.
  @visibleForTesting
  static PerformanceMonitor? get debugPerformance => _performance;

  /// The underlying core, or null before [setup].
  static AnalyticsCore? get core => _core;

  static bool get isSetUp => _core != null;

  /// Creates and initializes the SDK. Subsequent calls are ignored.
  ///
  /// [transport], [storage] and [deviceInfo] are injectable for tests or
  /// custom networking. With [captureErrors] (default true) uncaught Flutter
  /// and platform errors are reported as `error_summary` (only the error's
  /// `runtimeType` name; never messages or stack traces), *if* diagnostics
  /// consent is granted. Existing handlers are chained, not replaced.
  ///
  /// [autocaptureTaps] (default true) lets a `PixelfreeTapObserver` at the
  /// app root record taps; false turns all such observers off.
  ///
  /// Performance (diagnostics consent; protocol §4d): a cold
  /// `startup_summary` is measured once, from this call — or from
  /// [appStart] if you pass the time captured at the top of `main()` — to
  /// the end of the first frame showing the first screen; it is sent as
  /// soon as diagnostics consent exists (also if granted later). With
  /// [captureFrames] (default true) frame timings are counted per screen
  /// visit and a `frame_summary` is emitted when the screen changes or the
  /// app is hidden.
  static Future<void> setup(
    AnalyticsConfig config, {
    Transport? transport,
    KeyValueStorage? storage,
    DeviceInfo? deviceInfo,
    bool captureErrors = true,
    bool autocaptureTaps = true,
    bool captureFrames = true,
    DateTime? appStart,
    void Function(String message)? logger,
  }) {
    final existing = _ready;
    if (existing != null) {
      if (config.debug) debugPrint('[pixelfree] setup() called twice; ignored');
      return existing;
    }
    final sinceSetup = Stopwatch()..start();
    var offsetMs = 0;
    if (appStart != null) {
      offsetMs = DateTime.now().difference(appStart).inMilliseconds;
    }
    _autocaptureTaps = autocaptureTaps;
    final ready = _setup(config, transport, storage, deviceInfo, captureErrors,
        logger, sinceSetup, offsetMs, captureFrames);
    _ready = ready;
    return ready;
  }

  static Future<void> _setup(
    AnalyticsConfig config,
    Transport? transport,
    KeyValueStorage? storage,
    DeviceInfo? deviceInfo,
    bool captureErrors,
    void Function(String message)? logger,
    Stopwatch sinceSetup,
    int startOffsetMs,
    bool captureFrames,
  ) async {
    try {
      final binding = WidgetsFlutterBinding.ensureInitialized();
      final core = AnalyticsCore(
        config,
        transport: transport ??
            HttpTransport(
                endpoint: config.endpoint, projectKey: config.projectKey),
        storage: storage ?? SharedPreferencesStorage(),
        deviceInfo: deviceInfo ?? detectDeviceInfo(),
        logger: logger ?? (m) => debugPrint(m),
      );
      _core = core;
      final performance = PerformanceMonitor(
        core,
        sinceSetup: sinceSetup,
        startOffsetMs: startOffsetMs,
        listenToTimings: captureFrames,
      );
      _performance = performance;

      _lifecycle = AppLifecycleListener(
        onHide: () {
          // Close the frame visit first so it rides the background flush.
          performance.onBackground();
          core.onBackground();
        },
        onShow: () {
          core.onForeground();
          performance.onForeground();
        },
      );

      if (deviceInfo == null) {
        // Android's release needs a plugin call; refresh device info once known.
        loadAndroidOsVersion().then((found) {
          if (found) core.updateDeviceInfo(detectDeviceInfo());
        }).catchError((Object _) {});
        // The view may have no size before the first frame; refresh once.
        binding.addPostFrameCallback((_) {
          try {
            core.updateDeviceInfo(detectDeviceInfo());
          } catch (_) {}
        });
      }

      if (captureErrors) _installErrorHandlers();

      await core.init();
      // A stored diagnostics grant may already allow the startup summary.
      performance.maybeSendStartup();
    } catch (e) {
      if (config.debug) debugPrint('[pixelfree] setup failed: $e');
    }
  }

  static void _installErrorHandlers() {
    _prevFlutterOnError = FlutterError.onError;
    _ourFlutterOnError = (FlutterErrorDetails details) {
      _reportError(details.exception, handled: false);
      final prev = _prevFlutterOnError;
      if (prev != null) {
        prev(details);
      } else {
        FlutterError.presentError(details);
      }
    };
    FlutterError.onError = _ourFlutterOnError;

    final dispatcher = ui.PlatformDispatcher.instance;
    _prevPlatformOnError = dispatcher.onError;
    _ourPlatformOnError = (Object error, StackTrace stack) {
      _reportError(error, handled: false);
      final prev = _prevPlatformOnError;
      // Returning false keeps the engine's default reporting behaviour.
      return prev != null ? prev(error, stack) : false;
    };
    dispatcher.onError = _ourPlatformOnError;
  }

  static void _reportError(Object error, {required bool handled}) {
    try {
      // Only the type name — never toString()/messages/stack traces.
      // NOTE: in obfuscated/minified release builds this name is obfuscated.
      _core?.captureError(error.runtimeType.toString(), handled: handled);
    } catch (_) {}
  }

  // ---- public API (static delegators) -------------------------------------

  /// Sets consent. Waits for [setup] to finish so a persisted decision and
  /// anon id are loaded first.
  static Future<void> setConsent(Consent consent) async {
    try {
      await _ready;
      await _core?.setConsent(consent);
      _performance?.maybeSendStartup();
      // A replay grant should capture the current screen's wireframe.
      PixelfreeLayoutScopeState.requestCaptureAll();
    } catch (_) {}
  }

  static void screen(String screenId, {String? layoutId}) {
    recordScreen(_core, screenId, layoutId: layoutId);
    PixelfreeLayoutScopeState.requestCaptureAll();
  }

  static void tap(String targetId, {double? x, double? y}) =>
      _core?.tap(targetId, x: x, y: y);

  static void scroll(String targetId,
          {required double maxOffsetY, required int durationMs}) =>
      _core?.scroll(targetId, maxOffsetY: maxOffsetY, durationMs: durationMs);

  static void track(String name, [Map<String, Object?>? props]) =>
      _core?.track(name, props);

  /// Reports a handled error kind, e.g.
  /// `Pixelfree.captureError(e.runtimeType.toString(), handled: true)`.
  static void captureError(String errorType, {required bool handled}) =>
      _core?.captureError(errorType, handled: handled);

  static Future<void> flush() async {
    try {
      await _ready;
      await _core?.flush();
    } catch (_) {}
  }

  /// Call on logout: rotates the anonymous id and starts a new session.
  static Future<void> reset() async {
    try {
      await _ready;
      await _core?.reset();
    } catch (_) {}
  }

  /// Tears the SDK down (mainly for tests / hot-restart scenarios).
  /// Restores the previous error handlers if ours are still installed.
  static Future<void> shutdown() async {
    try {
      await _ready;
    } catch (_) {}
    _lifecycle?.dispose();
    _lifecycle = null;
    if (_ourFlutterOnError != null &&
        identical(FlutterError.onError, _ourFlutterOnError)) {
      FlutterError.onError = _prevFlutterOnError;
    }
    final dispatcher = ui.PlatformDispatcher.instance;
    if (_ourPlatformOnError != null &&
        identical(dispatcher.onError, _ourPlatformOnError)) {
      dispatcher.onError = _prevPlatformOnError;
    }
    _ourFlutterOnError = null;
    _ourPlatformOnError = null;
    _prevFlutterOnError = null;
    _prevPlatformOnError = null;
    _performance?.dispose();
    _performance = null;
    _autocaptureTaps = true;
    _core?.dispose();
    _core = null;
    _ready = null;
  }
}

/// Records [screenId] on [core], keeping the singleton's frame / startup
/// monitor in step when [core] is `Pixelfree.core`. Package-internal (used
/// by `Pixelfree.screen` and `PixelfreeNavigatorObserver`).
void recordScreen(AnalyticsCore? core, String screenId, {String? layoutId}) {
  if (core == null) return;
  final perf = identical(core, Pixelfree._core) ? Pixelfree._performance : null;
  try {
    perf?.willShowScreen(screenId);
  } catch (_) {}
  core.screen(screenId, layoutId: layoutId);
  try {
    perf?.didShowScreen();
  } catch (_) {}
}
