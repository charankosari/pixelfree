# pixelfree

Privacy-first, **screenshot-free** mobile analytics. You get product analytics,
funnels, journeys and wireframe ("semantic") session replay, built from small,
sanitized interaction events. No screen pixels, video, audio or typed text are
collected.

| Area | Path | Status |
|---|---|---|
| Protocol v1 (contract for every SDK) | [`protocol/`](protocol/) | ✅ spec, JSON Schema, **31 conformance scenarios** (offline queue, layout keyframes, auto taps, network/perf) |
| JS core engine | [`packages/js-core`](packages/js-core) | ✅ 48 tests: conformance, persistence, gzip, layout, route templating |
| React Native / Expo SDK | [`packages/react-native`](packages/react-native) | ✅ 11 tests; RN 0.76–0.88, React 18/19; auto taps, wireframe replay, XHR/fetch summaries, startup; verified on Android emulator |
| Flutter SDK (`pixelfree_analytics` on pub.dev) | [`packages/flutter`](packages/flutter) | ✅ 196 tests incl. all 31 scenarios; auto taps, wireframe replay, http client, startup, frame stats |
| Android SDK (Kotlin/Java) | [`packages/android`](packages/android) | ✅ `core`: 71 tests incl. all 31 scenarios + Java interop + live server round-trip; `pixelfree-android` AAR builds (minSdk 23, no AndroidX) |
| Ingestion + query API (Rust/Axum) | [`services/ingestion`](services/ingestion) | ✅ 71 tests; heatmaps, rage/dead taps, performance, funnels, replay; dedup, gzip, per-event validation |
| Accounts, roles, deletion, retention | [`services/ingestion`](services/ingestion) | ✅ email/password logins (argon2id), owner/viewer roles, members, "delete my data", hourly retention, audit log |
| Infra (ClickHouse, Postgres, Docker Compose) | [`infra/`](infra/) | ✅ `docker compose -f infra/docker-compose.yml up -d --build`; migrations in `infra/*/migrations` |
| Dashboard (React) | [`dashboard/`](dashboard/) | ✅ overview, sessions + **wireframe replay**, screens, **heatmaps**, **issues**, **performance**, funnels, team & privacy |
| Expo example shop app | [`examples/expo-shop`](examples/expo-shop) | ✅ first-run onboarding (privacy choice, notification permission, sign-up), replay indicator, sensitive screen, layout scopes, dead-tap demo |
| Android example shop app (Kotlin) | [`examples/android-shop`](examples/android-shop) | ✅ same flows as expo-shop (incl. onboarding) on `pixelfree-android`; driven by the testbed on an Android 15 emulator |
| Flutter example shop app | [`examples/flutter-shop`](examples/flutter-shop) | 🧪 same flows/labels as expo-shop; not yet built on this machine (needs Flutter SDK) |
| Real-device testbed | [`testbed/`](testbed) | ✅ bots install the apps fresh and use them like new users (onboarding, privacy choice, Android permission dialog, sign-up, shopping); scripted + Claude-driven personas; wiretap proxy with fault injection; verifies journeys, taps, consent, typed-text privacy, zero loss |
| Traffic simulator | [`examples/simulator`](examples/simulator) | ✅ realistic sessions incl. layouts, rage/dead taps, network, frames (volume/load) |
| iOS (Swift), web | — | ⏳ next — each must pass `protocol/fixtures/conformance` |

## How the pieces fit

```
RN / Flutter / Android / iOS SDK ──► consent gate ──► validate ──► queue ──► POST /v1/events/batch
                                                                                 │
                                       Rust ingestion ──► ClickHouse (events) + Postgres (projects)
                                                                                 │
                                                 React dashboard ◄── /v1/admin query API
```

## Adding a new platform SDK

1. Read [`protocol/README.md`](protocol/README.md) and [`protocol/consent.md`](protocol/consent.md).
2. Implement the core (consent, sessions, validation, queue, delivery), using
   `packages/js-core/src/core.ts` as the reference implementation.
3. Write a runner for [`protocol/fixtures/conformance/scenarios.v1.json`](protocol/fixtures/conformance/)
   (see `packages/js-core/test/conformance.test.ts`). All scenarios must pass.
4. Add a platform binding for lifecycle, navigation, taps, scrolls and errors.

## Development

```bash
pnpm install
pnpm test                                             # js-core + react-native
docker compose -f infra/docker-compose.yml up -d --build   # set PIXELFREE_PORT=8090 if 8080 is taken
pnpm --filter @pixelfree/core build
node examples/simulator/simulate.mjs --users 60 --endpoint http://localhost:8080
pnpm --filter @pixelfree/dashboard dev            # http://localhost:5173, token: dev-admin-token
```

## Releasing (npm)

`@pixelfree/core`, `@pixelfree/react-native` and `@pixelfree/server` are published with
[Changesets](https://github.com/changesets/changesets):

1. In your PR, run `pnpm changeset` and describe the change (patch / minor / major).
2. When it lands on `main`, the **Release** workflow opens a "chore: version packages" PR.
3. Merging that PR publishes to npm (with provenance) and tags the release.

`@pixelfree/core` and `@pixelfree/react-native` always share one version number.
The workflow needs an `NPM_TOKEN` repository secret (an npm automation token).

## Releasing (Flutter)

`packages/flutter` is published to pub.dev as `pixelfree_analytics` (the name `pixelfree` belongs to
another package). Raise the version in `pubspec.yaml` and `CHANGELOG.md`, run
`node scripts/sync-versions.mjs`, then push a tag `flutter-v<version>`. The **Release Flutter**
workflow tests and publishes it.

License: Apache-2.0.
