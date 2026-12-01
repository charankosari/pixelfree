# Changelog

## 0.1.0 (unreleased)

- Layout keyframes (semantic wireframe replay, protocol §4b):
  - Core: `LayoutNode` and `AnalyticsCore.layout(...)` — requires analytics +
    replay consent, dropped on sensitive screens / without a screen, rounds
    coordinates (4 dp) and viewport (1 dp) before validation, drops invalid
    keyframes entirely, dedupes identical keyframes per screen per session.
    Validator accepts `layout_keyframe` (`viewport`, `nodes`). Queued
    keyframes are purged on replay revoke and discarded on restore without
    replay consent.
  - Flutter: `PixelfreeLayoutScope`, `PixelfreeNode`; `AnalyticsTap` registers
    itself as a `button` node inside a scope; debounced post-frame capture on
    mount/unmount, route change, consent change and scroll end
    (`AnalyticsScrollTracker`).
  - Conformance runner supports the `layout` op (27 scenarios).

- Initial Flutter SDK implementing protocol v1:
  - Pure-Dart `AnalyticsCore`: consent model (analytics / diagnostics / replay),
    sessions, local schema validation, bounded queue, batching that never mixes
    `anon_id`s, retries with stable `batch_id`, exponential backoff + jitter,
    400/401/413/429 handling, consent-revoke purging.
  - Flutter bindings: `Pixelfree` facade, `PixelfreeNavigatorObserver`,
    `AnalyticsTap`, `AnalyticsScrollTracker`, lifecycle via
    `AppLifecycleListener`, error-kind capture via `FlutterError.onError` and
    `PlatformDispatcher.onError`.
  - Conformance runner for `protocol/fixtures/conformance/scenarios.v1.json`.
- Known limitations: queue is in-memory only (persistence planned for v0.2);
  Android `os_version` is not detected without a host-supplied `DeviceInfo`.
