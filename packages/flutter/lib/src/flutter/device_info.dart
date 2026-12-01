import 'dart:ui' as ui;

import '../core/interfaces.dart';
import 'platform/platform_stub.dart'
    if (dart.library.io) 'platform/platform_io.dart' as plat;

/// Detects coarse, non-identifying device context.
///
/// Form factor is a heuristic on the logical size of the first Flutter view
/// (no MediaQuery / BuildContext needed): desktop OS → `desktop`; otherwise a
/// shortest side ≥ 600 logical px → `tablet`, else `phone`. Returns no form
/// factor when the view has no size yet (before the first frame).
DeviceInfo detectDeviceInfo() {
  final platform = plat.platformName();
  return DeviceInfo(
    platform: platform,
    osVersion: plat.osMajorVersion() ?? _androidOsMajor,
    uiToolkit: 'flutter',
    formFactor: _formFactor(platform),
  );
}

String? _androidOsMajor;

/// Resolves the Android release asynchronously (device_info_plus) and caches
/// it for later [detectDeviceInfo] calls. Returns true if a value was found.
Future<bool> loadAndroidOsVersion() async {
  final v = await plat.androidOsMajorVersion();
  if (v == null) return false;
  _androidOsMajor = v;
  return true;
}

String? _formFactor(String platform) {
  try {
    if (plat.isDesktopOs()) return 'desktop';
    final dispatcher = ui.PlatformDispatcher.instance;
    final ui.FlutterView? view = dispatcher.implicitView ??
        (dispatcher.views.isEmpty ? null : dispatcher.views.first);
    if (view == null || view.devicePixelRatio <= 0) return null;
    final logical = view.physicalSize / view.devicePixelRatio;
    if (logical.isEmpty) return null;
    if (platform == 'web') {
      // Browser window width is the best signal we have on web.
      final w = logical.width;
      if (w < 600) return 'phone';
      if (w < 1024) return 'tablet';
      return 'desktop';
    }
    return logical.shortestSide >= 600 ? 'tablet' : 'phone';
  } catch (_) {
    return null;
  }
}
