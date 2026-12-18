# Changelog

## 0.1.0

- First release on pub.dev, as `pixelfree_analytics` (`pixelfree` was taken).
  Import `package:pixelfree_analytics/pixelfree_analytics.dart`.

- Auto-captured taps, network and performance (protocol §4c / §4d):
  - Core: `AnalyticsConfig.networkHosts` (default empty),
    `wantsRequest(url)`, `request(method, url, status, durationMs)`,
    `startup(durationMs, kind)`, `frames(frames, slow, frozen, durationMs)`;
    `network.dart` with `hostOf`, `hostAllowed`, `templateRoute`,
    `normalizeMethod` (mirrors js-core). Validator accepts
    `request_summary`, `startup_summary`, `frame_summary`. Conformance runner
    supports `request` / `startup` / `frames` and `networkHosts` (31 scenarios).
  - Flutter: `PixelfreeTapObserver` (root `Listener`, smallest registered node
    or `auto:c<col>r<row>` grid id, drag/long-press/multi-touch filtering, no
    double counting with `AnalyticsTap`); `setup(autocaptureTaps:)`.
  - Flutter: `PixelfreeHttpClient` (`package:http` wrapper; allowlisted hosts
    only, never bodies/headers, excludes the SDK endpoint). README shows a
    Dio interceptor.
  - Flutter: cold `startup_summary` (from `setup` or `appStart` to the first
    frame showing the first screen; sent once, also if diagnostics consent
    arrives later) and per-screen `frame_summary` from
    `SchedulerBinding.addTimingsCallback` (`setup(captureFrames:)`).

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
