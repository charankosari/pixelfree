# pixelfree_analytics

The Flutter SDK of [pixelfree](https://github.com/charankosari/pixelfree).

Privacy-first, **screenshot-free** mobile analytics for Flutter. Implements
[protocol v1](../../protocol/README.md) and the [consent model](../../protocol/consent.md).

- No screen capture and no text. With replay consent the *layout and style* of
  screens is sent (see *Screen previews*), never characters or pixels.
- Nothing is captured, stored or sent until your app calls `setConsent`.
- Three independent purposes: `analytics`, `diagnostics`, `replay`.

> Status: 0.1, early. Events are saved on the device until they are sent.

## Install

```sh
flutter pub add pixelfree_analytics
```

It sends to your own server, for example [`@pixelfree/server`](https://www.npmjs.com/package/@pixelfree/server):
`npx @pixelfree/server` with `PROJECT_KEY` set.

Requires Flutter ≥ 3.27 / Dart ≥ 3.6.

## Setup

```dart
import 'package:pixelfree_analytics/pixelfree_analytics.dart';
import 'package:flutter/material.dart';

Future<void> main() async {
  final appStart = DateTime.now(); // optional: startup time from here
  WidgetsFlutterBinding.ensureInitialized();
  await Pixelfree.setup(
    const AnalyticsConfig(
      projectKey: 'pk_live_abc123',
      endpoint: 'https://ingest.example.com',
      appVersion: '1.2.0',
      appBuild: '120',
      // Taps and scrolls are dropped on these screens; screen_view is kept
      // and marked `sensitive: true`. Custom events and errors are kept.
      sensitiveScreens: {'login', 'checkout_payment'},
      // Opt-in per host for request summaries (diagnostics consent).
      networkHosts: ['api.shop.com', '*.cdn.shop.com'],
    ),
    appStart: appStart,
  );
  runApp(const ShopApp());
}

class ShopApp extends StatelessWidget {
  const ShopApp({super.key});

  @override
  Widget build(BuildContext context) => MaterialApp(
        navigatorObservers: [PixelfreeNavigatorObserver()],
        routes: {/* ... */},
      );
}
```

That is the whole integration: taps, scrolling and screen previews need no
wrapper widgets.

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

### Auto-captured taps

Completed taps are recorded everywhere after `setup`, with nothing to wrap. The
SDK listens to the engine's pointer data and passes it on unchanged, so it never
enters the gesture arena and never changes how your widgets react.
(`PixelfreeTapObserver` is optional: use it for a second core, or with
`enabled: false` to leave taps out in one part of the app.)

The `target_id` of an auto-captured tap is resolved without ever looking at
text, semantics labels or widget names (protocol §4c):

1. the id of the **smallest** `PixelfreeNode` / `AnalyticsTap` registered in the
   current screen's `PixelfreeLayoutScope` whose box contains the tap; else
2. `auto:c<col>r<row>`, the cell of a coarse 8 × 16 grid over the screen
   (e.g. `auto:c3r12`).

A movement > 10 logical px, a press longer than 600 ms or a second finger
means "not a tap". Taps on an `AnalyticsTap` are recorded once, by the
`AnalyticsTap`. Nothing is measured or sent without analytics consent; sensitive
screens drop taps; coordinates are attached only with replay consent. Opt out
with `Pixelfree.setup(config, autocaptureTaps: false)`.

### Explicit taps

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

## Screen previews

With `analytics` **and** `replay` consent, the SDK sends how each screen is
*built* (`screen_tree`, protocol §4e), so the dashboard can redraw it at full
length and place taps and scrolling on it. Nothing needs to be wrapped.

- **Sent:** boxes, colours, corner radii, borders, font size and weight, number
  of text lines, where images, icons, inputs, buttons and scroll areas are.
- **Never sent:** text, labels, semantics, image contents or URLs, pixels.
  Text inputs are always a hatched block.
- Hide any part yourself: `PixelfreePrivate(child: BalanceCard())`.
- Nothing is read on `sensitiveScreens` or without replay consent.
- A screen is read after it settles, after taps and after scrolling, at most
  once per second, and sent only when it looks different.
- Lazy lists only build visible rows: rows a user scrolled past are kept in the
  picture, rows nobody reached stay empty.
- `CustomPaint` drawings are shown as a plain box.

Turn it off with `Pixelfree.setup(config, screenTrees: false)`.

## Wireframe replay (registered components)

The older, opt-in form sends only components you register, as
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
  images, pixels, or unregistered widgets.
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

## Network requests

Request summaries are **opt-in per host** (`AnalyticsConfig.networkHosts`:
exact hosts, or `*.example.com` for subdomains, not the apex) and need
**diagnostics** consent. Use `PixelfreeHttpClient` wherever you use
`package:http`:

```dart
final client = PixelfreeHttpClient(); // or PixelfreeHttpClient(myInnerClient)
final res = await client.get(Uri.parse('https://api.shop.com/v2/users/12345/orders?token=abc'));
// => request_summary {method: GET, host: api.shop.com,
//      route: /v2/users/:id/orders, status_class: 2, duration_ms: 87}
```

Only the method, host, a **route template** (ids, UUIDs, hex, long or unusual
segments become `:id`; at most 8 segments + `:rest`; query and fragment
dropped), the status class (`2` for 2xx, ..., `0` for a network error) and the
duration until the response headers arrived are recorded. Bodies, headers,
query strings and full URLs never leave the device. Requests to other hosts
and to the SDK's own endpoint pass through untouched and unmeasured.

Using Dio? A small interceptor does the same (no extra dependency in this
package):

```dart
class PixelfreeDioInterceptor extends Interceptor {
  @override
  void onRequest(RequestOptions o, RequestInterceptorHandler h) {
    o.extra['pf_sw'] = Stopwatch()..start();
    h.next(o);
  }

  void _record(RequestOptions o, int status) {
    final sw = o.extra['pf_sw'] as Stopwatch?, core = Pixelfree.core;
    final url = o.uri.toString();
    if (sw != null && core != null && core.wantsRequest(url)) {
      core.request(o.method, url, status, sw.elapsedMicroseconds / 1000);
    }
  }

  @override
  void onResponse(Response r, ResponseInterceptorHandler h) {
    _record(r.requestOptions, r.statusCode ?? 0);
    h.next(r);
  }

  @override
  void onError(DioException e, ErrorInterceptorHandler h) {
    _record(e.requestOptions, e.response?.statusCode ?? 0);
    h.next(e);
  }
}
// dio.interceptors.add(PixelfreeDioInterceptor());
```

(Skip your ingestion endpoint's host in `networkHosts`; the interceptor above
does not exclude it.)

## Performance

With **diagnostics** consent:

- **`startup_summary`** (`cold`, once per process): from `Pixelfree.setup`
  (or the `appStart` you pass) to the end of the first frame that shows the
  first screen. If diagnostics consent is granted later, it is sent then (once).
- **`frame_summary`** per screen visit, emitted when the screen changes or the
  app is hidden (only if frames were rendered): frames, `slow_frames`
  (`FrameTiming.totalSpan` > 16.7 ms; includes frozen ones), `frozen_frames`
  (> 700 ms) and the visit duration. Counted from
  `SchedulerBinding.addTimingsCallback`; it carries the screen, so it also
  needs analytics consent. Disable with `setup(config, captureFrames: false)`.

Both carry `screen_id` only with analytics consent, like `error_summary`.
Warm starts are not reported yet.

## What is collected

| Collected (with consent) | Never collected |
|---|---|
| Random `anon_id` (UUID, rotated by `reset()`) | Screenshots / screen recordings |
| Session id, sequence numbers, timestamps | Text field contents, keystrokes, semantics labels |
| Screen ids you define, `prev_screen_id`, layout id | Advertising IDs, device IDs, IP-derived identifiers in the SDK |
| Tap target ids; x/y **only with replay consent** | Device model, exact OS build |
| Layout and style of screens (boxes, colours, font sizes) **only with replay consent** | Text, labels or pixels of any widget |
| Scroll depth + duration | Error messages, stack traces |
| Custom event names + validated props | Anything before consent |
| Error *type* names, handled flag | URLs with parameters (screen ids must be stable names) |
| Request method, host, route template, status class, duration (**allowlisted hosts + diagnostics only**) | Request/response bodies, headers, query strings, full URLs |
| Startup time, per-screen frame counts (**diagnostics only**) | |
| App version/build, platform, OS **major** version, form factor | |

### Coarse location (server-side)

The SDK never reads device location and needs no location permission. If enabled for the
project (dashboard → Team & privacy → Location detail; default: country + region), the
**server** looks up the request IP in an offline GeoIP database, stores only country/region
(optionally city) and **discards the IP**. Disclose this as “Coarse Location” in your
app-store privacy labels.

## Lifecycle & delivery

- Background/foreground map to `AppLifecycleListener.onHide` / `onShow`
  (app invisible / visible). Backgrounding flushes the queue.
- A new session starts after ≥ 30 min in background (`sessionTimeoutMs`).
- One upload per minute of use (`flushIntervalMs`), earlier at 200 queued events
  (`flushAt`), on background, or via `Pixelfree.flush()`.
- Unsent events are saved on the device and sent the next time the app starts.
  With `sendOnBackground: false` closing the app only saves them.
- Failed sends are retried with the same `batch_id` (exponential backoff with
  jitter, 1 s … 5 min); `429 Retry-After` is honoured; a `401` pauses sending.
- The Android version is read with `device_info_plus`. To set the device details
  yourself, pass `deviceInfo: DeviceInfo(platform: 'android', osVersion: '15', ...)` to `setup`.

## Testing

```
flutter test
```

Run from a clone of the repository: `test/conformance_test.dart` runs every scenario in
`protocol/fixtures/conformance/scenarios.v1.json` against the pure-Dart core
(`package:pixelfree_analytics/pixelfree_core.dart`, no Flutter imports).

## License

Apache-2.0, see [LICENSE](LICENSE).
