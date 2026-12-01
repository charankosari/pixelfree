/// Pure-Dart core of app_analytics (no Flutter imports).
///
/// Import this from plain-Dart tests or tooling; app code should import
/// `package:app_analytics/app_analytics.dart` instead.
library;

export 'src/core/analytics_core.dart'
    show AnalyticsCore, kSdkName, kSdkVersion, kProtocolVersion;
export 'src/core/backoff.dart' show computeBackoffMs;
export 'src/core/config.dart' show AnalyticsConfig;
export 'src/core/consent.dart' show Consent;
export 'src/core/interfaces.dart';
export 'src/core/validator.dart'
    show validateEvent, validateProps, isIdentifier, isEventName, isUuid;
