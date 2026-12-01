// Web (and any platform without dart:io) implementation.
// Selected via a conditional import in device_info.dart / http_transport.dart.

/// Protocol `device.platform` value.
String platformName() => 'web';

/// OS major version — not derivable on web without UA parsing (which we
/// avoid: it is a fingerprinting surface).
String? osMajorVersion() => null;

/// Android release major: not applicable without dart:io.
Future<String?> androidOsMajorVersion() async => null;

/// Whether this platform is a desktop OS (Windows/macOS/Linux).
bool isDesktopOs() => false;

/// gzip is not applied on web (browsers manage request encoding).
List<int>? gzipEncode(List<int> bytes) => null;
