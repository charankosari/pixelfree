# pixelfree for Android (Kotlin & Java)

Privacy-first, screenshot-free analytics for native Android apps. Implements the
[pixelfree protocol v1](../../protocol/README.md) and passes all
[conformance scenarios](../../protocol/fixtures/conformance/).

| Module | What it is |
|---|---|
| `core` (`dev.pixelfree.core`) | Pure Kotlin/JVM engine: consent, sessions, validation, queue + persistence, delivery. No Android dependency, no third-party runtime dependency. |
| `pixelfree-android` (`dev.pixelfree.android`) | Android binding (minSdk 23): `Pixelfree` facade, `SharedPreferences` storage, `HttpURLConnection` transport (gzip), lifecycle, auto taps, layout keyframes, frame metrics, crash type capture. No AndroidX dependency. |

## Install

Published on Maven Central (`mavenCentral()` is in every new Android project by default).

**Android app** (Gradle Kotlin DSL):

```kotlin
dependencies {
    implementation("io.github.charankosari:pixelfree-android:0.1.0")
}
```

Gradle Groovy: `implementation 'io.github.charankosari:pixelfree-android:0.1.0'`

**Plain Java / Kotlin on the JVM** (server, desktop, CLI) — just the engine, no Android:

```kotlin
implementation("io.github.charankosari:pixelfree-core:0.1.0")
```

```xml
<!-- Maven -->
<dependency>
  <groupId>io.github.charankosari</groupId>
  <artifactId>pixelfree-core</artifactId>
  <version>0.1.0</version>
</dependency>
```

`pixelfree-android` already includes `pixelfree-core`; you never need both lines.
The Maven group is `io.github.charankosari`; the Java/Kotlin packages stay `dev.pixelfree.*`.

### Releasing (maintainers)

1. Bump `VERSION_NAME` in [`gradle.properties`](gradle.properties) and merge to `main`.
2. `git tag android-v<version> && git push origin android-v<version>`.
3. The **Release Android / Java** workflow tests, signs and publishes both artifacts to
   Maven Central. They appear on search.maven.org within ~30 minutes.

## Setup

### Kotlin

```kotlin
class App : Application() {
    override fun onCreate() {
        val start = SystemClock.elapsedRealtime()
        super.onCreate()
        Pixelfree.setup(
            this,
            PixelfreeConfig.builder("pk_live_abc123", "https://analytics.example.com", BuildConfig.VERSION_NAME)
                .appBuild(BuildConfig.VERSION_CODE.toString())
                .sensitiveScreens("checkout_payment", "login")
                .networkHosts("api.example.com", "*.cdn.example.com")
                .build(),
            AndroidOptions.builder()
                .trackActivities(true)            // screen_view per Activity (opt-in)
                .appStartElapsedRealtimeMs(start) // startup_summary measured from here
                .build(),
        )
    }
}
```

### Java

```java
public class App extends Application {
    @Override public void onCreate() {
        long start = SystemClock.elapsedRealtime();
        super.onCreate();
        PixelfreeConfig config = PixelfreeConfig.builder("pk_live_abc123", "https://analytics.example.com", BuildConfig.VERSION_NAME)
                .sensitiveScreens("checkout_payment", "login")
                .build();
        Pixelfree.setup(this, config, AndroidOptions.builder().appStartElapsedRealtimeMs(start).build());
    }
}
```

All `Pixelfree` members are `@JvmStatic` (`Pixelfree.INSTANCE` also works). Every call is a
no-op before `setup` and never throws into your code. For a plain-HTTP dev server you need a
network security config that allows cleartext to that host.

Config options (`PixelfreeConfig.Builder`): `appBuild`, `flushAt` (200), `flushIntervalMs`
(60 000: one upload per minute), `sendOnBackground` (on; off = closing the app only saves, the next
start sends), `maxQueueSize` (1000), `maxBatchSize` (500), `sessionTimeoutMs` (30 min),
`networkHosts`, `sensitiveScreens`, `debug`, `logger`.
Android options (`AndroidOptions.Builder`): `trackActivities` (off), `autoTaps` (on),
`screenTrees` (on), `layoutKeyframes` (on), `captureCrashes` (on), `frameMetrics` (on, API 24+),
`uiToolkit` (`android_views` | `jetpack_compose`), `appStartElapsedRealtimeMs`.

## Consent

Nothing is captured, stored or sent until you grant a purpose. Show your own consent UI, then:

