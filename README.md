# pixelfree

Privacy-first, **screenshot-free** mobile analytics. You get product analytics,
funnels, journeys and wireframe ("semantic") session replay, built from small,
sanitized interaction events. No screen pixels, video, audio or typed text are
collected.

| Area | Path | Status |
|---|---|---|
| Protocol v1 (contract for every SDK) | [`protocol/`](protocol/) | ✅ spec, JSON Schema, 17 conformance scenarios |
| JS core engine | [`packages/js-core`](packages/js-core) | ✅ passes all conformance scenarios |
| React Native / Expo SDK | [`packages/react-native`](packages/react-native) | ✅ typechecked (RN 0.76–0.88, React 18/19), unit-tested |
| Flutter SDK | [`packages/flutter`](packages/flutter) | ✅ `flutter analyze` clean; 83 tests incl. all 17 conformance scenarios |
| Ingestion + query API (Rust/Axum) | [`services/ingestion`](services/ingestion) | ✅ 42 tests; verified end-to-end (dedup, gzip, auth, per-event rejection) |
| Infra (ClickHouse, Postgres, Docker Compose) | [`infra/`](infra/) | ✅ `docker compose -f infra/docker-compose.yml up -d --build` |
| Dashboard (React) | [`dashboard/`](dashboard/) | ✅ overview, sessions + wireframe replay, screens, funnels |
| Expo example shop app | [`examples/expo-shop`](examples/expo-shop) | ✅ bundles with Metro; consent banner, replay indicator, sensitive screen |
| Android (Kotlin/Java), iOS (Swift), web | `packages/android`, … | ⏳ later — each must pass `protocol/fixtures/conformance` |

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

License: Apache-2.0.
