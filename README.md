# app-analytics

Privacy-first, **screenshot-free** mobile analytics. You get product analytics,
funnels, journeys and wireframe ("semantic") session replay, built from small,
sanitized interaction events. No screen pixels, video, audio or typed text are
collected.

| Area | Path | Status |
|---|---|---|
| Protocol v1 (contract for every SDK) | [`protocol/`](protocol/) | ✅ spec, JSON Schema, 17 conformance scenarios |
| JS core engine | [`packages/js-core`](packages/js-core) | ✅ passes all conformance scenarios |
| React Native / Expo SDK | [`packages/react-native`](packages/react-native) | ✅ typechecked, unit-tested; not yet run in an app |
| Flutter SDK | [`packages/flutter`](packages/flutter) | ⚠️ written, **not yet compiled** (Flutter not installed on dev machine) |
| Ingestion + query API (Rust/Axum) | [`services/ingestion`](services/ingestion) | 🚧 in progress |
| Infra (ClickHouse, Postgres, Docker Compose) | [`infra/`](infra/) | 🚧 in progress |
| Dashboard (React) | `dashboard/` | ⏳ next |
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
pnpm test        # js-core + react-native
pnpm typecheck
```

License: Apache-2.0.
