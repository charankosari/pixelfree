# Android shop example (Kotlin, Views)

The native-Android twin of [`expo-shop`](../expo-shop): same screens, ids and flows, built on
[`pixelfree-android`](../../packages/android) with no AndroidX and no XML layouts.

home → product → cart → checkout → payment (sensitive) → order_confirmed

* Consent banner (nothing is sent until the user chooses) and a "Replay on" indicator.
* Registered views (`pixelfreeTrack`) → tap targets + wireframe replay keyframes.
* `wishlist` button does nothing on purpose (dead/rage tap demo).
* `add_to_cart` / `purchase_completed` custom events; "Simulate handled error" records
  `IllegalStateException` only (never the message).
* Product screen makes a real request to `{endpoint}/healthz` → `request_summary`.
* `payment` is a sensitive screen: `screen_view` only, no taps or layout.

## Run

```sh
# server on :8090 (see repo README), emulator running
./gradlew :app:installDebug                       # endpoint defaults to http://10.0.2.2:8090
./gradlew :app:installDebug -PpixelfreeEndpoint=http://192.168.1.5:8090   # physical device
```

The SDK is built from source via `includeBuild("../../packages/android")`. Requires JDK 17+ and
`sdk.dir` in `local.properties`.
