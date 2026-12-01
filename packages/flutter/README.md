# app_analytics (Flutter)

Privacy-first, **screenshot-free** mobile analytics for Flutter. Implements
[protocol v1](../../protocol/README.md) and the [consent model](../../protocol/consent.md).

- No screen capture, no view-hierarchy dumps, **no text-input capture**.
- Nothing is captured, stored or sent until your app calls `setConsent`.
- Three independent purposes: `analytics`, `diagnostics`, `replay`.

> Status: 0.1.0, pre-release. The queue is in-memory only (persistence is planned
> for v0.2), so events not yet flushed are lost if the process is killed.

## Install

```yaml
dependencies:
  app_analytics:
    path: ../app-analytics/packages/flutter   # until published
```

Requires Flutter ≥ 3.27 / Dart ≥ 3.6.

## Setup

```dart
import 'package:app_analytics/app_analytics.dart';
import 'package:flutter/material.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await AppAnalytics.setup(const AnalyticsConfig(
    projectKey: 'pk_live_abc123',
    endpoint: 'https://ingest.example.com',
    appVersion: '1.2.0',
    appBuild: '120',
    // Taps and scrolls are dropped on these screens; screen_view is kept
    // and marked `sensitive: true`. Custom events and errors are kept.
    sensitiveScreens: {'login', 'checkout_payment'},
  ));
  runApp(const ShopApp());
}
```

`setup` loads a previously stored consent decision. If the user already
granted analytics on an earlier launch, a session starts immediately.

## Consent

Your app owns the consent UI. Call `setConsent` with the user's choice — it is
persisted and survives restarts:

```dart
await AppAnalytics.setConsent(const Consent(
  analytics: true,    // sessions, screens, taps (no coordinates), scrolls, custom events
  diagnostics: true,  // error_summary (error *type* name only)
  replay: false,      // tap x/y coordinates; no effect without analytics
));
```

Revoking a purpose immediately stops capture **and purges unsent events** for it.
Revoking `replay` strips coordinates from queued taps. On logout call
`AppAnalytics.reset()` to rotate the anonymous id and start a new session.

If you enable `replay`, show a visible recording indicator (Apple App Review
Guideline 2.5.14).

## Screens — navigator observer

```dart
MaterialApp(
  navigatorObservers: [AppAnalyticsNavigatorObserver()],
  routes: {
    'home': (_) => const HomePage(),
    'product': (_) => const ProductPage(),
  },
);
```

- Tracks `PageRoute`s on push / pop / replace. Dialogs and bottom sheets are
  ignored unless `trackPopupRoutes: true`.
- Uses `RouteSettings.name` (query/fragment stripped); unnamed routes are
  skipped. Names must be **stable ids** matching `^[A-Za-z0-9_.:/-]{1,128}$`
  — never paths containing user or record ids. Map them yourself if needed:

```dart
AppAnalyticsNavigatorObserver(
  screenNameExtractor: (settings) =>
      settings.name?.startsWith('/product/') == true ? 'product' : settings.name,
);
```

Or report screens manually: `AppAnalytics.screen('product', layoutId: 'product_v2')`.

## Taps

```dart
AnalyticsTap(
  targetId: 'add_to_cart',
  child: ElevatedButton(onPressed: addToCart, child: const Text('Add to cart')),
);
```

`AnalyticsTap` uses a raw `Listener`, which never joins the gesture arena, so the
child's behaviour is unchanged. Only *completed* taps (down + up within touch
slop and the long-press timeout) are recorded. Normalized coordinates (0..1 of
the view) are computed, but the core attaches them **only when replay consent
is granted**; otherwise the `tap` is sent without `x`/`y`.

## Scrolls

```dart
AnalyticsScrollTracker(
  targetId: 'product_list',
  child: ListView.builder(itemBuilder: buildItem),
);
```

Each vertical scroll gesture (drag + fling) becomes one `scroll_summary` with
the deepest offset reached and the gesture duration.

## Custom events and errors

```dart
AppAnalytics.track('purchase_completed', {'item_count': 2, 'currency': 'INR'});

try {
  await api.load();
} catch (e) {
  AppAnalytics.captureError(e.runtimeType.toString(), handled: true);
}
```

Event names: `^[a-z][a-z0-9_]{0,63}$`. Props: ≤ 20 keys (`^[a-z][a-z0-9_]{0,39}$`),
values string (≤ 128 chars) / number / bool / null, no nesting. Invalid events are
**dropped entirely**, never truncated (enable `debug: true` to see why).

Uncaught errors (`FlutterError.onError`, `PlatformDispatcher.onError`) are
reported automatically with the error's `runtimeType` name only — existing
handlers are chained. Disable with `AppAnalytics.setup(config, captureErrors: false)`.
Note: in obfuscated release builds the type name is obfuscated.

## What is collected

| Collected (with consent) | Never collected |
|---|---|
| Random `anon_id` (UUID, rotated by `reset()`) | Screenshots / screen recordings |
| Session id, sequence numbers, timestamps | Text field contents, keystrokes, semantics labels |
| Screen ids you define, `prev_screen_id`, layout id | Advertising IDs, device IDs, IP-derived identifiers in the SDK |
| Tap target ids; x/y **only with replay consent** | Device model, exact OS build |
| Scroll depth + duration | Error messages, stack traces |
| Custom event names + validated props | Anything before consent |
| Error *type* names, handled flag | URLs with parameters (screen ids must be stable names) |
| App version/build, platform, OS **major** version, form factor | |

## Lifecycle & delivery

- Background/foreground map to `AppLifecycleListener.onHide` / `onShow`
  (app invisible / visible). Backgrounding flushes the queue.
- A new session starts after ≥ 30 min in background (`sessionTimeoutMs`).
- Flushes at 20 queued events (`flushAt`), every 15 s (`flushIntervalMs`), on
  background, or via `AppAnalytics.flush()`.
- Failed sends are retried with the same `batch_id` (exponential backoff with
  jitter, 1 s … 5 min); `429 Retry-After` is honoured; a `401` pauses sending.
- Android `os_version` is not auto-detected (Dart only exposes the kernel
  version there). Pass `deviceInfo: DeviceInfo(platform: 'android', osVersion: '15', ...)`
  to `setup` if you already get it from e.g. `device_info_plus`.

## Testing

```
flutter test
```

`test/conformance_test.dart` runs every scenario in
`protocol/fixtures/conformance/scenarios.v1.json` against the pure-Dart core
(`package:app_analytics/app_analytics_core.dart`, no Flutter imports).

## License

Apache-2.0 — see the repository root.
