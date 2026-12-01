# Changelog

## 0.1.0 (unreleased)

- Initial Flutter SDK implementing protocol v1:
  - Pure-Dart `AnalyticsCore`: consent model (analytics / diagnostics / replay),
    sessions, local schema validation, bounded queue, batching that never mixes
    `anon_id`s, retries with stable `batch_id`, exponential backoff + jitter,
    400/401/413/429 handling, consent-revoke purging.
  - Flutter bindings: `AppAnalytics` facade, `AppAnalyticsNavigatorObserver`,
    `AnalyticsTap`, `AnalyticsScrollTracker`, lifecycle via
    `AppLifecycleListener`, error-kind capture via `FlutterError.onError` and
    `PlatformDispatcher.onError`.
  - Conformance runner for `protocol/fixtures/conformance/scenarios.v1.json`.
- Known limitations: queue is in-memory only (persistence planned for v0.2);
  Android `os_version` is not detected without a host-supplied `DeviceInfo`.