```kotlin
Pixelfree.setConsent(analytics = true, diagnostics = true, replay = false)
```
```java
Pixelfree.setConsent(new Consent(true, true, false));
```

| Purpose | Enables |
|---|---|
| `analytics` | sessions, lifecycle, screens, taps (no coordinates), scrolls, custom events |
| `diagnostics` | error type names, request summaries, startup time, frame stats |
| `replay` (needs `analytics`) | tap coordinates and layout keyframes (wireframes) |

Revoking a purpose purges its queued events immediately (also from disk). The decision and the
random `anon_id` are persisted. `Pixelfree.reset()` (e.g. on logout) rotates the `anon_id` and
starts a new session; events captured before never share a batch with the new identity.
If you grant `replay`, show a visible recording indicator (App Store/Play policy friendly).

## Screens

```kotlin
Pixelfree.screen("product_detail")                  // stable route names, never URLs with ids
Pixelfree.screen("product_detail", "product_v2")    // optional layout variant
```

`trackActivities(true)` records the Activity simple class name on resume. With the Navigation
component (not a dependency of this SDK), forward destinations yourself:

```kotlin
navController.addOnDestinationChangedListener { _, destination, _ ->
    // Compose: destination.route is a template like "product/{id}" — strip the params.
    val id = destination.route?.substringBefore('/')?.substringBefore('?')
        ?: resources.getResourceEntryName(destination.id)
    Pixelfree.screen(id)
}
```

Screens listed in `sensitiveScreens` still produce a `screen_view` (`sensitive: true`) but taps,
scrolls and layout keyframes are dropped there.

## Taps

Taps are observed automatically at each Activity's window (the `Window.Callback` is wrapped;
touches are always delegated and never consumed). A tap is down → up within 10 dp and 600 ms with
a single pointer. Its `target_id` is the smallest registered view under the finger, otherwise a
coarse grid cell `auto:c<col>r<row>` (8 × 16). Ids are never derived from text, labels or view
names. Register the important views with stable ids:

```kotlin
addToCartButton.pixelfreeTrack("add_to_cart", LayoutKind.BUTTON)
```
```java
Pixelfree.trackView(addToCartButton, "add_to_cart", LayoutKind.BUTTON);
// or PixelfreeViews.pixelfreeTrack(addToCartButton, "add_to_cart", LayoutKind.BUTTON);
```

You can also record taps explicitly — `Pixelfree.tap("add_to_cart")` — e.g. from an
`OnClickListener`; the auto-captured tap of the same gesture is then suppressed (300 ms window).
Coordinates (normalized to the window) are attached only with `replay` consent.
Views are held weakly; `Pixelfree.untrackView(view)` removes one explicitly.

## Screen previews

With `analytics` + `replay` consent, pixelfree sends how each screen is *built* (protocol §4e,
`screen_tree`), so the dashboard can redraw it at full length and put taps and scrolling on it.
It works for XML/Java views and Jetpack Compose, without registering anything.

* **Sent:** boxes, colours, corner radii, borders, font size and weight, number of text lines,
  where images, icons, inputs, buttons and scroll areas are.
* **Never sent:** text, labels, content descriptions, image contents, pixels. Text inputs and
  WebViews are always a hatched block.
* Hide any part yourself: `Pixelfree.hideView(view)` or `view.pixelfreePrivate()`.
* Nothing is read on sensitive screens or without replay consent. A screen is read after it
  settles, at most once per second, and sent only when it looks different.
* Lists (`RecyclerView`, `ListView`, `LazyColumn`) only build visible rows: rows a user scrolled
  past are kept in the picture, rows nobody reached stay empty.

Turn it off with `AndroidOptions.Builder().screenTrees(false)`.

## Layout keyframes (registered views)

With `analytics` + `replay` consent, the SDK snapshots where the **registered** views of the
current screen are (`getLocationInWindow` + size, normalized by the decor view; viewport in dp),
300 ms after a screen change, a registration, a layout pass or scrolling. Identical snapshots are
deduplicated; nothing is captured on sensitive screens. No pixels, text or view hierarchy.

## Scrolls, custom events, errors

```kotlin
Pixelfree.scroll("feed", maxOffsetY = 1840.0, durationMs = 950.0)
Pixelfree.track("add_to_cart", mapOf("item_count" to 1, "currency" to "EUR", "gift" to false))
Pixelfree.captureException(e)            // records e.javaClass.simpleName only
```

