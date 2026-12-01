/// Pure-Dart core of pixelfree (no Flutter imports).
///
/// Import this from plain-Dart tests or tooling; app code should import
/// `package:pixelfree/pixelfree.dart` instead.
library;

export 'src/core/analytics_core.dart'
    show AnalyticsCore, kSdkName, kSdkVersion, kProtocolVersion;
export 'src/core/backoff.dart' show computeBackoffMs;
export 'src/core/config.dart' show AnalyticsConfig;
export 'src/core/consent.dart' show Consent;
export 'src/core/interfaces.dart';
export 'src/core/layout.dart'
    show LayoutNode, kLayoutNodeKinds, kMaxLayoutNodes, roundTo;
export 'src/core/network.dart'
    show hostOf, hostAllowed, templateRoute, normalizeMethod, kHttpMethods;
export 'src/core/validator.dart'
    show
        validateEvent,
        validateProps,
        validateViewport,
        validateLayoutNode,
        validateLayoutNodes,
        isIdentifier,
        isEventName,
        isUuid;
