# pixelfree (Flutter)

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
  pixelfree:
    path: ../pixelfree/packages/flutter   # until published
```

Requires Flutter ≥ 3.27 / Dart ≥ 3.6.

## Setup

```dart
import 'package:pixelfree/pixelfree.dart';
import 'package:flutter/material.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await Pixelfree.setup(const AnalyticsConfig(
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
await Pixelfree.setConsent(const Consent(
  analytics: true,    // sessions, screens, taps (no coordinates), scrolls, custom events
  diagnostics: true,  // error_summary (error *type* name only)
  replay: false,      // tap x/y + wireframe keyframes; no effect without analytics
));
```

Revoking a purpose immediately stops capture **and purges unsent events** for it.
Revoking `replay` strips coordinates from queued taps and purges queued
layout keyframes. On logout call
`Pixelfree.reset()` to rotate the anonymous id and start a new session.

If you enable `replay`, show a visible recording indicator (Apple App Review
Guideline 2.5.14).

## Screens — navigator observer

```dart
MaterialApp(
  navigatorObservers: [PixelfreeNavigatorObserver()],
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
PixelfreeNavigatorObserver(
  screenNameExtractor: (settings) =>
      settings.name?.startsWith('/product/') == true ? 'product' : settings.name,
);
```

Or report screens manually: `Pixelfree.screen('product', layoutId: 'product_v2')`.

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

## Wireframe replay

Replay in pixelfree is **semantic**: instead of screenshots, the SDK sends
`layout_keyframe` events — the window rectangles of components *you* register,
so the dashboard can draw a wireframe and light up taps on it.

```dart
PixelfreeLayoutScope(
  screenId: 'product',            // same id as the route / Pixelfree.screen()
  child: AnalyticsScrollTracker(
    targetId: 'product_scroll',
    child: ListView(children: [
      PixelfreeNode(id: 'hero', kind: 'image', child: HeroImage()),
      PixelfreeNode(id: 'title', kind: 'text', child: Text(product.name)),
      AnalyticsTap(                  // registers itself as kind `button`
        targetId: 'add_to_cart',
        child: ElevatedButton(onPressed: addToCart, child: const Text('Add')),
      ),
    ]),
  ),
)
```

- `PixelfreeLayoutScope` marks one screen. It is captured only while the
  current screen equals its `screenId` (covered pages are never captured).
- `PixelfreeNode(id, kind)` registers a box; `kind` is one of `button`, `text`,
  `image`, `input`, `list`, `card`, `container`, `other`. Use the same `id` as
  the component's `AnalyticsTap.targetId`. `AnalyticsTap` inside a scope
  registers itself (`registerLayoutNode: false` to opt out).
- Keyframes are captured after a frame, debounced by 300 ms, when the scope or
  a node mounts/unmounts, on route changes, on consent changes via
  `Pixelfree.setConsent`, and when a scroll ends inside an
  `AnalyticsScrollTracker` below the scope. Call
  `PixelfreeLayoutScope.recapture(context)` after other layout changes
  (e.g. content loaded). Identical consecutive keyframes are deduplicated.

Privacy guarantees:

- Only the id, kind and normalized rectangle (`x, y, w, h` ÷ the view's logical
  size, 4 decimals) of explicitly registered widgets — never text, labels,
  images, pixels, or unregistered widgets. There is no tree walk.
- Requires **both** `analytics` and `replay` consent; nothing is measured
  otherwise. Never captured on `sensitiveScreens` or when no screen is known.
- Revoking `replay` purges queued keyframes (also after a restart).

## Custom events and errors

```dart
Pixelfree.track('purchase_completed', {'item_count': 2, 'currency': 'INR'});

try {
  await api.load();
} catch (e) {
  Pixelfree.captureError(e.runtimeType.toString(), handled: true);
}
```

Event names: `^[a-z][a-z0-9_]{0,63}$`. Props: ≤ 20 keys (`^[a-z][a-z0-9_]{0,39}$`),
values string (≤ 128 chars) / number / bool / null, no nesting. Invalid events are
**dropped entirely**, never truncated (enable `debug: true` to see why).

Uncaught errors (`FlutterError.onError`, `PlatformDispatcher.onError`) are
reported automatically with the error's `runtimeType` name only — existing
handlers are chained. Disable with `Pixelfree.setup(config, captureErrors: false)`.
Note: in obfuscated release builds the type name is obfuscated.

## What is collected

| Collected (with consent) | Never collected |
|---|---|
| Random `anon_id` (UUID, rotated by `reset()`) | Screenshots / screen recordings |
| Session id, sequence numbers, timestamps | Text field contents, keystrokes, semantics labels |
| Screen ids you define, `prev_screen_id`, layout id | Advertising IDs, device IDs, IP-derived identifiers in the SDK |
| Tap target ids; x/y **only with replay consent** | Device model, exact OS build |
| Rectangles of registered layout nodes **only with replay consent** | Text, labels or pixels of any widget |
| Scroll depth + duration | Error messages, stack traces |
| Custom event names + validated props | Anything before consent |
| Error *type* names, handled flag | URLs with parameters (screen ids must be stable names) |
| App version/build, platform, OS **major** version, form factor | |

## Lifecycle & delivery

- Background/foreground map to `AppLifecycleListener.onHide` / `onShow`
  (app invisible / visible). Backgrounding flushes the queue.
- A new session starts after ≥ 30 min in background (`sessionTimeoutMs`).
- Flushes at 20 queued events (`flushAt`), every 15 s (`flushIntervalMs`), on
  background, or via `Pixelfree.flush()`.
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
(`package:pixelfree/pixelfree_core.dart`, no Flutter imports).

## License

Apache-2.0 — see the repository root.