Uncaught exceptions are recorded as `error_summary { error_type: "<ClassName>", handled: false }`
(best-effort persisted and flushed for up to 2 s), then the previous handler runs as before.

## Network (opt-in per host)

Only hosts listed in `networkHosts` are recorded, as method + host + **route template**
(`/v2/users/:id/orders`) + status class + duration. Query strings, headers, bodies and full URLs
are never collected. The SDK has no OkHttp dependency; add this interceptor if you use OkHttp:

```kotlin
class PixelfreeInterceptor : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val url = request.url.toString()
        if (!PixelfreeHttp.wants(url)) return chain.proceed(request)
        val start = SystemClock.elapsedRealtime()
        try {
            val response = chain.proceed(request)
            PixelfreeHttp.record(request.method, url, response.code, (SystemClock.elapsedRealtime() - start).toDouble())
            return response
        } catch (e: IOException) {
            PixelfreeHttp.record(request.method, url, 0, (SystemClock.elapsedRealtime() - start).toDouble())
            throw e
        }
    }
}
// OkHttpClient.Builder().addInterceptor(PixelfreeInterceptor()).build()
```

Any other client: call `PixelfreeHttp.record(method, url, status /* 0 = network error */, durationMs)`.

## Performance

* `startup_summary`: from `appStartElapsedRealtimeMs` (or `Pixelfree.setup`) to the first
  resumed Activity / first `screen()`; `warm` after returning from background past the session timeout.
* `frame_summary` (API 24+): frames, slow (> 16.7 ms) and frozen (> 700 ms) frames per screen visit,
  emitted when the screen changes or the Activity pauses.

## What is (and isn't) collected

Collected (per purpose above): random `anon_id`, session ids, event types, screen ids you choose,
registered view ids and their normalized boxes, with replay the layout and style of screens
(boxes, colours, font sizes), tap targets (and, with replay, normalized tap
coordinates), scroll depth, custom event names/props you pass, exception class names, request
route templates of allowlisted hosts, startup and frame timings, app version/build, OS **major**
version, `android`, UI toolkit, phone/tablet/tv.

Never collected: screenshots or pixels, text/labels/content descriptions,
advertising id, Android id or other device identifiers, device model, IP-derived data on the
client, exception messages or stack traces, URLs, query strings, headers or bodies.

### Coarse location (server-side)

The SDK never reads device location and needs no location permission. If enabled for the
project (dashboard → Team & privacy → Location detail; default: country + region), the
**server** looks up the request IP in an offline GeoIP database, stores only country/region
(optionally city) and **discards the IP**. Disclose this as “Coarse Location” in your
app-store privacy labels.

## Delivery

Batches (≤ 500 events, never mixing identities) go to `POST {endpoint}/v1/events/batch` with
`X-Project-Key`, gzip for bodies ≥ 1 KB, on a background worker thread. 202 → done; 401 → drop and
pause until restart; 413 → split in half; 429 → wait `Retry-After` (default 60 s); 408/5xx/network
→ exponential backoff with jitter (1 s … 5 min, same `batch_id` and event ids); other 4xx → drop.
The unsent queue survives process death (persisted immediately on background, consent changes,
reset and after each acknowledged batch; debounced ≤ 1 s otherwise).

## Development

```sh
./gradlew :core:test                        # unit tests + 38 protocol conformance scenarios
./gradlew :pixelfree-android:testDebugUnitTest
./gradlew :pixelfree-android:assembleRelease
./gradlew :ui-tests:testDebugUnitTest       # real Java and Compose screens, on the JVM
```

Requires JDK 17+ and an Android SDK (`sdk.dir` in `local.properties`). Gradle 9.4.1 / AGP 9.2.1 /
Kotlin 2.3.20. `gradle.properties` caps the build at ~1 GB heap with no daemon.

## Limitations

* Jetpack Compose: auto taps work (window level) but resolve to grid cells unless you register
  `View`s; there is no Compose `Modifier` for ids yet. Screen previews place the tap on the exact
  element either way. Use `uiToolkit(UI_TOOLKIT_COMPOSE)`
  and report screens via the Navigation listener above.
* Dialogs/popups have their own windows and are not observed for taps.
* Events captured in the few ms before stored state has loaded (right after `setup`) are dropped;
  the current screen is remembered and consent set early is applied.
