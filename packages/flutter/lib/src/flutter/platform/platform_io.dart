// dart:io implementation (Android, iOS, desktop).
// Selected via `if (dart.library.io)` conditional import.

import 'dart:io';

import 'package:device_info_plus/device_info_plus.dart';

/// Protocol `device.platform` value.
String platformName() {
  if (Platform.isAndroid) return 'android';
  if (Platform.isIOS) return 'ios';
  return 'other';
}

/// OS major version only.
///
/// * iOS / macOS: `Platform.operatingSystemVersion` looks like
///   `"Version 18.1 (Build 22B83)"` → `"18"`.
/// * Android: Dart reports the *kernel* uname string here, not the Android
///   release, so this returns null; [androidOsMajorVersion] fills it in
///   asynchronously via device_info_plus.
/// * Windows / Linux: kernel/NT versions are not meaningful majors → null.
String? osMajorVersion() {
  try {
    if (Platform.isIOS || Platform.isMacOS) {
      final m =
          RegExp(r'Version (\d+)').firstMatch(Platform.operatingSystemVersion);
      return m?.group(1);
    }
  } catch (_) {}
  return null;
}

/// Android release major (e.g. `"15"`) via device_info_plus; null elsewhere
/// or on failure. Only the release string is read, never model/serial/ids.
Future<String?> androidOsMajorVersion() async {
  if (!Platform.isAndroid) return null;
  try {
    final info = await DeviceInfoPlugin().androidInfo;
    final major = info.version.release.split('.').first.trim();
    return major.isEmpty || major.length > 16 ? null : major;
  } catch (_) {
    return null;
  }
}

bool isDesktopOs() =>
    Platform.isWindows || Platform.isMacOS || Platform.isLinux;

List<int>? gzipEncode(List<int> bytes) {
  try {
    return gzip.encode(bytes);
  } catch (_) {
    return null;
  }
}
