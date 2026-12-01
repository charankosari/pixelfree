# pixelfree-server

Rust (Axum + Tokio) service that serves both **event ingestion** (`POST /v1/events/batch`)
and the **admin/query API** (`/v1/admin/...`) used by the dashboard.
The wire contract is [`protocol/README.md`](../../protocol/README.md) and
[`protocol/schema/batch.v1.schema.json`](../../protocol/schema/batch.v1.schema.json)
(embedded into the binary at compile time).

Storage: events → ClickHouse (HTTP interface); projects/keys, users, memberships, login
sessions and the audit log → Postgres.

## Run

Full local stack (ClickHouse + Postgres + server on :8080):

```sh
docker compose -f infra/docker-compose.yml up -d --build
curl localhost:8080/healthz      # ok
```

A demo project with public key `pk_demo_local` is seeded; the dev admin token is
`dev-admin-token`.

Server only, against existing databases:

```sh
cd services/ingestion
ADMIN_TOKEN=dev-admin-token \
DATABASE_URL=postgres://pixelfree:pixelfree@localhost:5432/pixelfree \
CLICKHOUSE_URL=http://localhost:8123 CLICKHOUSE_USER=pixelfree CLICKHOUSE_PASSWORD=pixelfree \
cargo run --release
```

Tests (no databases needed — storage is behind traits with in-memory fakes):

```sh
cargo test
cargo clippy --all-targets -- -D warnings
```

## Configuration

| Env var | Default | Notes |
|---|---|---|
| `ADMIN_TOKEN` | — (**required**) | Superuser bearer token for `/v1/admin` and `/v1/auth` (users log in with sessions instead). The server refuses to start without it. |
| `BIND_ADDR` | `0.0.0.0:8080` | |
| `DATABASE_URL` | `postgres://pixelfree:pixelfree@localhost:5432/pixelfree` | Pool connects lazily; requests return 503 until reachable. |
| `CLICKHOUSE_URL` | `http://localhost:8123` | HTTP interface. Plain HTTP only in this MVP (no TLS compiled in). |
| `CLICKHOUSE_USER` / `CLICKHOUSE_PASSWORD` | `default` / empty | Sent as `X-ClickHouse-User` / `X-ClickHouse-Key`. |
| `CLICKHOUSE_DB` | `pixelfree` | |
| `RATE_LIMIT_PER_SEC` | `200` | Token-bucket refill per project key (requests/s). `0` disables. |
| `RATE_LIMIT_BURST` | `1000` | Bucket capacity per project key. |
| `KEY_CACHE_TTL_SECS` | `30` | In-memory cache of project-key lookups (positive and negative). |
| `HEATMAP_MIN_SESSIONS` | `5` | Privacy threshold for `/heatmap`: below this many distinct sessions with coordinate taps on the screen, cells and targets are withheld (`"suppressed": true`). |
| `GEOIP_DB_PATH` | unset (geo disabled) | DB-IP City Lite `.mmdb` for [coarse location](#coarse-location-geo). Unset, missing or unreadable → the server starts normally with geo disabled (logged once at startup). Compose: `/geoip/dbip-city-lite.mmdb`. |
| `TRUST_PROXY` | `false` | `true` = client IP is the **first** `X-Forwarded-For` address (fallback: TCP peer). Enable only behind a reverse proxy that overwrites the header, otherwise clients can choose their location. The dev compose sets `true` for testing. |
| `GEO_MIN_USERS` | `5` | k-anonymity threshold for `/geo`: groups with fewer distinct users are folded into `"other"`. |
| `RUST_LOG` | `info,tower_http=info` | `tracing` filter. |
| `LOG_FORMAT` | text | `json` for structured JSON logs. |

Logs never contain event payloads: only project id, counts and sizes. Validation error
messages mask instance values.

## Ingestion — `POST /v1/events/batch`

Headers: `Content-Type: application/json`, `X-Project-Key: pk_…`, optional
`Content-Encoding: gzip`.

Processing order:

1. `X-Project-Key` missing / unknown / disabled → **401**.
2. Per-key token bucket exhausted → **429** with `Retry-After: <seconds>`.
3. `Content-Encoding` other than `gzip`/`identity` → **415**.
4. Body > 1 MiB (decompressed; wire limit 1 MiB + 64 KiB) → **413**. More than 500
   events → **413** (so SDKs split the batch, see deviations below).
5. Not JSON / envelope fails the schema → **400** `{"error": "...", "details": ["/pointer: message", …]}`.
6. Body `project_key` ≠ `X-Project-Key` → **400**.
7. Each event validated individually against `$defs/event`; valid ones are inserted in
   one ClickHouse `INSERT … FORMAT JSONEachRow`. Insert failure → **503** (client retries;
   duplicates are removed by ReplacingMergeTree).
8. Coarse location: the client IP is resolved once per batch to the fields allowed by the
   project's `geo_level` and then dropped (see [Coarse location](#coarse-location-geo)).
9. **202** `{"accepted": n, "rejected": [{"index": i, "reason": "..."}]}`.

Clock skew: every row stores `client_ts` (event `ts`), `sent_at`, `received_at` and
`server_ts = ts + (received_at - sent_at)`.

```sh
cat > /tmp/batch.json <<'EOF'
{"protocol_version":1,"project_key":"pk_demo_local","batch_id":"0b8a4a6e-0000-4000-8000-000000000001",
 "sent_at":1764590460000,"sdk":{"name":"pixelfree-react-native","version":"0.1.0"},
 "app":{"version":"1.2.0"},"device":{"platform":"android","os_version":"15","ui_toolkit":"react_native"},
 "anon_id":"a3f1c2d4-0000-4000-8000-000000000001",
 "events":[{"id":"0e0a0000-0000-4000-8000-000000000001","type":"session_start",
   "session_id":"5e1f0c2a-7d3b-4c8e-9a6f-1b2c3d4e5f60","seq":1,"ts":1764590400000,"purpose":"analytics"}]}
EOF
gzip -c /tmp/batch.json | curl -s localhost:8080/v1/events/batch \
  -H 'Content-Type: application/json' -H 'Content-Encoding: gzip' \
  -H 'X-Project-Key: pk_demo_local' --data-binary @-
# {"accepted":1,"rejected":[]}
```

## Accounts & authorization

Every `/v1/admin/*` endpoint and `/v1/auth/{me,logout}` take `Authorization: Bearer <token>`,
where the token is either

- **`ADMIN_TOKEN`** — superuser (all projects, all operations). For scripts, tests and
  bootstrapping; audit actor `admin-token`.
- **a session token** from `POST /v1/auth/login` — a dashboard user. Tokens are 32
  random bytes (base64url, 43 chars); only their SHA-256 is stored in Postgres
  (`auth_sessions`). Sessions expire after **7 days**; expired rows are purged hourly.

Users live in Postgres (`users`: email stored lower-cased, argon2id password hash with
the `argon2` crate's default parameters, minimum password length 10). Users with
`is_admin = true` act as superusers. Everybody else only sees projects they have a
**membership** in:

| Capability | viewer | owner | superuser (`ADMIN_TOKEN` / `is_admin`) |
|---|:-:|:-:|:-:|
| `GET /projects` (only accessible projects, with `role`) | ✓ | ✓ | ✓ (all, role `owner`) |
| overview, sessions, session events, screens, funnel, heatmap, issues, performance, geo | ✓ | ✓ | ✓ |
| `GET …/settings`, `GET …/audit` | ✓ | ✓ | ✓ |
| `GET/POST …/members`, `DELETE …/members/{user_id}` | — (403) | ✓ | ✓ |
| `PUT …/settings`, `POST …/deletion` | — (403) | ✓ | ✓ |
| `POST /projects`, `POST /users` | — (403) | — (403) | ✓ |

Status codes: **401** missing / invalid / expired token, **403** insufficient role,
**404** for projects the caller is not a member of (indistinguishable from a
non-existent project). A user who creates a project (`is_admin` users only) becomes its
owner. Every project keeps at least one owner (**409** otherwise).

Every membership change, settings change, data deletion, retention run and user creation
is written to `audit_log` (Postgres) with the actor's email, `admin-token`, `retention`
or `cli`.

### Bootstrap the first user (CLI)

The binary has a one-shot subcommand that writes directly to Postgres (`DATABASE_URL`,
same default as the server), prints the new user id and exits (exit 1 on a duplicate
email, 2 on usage errors):

```sh
# local
DATABASE_URL=postgres://pixelfree:pixelfree@localhost:5432/pixelfree \
  cargo run --release -- create-user --email you@example.com --password 'at-least-10-chars' --admin
# inside the compose stack (the distroless image has no shell, exec the binary directly)
docker compose -f infra/docker-compose.yml exec server \
  /pixelfree-server create-user --email you@example.com --password 'at-least-10-chars' --admin
```

Alternatively `POST /v1/admin/users` with `ADMIN_TOKEN`. Existing databases need
[`infra/postgres/migrations/002_users.sql`](../../infra/postgres/migrations/002_users.sql)
(idempotent; fresh databases get it from `init.sql`):

```sh
docker compose -f infra/docker-compose.yml exec -T postgres \
  psql -U pixelfree -d pixelfree < infra/postgres/migrations/002_users.sql
```

The local dev database has the login **`demo@pixelfree.dev` / `pixelfree-demo-1`**
(owner of the demo project) — created by hand, not by `init.sql`.

### `/v1/auth`

CORS: any origin, `Authorization` + `Content-Type` headers (same as `/v1/admin`).

| Method & path | Description |
|---|---|
| `POST /v1/auth/login` `{"email","password"}` | **200** `{"token","expires_at","user":{"id","email","is_admin"}}`; **401** `{"error":"invalid credentials"}` for unknown email *and* wrong password (unknown emails still run a dummy argon2 verify so timing is similar); **429** + `Retry-After` after 10 failed attempts for that email within 15 min (in-memory, per process; a success resets the counter) |
| `POST /v1/auth/logout` | **204**, deletes the caller's session (no-op for `ADMIN_TOKEN`) |
| `GET /v1/auth/me` | `{"user":{"id","email","is_admin"},"projects":[{"id","name","public_key","created_at","role"}]}`; for `ADMIN_TOKEN`: `user = {"id":null,"email":"admin-token","is_admin":true}` and all projects as `owner` |

```sh
TOKEN=$(curl -s localhost:8080/v1/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"demo@pixelfree.dev","password":"pixelfree-demo-1"}' | jq -r .token)
curl -s -H "Authorization: Bearer $TOKEN" localhost:8080/v1/auth/me
curl -s -X POST -H "Authorization: Bearer $TOKEN" localhost:8080/v1/auth/logout   # 204
```

### Users & members

| Method & path | Who | Description |
|---|---|---|
| `POST /v1/admin/users` `{"email","password","is_admin"?}` | superuser | **201** `{"id","email","is_admin"}`; **409** duplicate email; **400** invalid email / password < 10 chars |
| `GET /v1/admin/projects/{id}/members` | owner | `[{"user_id","email","role"}]` |
| `POST /v1/admin/projects/{id}/members` `{"email","role"}` | owner | add a user or change their role (`owner`/`viewer`) → **201** `{"user_id","email","role"}`; **404** no such user; **409** would demote the last owner |
| `DELETE /v1/admin/projects/{id}/members/{user_id}` | owner | **204**; **404** not a member; **409** last owner |

```sh
T='Authorization: Bearer dev-admin-token'; P=00000000-0000-4000-8000-000000000001
curl -s -H "$T" -H 'Content-Type: application/json' localhost:8080/v1/admin/users \
  -d '{"email":"ann@example.com","password":"correct-horse-1"}'
curl -s -H "$T" -H 'Content-Type: application/json' localhost:8080/v1/admin/projects/$P/members \
  -d '{"email":"ann@example.com","role":"viewer"}'
curl -s -H "$T" localhost:8080/v1/admin/projects/$P/members
curl -s -X DELETE -H "$T" localhost:8080/v1/admin/projects/$P/members/<user_id>
```

### Privacy operations: deletion, retention, audit

| Method & path | Who | Description |
|---|---|---|
| `POST /v1/admin/projects/{id}/deletion` `{"anon_id":"<uuid>"}` | owner | "Delete my data" (GDPR / DPDP): **202** `{"status":"accepted","anon_id","events_matched"}`; **400** if `anon_id` is not a UUID |
| `GET /v1/admin/projects/{id}/settings` | viewer | `{"retention_days": n \| null, "max_retention_days": 90, "geo_level": "off"\|"country"\|"region"\|"city"}` |
| `PUT /v1/admin/projects/{id}/settings` `{"retention_days"?: n \| null, "geo_level"?: "…"}` | owner | Any subset of the two keys (at least one; other keys are ignored). `retention_days`: integer 1..=90, or `null` = table default (90 days); `geo_level`: `off\|country\|region\|city`. Each given key is validated (**400** otherwise). Audited as `settings.update` with `{key: {"from", "to"}}` for every given key. Returns the new settings. A `geo_level` change applies to newly received batches only (the key cache entry is dropped immediately) |
| `GET /v1/admin/projects/{id}/audit?limit=100` | viewer | `[{"at","actor","action","details"}]` newest first, `limit` 1..=500 |

```sh
curl -s -H "$T" -H 'Content-Type: application/json' localhost:8080/v1/admin/projects/$P/deletion \
  -d '{"anon_id":"a3f1c2d4-0000-4000-8000-000000000001"}'
# {"status":"accepted","anon_id":"a3f1c2d4-…","events_matched":42}
curl -s -X PUT -H "$T" -H 'Content-Type: application/json' localhost:8080/v1/admin/projects/$P/settings \
  -d '{"retention_days":30}'
curl -s -H "$T" "localhost:8080/v1/admin/projects/$P/audit?limit=20"
```

Semantics:

- **Deletion** counts the install's events (`FINAL`), then issues
  `ALTER TABLE events DELETE WHERE project_id = {p:UUID} AND anon_id = {a:UUID}` and
  returns without waiting. ClickHouse **mutations are asynchronous**: the rows disappear
  once the mutation has rewritten the affected parts (seconds to minutes; watch
  `system.mutations`). The request is audited (`data.delete`, with `anon_id` and
  `events_matched`). Events for that `anon_id` that arrive *after* the request (e.g. a
  delayed SDK retry) are not covered — re-issue the request if needed. The app must
  send the user's `anon_id` (the SDK's install id) to you; the server has no other way
  to identify a person.
- **Retention**: a background task runs ~1 minute after start and then hourly. For each
  project with `retention_days`, it counts events with
  `server_ts < now() - INTERVAL n DAY` and, only if any match, issues the corresponding
  `ALTER TABLE events DELETE` mutation (also asynchronous) and writes an audit entry
  (actor `retention`, action `retention.delete`). Independently, the table TTL drops
  everything 90 days after the device timestamp (`client_ts`).
- **Out of scope**: backups / snapshots of ClickHouse or Postgres are not touched by
  either mechanism — if you keep backups, their retention must be handled separately.
  Postgres holds no event data (only accounts, projects, audit log).

## Admin API — `/v1/admin`

All endpoints require a bearer token (see [Accounts & authorization](#accounts--authorization))
and allow any origin (CORS).
Project-scoped endpoints return 400 for a malformed id and 404 for an unknown project;
every ClickHouse query is filtered by that project id and uses `FINAL`, so results are
exact even while retried duplicates have not been merged yet. All user values are bound
as ClickHouse query parameters (`{name:Type}` + `param_name=`), never concatenated.
Timestamps in responses are epoch milliseconds; days are UTC.

```sh
T='Authorization: Bearer dev-admin-token'; P=00000000-0000-4000-8000-000000000001
```

| Method & path | Description |
|---|---|
| `GET /projects` | `{"projects":[{id,name,public_key,created_at,role}]}` — only projects the caller can access |
| `POST /projects` `{"name":"My app"}` | superuser only; **201** with the new project (incl. `role`) and a generated `pk_<32 hex>` key |
| `GET /projects/{id}/overview?days=7&country=IN` | `{project_id, days, series:[{day,sessions,users,events}], totals:{sessions,users,events}}` — `series` is dense (zero-filled), `days` 1..90 |
| `GET /projects/{id}/sessions?limit=50&before=<ms>&country=IN` | `{sessions:[{session_id,anon_id,start_ts,end_ts,duration_ms,event_count,screen_count,platform,ui_toolkit,app_version,country,region}], next_before}` newest first; pass `next_before` as `before` for the next page. `country`/`region` come from the session's first event that has one (`null` otherwise) |
| `GET /projects/{id}/sessions/{session_id}/events` | `{session_id, events:[…]}` ordered by `seq`; 404 if empty |
| `GET /projects/{id}/screens?days=7` | `{days, screens:[{screen_id,views,unique_sessions,avg_time_on_screen_ms}]}` |
| `POST /projects/{id}/funnel` | see below |
| `GET /projects/{id}/heatmap?screen_id=home&days=7` | tap heatmap of one screen, see below |
| `GET /projects/{id}/issues?days=7` | suspected rage taps / dead taps, see below |
| `GET /projects/{id}/performance?days=7` | `{days, requests, startup, frames, errors}` |
| `GET /projects/{id}/geo?days=7&level=country&country=IN` | users / sessions per coarse location, k-anonymous, see [Coarse location](#coarse-location-geo) |
| members, settings, deletion, audit | see [Accounts & authorization](#accounts--authorization) |

```sh
curl -s -H "$T" localhost:8080/v1/admin/projects
curl -s -H "$T" -H 'Content-Type: application/json' -d '{"name":"Shop app"}' localhost:8080/v1/admin/projects
curl -s -H "$T" "localhost:8080/v1/admin/projects/$P/overview?days=7"
curl -s -H "$T" "localhost:8080/v1/admin/projects/$P/sessions?limit=20"
curl -s -H "$T" "localhost:8080/v1/admin/projects/$P/sessions/5e1f0c2a-7d3b-4c8e-9a6f-1b2c3d4e5f60/events"
curl -s -H "$T" "localhost:8080/v1/admin/projects/$P/screens?days=30"
curl -s -H "$T" -H 'Content-Type: application/json' localhost:8080/v1/admin/projects/$P/funnel -d '{
  "steps":[{"type":"screen_view","screen_id":"home"},{"type":"custom","name":"add_to_cart"}],
  "window_ms":1800000,"days":7}'
# {"window_ms":1800000,"days":7,"steps":[{"index":0,"step":{...},"sessions":12},{"index":1,"step":{...},"sessions":5}]}
```

**Country filter**: `overview`, `sessions` (query `country=XX`) and `funnel` (body
`"country": "XX"`) accept an optional ISO 3166-1 alpha-2 code (`^[A-Z]{2}$`, else **400**).
`overview` and `funnel` keep only events with `geo_country = XX`; `sessions` keeps sessions
whose first known country is `XX`. Events without a location never match a filter.

### Heatmap — `GET /projects/{id}/heatmap?screen_id=<ident>&days=7`

`screen_id` is required and must match the protocol identifier pattern
`^[A-Za-z0-9_.:/-]{1,128}$` (else **400**); `days` 1..90, default 7.

```sh
curl -s -H "$T" "localhost:8080/v1/admin/projects/$P/heatmap?screen_id=home&days=7"
```
```json
{ "screen_id": "home", "days": 7, "grid": {"cols": 12, "rows": 24},
  "total_taps": 93, "sessions": 41, "min_sessions": 5, "suppressed": false,
  "cells": [{"c": 5, "r": 7, "n": 12}],
  "targets": [{"target_id": "product_card_1", "taps": 30, "sessions": 22}],
  "keyframe": {"viewport": {"w": 411.4, "h": 817.5}, "nodes": [ ... ]} }
```

- **Cells**: `tap` events on the screen that carry both normalized `x` and `y` (only sent
  with replay consent), binned on a fixed 12 × 24 grid:
  `c = min(11, floor(x·12))`, `r = min(23, floor(y·24))` (also clamped at 0). Only
  non-empty cells are listed, ordered by `r`, `c`.
- `total_taps` / `sessions`: coordinate taps on the screen and the distinct sessions they
  come from.
- **Privacy threshold**: if `sessions < min_sessions` (`HEATMAP_MIN_SESSIONS`, default 5)
  the response has `"suppressed": true` and empty `cells` **and** `targets` (the counts are
  still returned). The server does not even run the cell/target queries in that case.
- **Targets**: all taps on the screen, with or without coordinates, grouped by `target_id`
  (including auto-captured ids such as `auto:c3r12`), top 50 by `taps`.
- **Keyframe**: the latest `layout_keyframe` (by `server_ts`) of that screen in the window,
  parsed from the stored `layout` JSON, or `null`. Use it to draw the wireframe under the
  heatmap (node boxes are normalized like the tap coordinates).

### UX issues — `GET /projects/{id}/issues?days=7`

Both lists are **suspected** issues from simple heuristics on the device clock
(`client_ts`, ties broken by `seq`); they point at candidates to look at, not proof.

```sh
curl -s -H "$T" "localhost:8080/v1/admin/projects/$P/issues?days=7"
```
```json
{ "days": 7,
  "rage_taps": [{"screen_id": "home", "target_id": "buy", "occurrences": 2, "sessions": 2,
                 "example_sessions": ["<session uuid>", "<session uuid>"]}],
  "dead_taps": [{"screen_id": "home", "target_id": "buy", "taps": 10, "dead": 10,
                 "dead_ratio": 1.0, "sessions": 3, "example_sessions": ["<session uuid>"]}] }
```

- **Rage tap (suspected)**: within one session, taps on the same `(screen_id, target_id)`
  where some 3 *consecutive* taps (ordered by `client_ts`, `seq`) span ≤ 1000 ms
  (the first and third tap are at most 1 s apart). Reported per `(screen_id, target_id)`:
  `occurrences` = number of sessions with at least one such burst (equal to `sessions`),
  `example_sessions` = up to 3 of them, newest first (by the session's last tap on that
  target). Sorted by `sessions` desc, top 50.
- **Dead tap (suspected)**: a tap with no *response* event in the same session within
  2000 ms after it (a response exactly 2000 ms later still counts). Response events are all
  types except `tap`, `app_background` and `app_foreground` (i.e. `screen_view`, `custom`,
  `scroll_summary`, `layout_keyframe`, `error_summary`, `session_start`). Reported per
  `(screen_id, target_id)` with ≥ 3 taps in the window and ≥ 1 dead tap: `taps`, `dead`,
  `dead_ratio = dead / taps` (3 decimals), `sessions` with ≥ 1 dead tap, `example_sessions`
  (≤ 3, newest first by the latest dead tap). Sorted by `dead` desc, top 50.
- `screen_id` is `null` for taps recorded without a current screen.
- Both use only events whose `server_ts` falls in the selected UTC days, so sessions that
  straddle the window start are evaluated on their in-window part.

The SQL lives in [`src/sql/`](src/sql) and is embedded with `include_str!`.
[`tests/issues_sql_check.sh`](tests/issues_sql_check.sh) runs those exact files against a
live ClickHouse (not part of `cargo test`): it inserts synthetic sessions (a rage burst,
taps spread over 5 s, dead taps, a tap answered by a `screen_view` after 500 ms, a
response exactly at 2000 ms, an SDK-retry duplicate) under a random temporary
`project_id`, diffs the results against the expected rows and deletes that project's rows
again.

```sh
docker compose -f infra/docker-compose.yml up -d clickhouse
bash services/ingestion/tests/issues_sql_check.sh   # ... ALL SQL CHECKS PASSED
```

Metric definitions:

- **Session duration** = last − first event `ts` within the session (device clock, so
  different per-batch skew corrections do not distort it). `start_ts` is the
  skew-corrected `server_ts` of the first event; `end_ts = start_ts + duration_ms`.
- **Time on screen** = for each `screen_view`, the device-clock time until the next
  `screen_view` or `app_background` (by `seq`) in the same session; averaged, `null`
  if never followed by one.
- **Funnel**: ClickHouse `windowFunnel(window_ms)` per session over the selected days,
  steps matched in order. A step is `{"type": …}` plus optional equality filters
  `screen_id`, `name`, `target_id` (validated against the protocol patterns); 1–10
  steps, `window_ms` ≤ 90 days. `sessions` for step *i* = sessions that reached at least
  step *i*. Events sharing a millisecond keep their `seq` order (timestamp =
  `ts_ms * 1000 + seq % 1000`).

## Coarse location (geo)

Server-side enrichment, no SDK changes (protocol README §8). **IP Geolocation by
[DB-IP](https://db-ip.com)** — the free "IP to City Lite" database, licensed
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); the attribution
"IP Geolocation by DB-IP" must stay visible wherever location data is shown (dashboard docs).

- **Client IP**: TCP peer (`ConnectInfo`, the server is run with
  `into_make_service_with_connect_info`), or with `TRUST_PROXY=true` the first
  `X-Forwarded-For` entry (spaces / `ip:port` / `[v6]:port` accepted; garbage → peer).
  Private, loopback, link-local, CGNAT `100.64/10`, unspecified, documentation, benchmarking,
  multicast, reserved, non-global IPv6 and IPv4-mapped private addresses resolve to nothing.
- **The IP is never stored, logged, sent to ClickHouse/Postgres or put in an error
  message.** It is resolved once per batch (`geo::resolve`) and dropped; only the names
  below are copied onto the rows. `tests/geo.rs` asserts the IP string is absent from the
  inserted rows and from error responses.
- **Consent**: location is set only on events with `purpose` `analytics` or `replay`;
  `diagnostics` events never carry it.
- **Per-project level** — `projects.geo_level` (Postgres, default `region`, set via
  `PUT …/settings`), cached together with the project key:

  | `geo_level` | `geo_country` | `geo_region` | `geo_city` |
  |---|:-:|:-:|:-:|
  | `off` | — | — | — |
  | `country` | ISO 3166-1 alpha-2, upper-case | — | — |
  | `region` (default) | ✓ | English subdivision name | — |
  | `city` | ✓ | ✓ | English city name |

  ClickHouse columns: `geo_country`, `geo_region`, `geo_city` —
  `LowCardinality(String) DEFAULT ''` (`''` = unknown / not collected). Changing the level
  affects new data only; nothing is backfilled or erased.
- **Database file**: memory-mapped (`maxminddb` `mmap` feature) rather than read into the
  heap — the ~125 MB file then lives in the shared, evictable page cache and only pages
  touched by lookups become resident. Loaded once at startup; if `GEOIP_DB_PATH` is unset,
  missing or unreadable the server runs with geo disabled (one log line, no IP ever logged).

### Download & monthly refresh

DB-IP publishes a new Lite file every month. Download (current month, falling back to the
previous month on 404) to `infra/geoip/dbip-city-lite.mmdb` (gitignored):

```sh
sh infra/geoip/download.sh                                          # Linux/macOS/Git Bash
powershell -ExecutionPolicy Bypass -File infra/geoip/download.ps1   # Windows
docker compose -f infra/docker-compose.yml restart server           # pick up the new file
```

Compose mounts `infra/geoip/` read-only at `/geoip` and sets
`GEOIP_DB_PATH=/geoip/dbip-city-lite.mmdb`. Re-run the script monthly (e.g. cron on the 2nd)
and restart the server. Existing databases need the migrations
[`infra/postgres/migrations/003_geo.sql`](../../infra/postgres/migrations/003_geo.sql) and
[`infra/clickhouse/migrations/004_geo.sql`](../../infra/clickhouse/migrations/004_geo.sql)
(both idempotent; fresh installs get them from `init.sql`):

```sh
docker compose -f infra/docker-compose.yml exec -T postgres \
  psql -U pixelfree -d pixelfree < infra/postgres/migrations/003_geo.sql
docker compose -f infra/docker-compose.yml exec -T clickhouse \
  clickhouse-client -u pixelfree --password pixelfree --multiquery < infra/clickhouse/migrations/004_geo.sql
```

### `GET /projects/{id}/geo?days=7&level=country|region|city&country=IN`

Read access (viewer). `days` 1..90 (default 7), `level` default `country` (anything else
→ **400**), optional `country` filter `^[A-Z]{2}$`. `users` = `uniqExact(anon_id)`,
`sessions` = `uniqExact(session_id)` over events with a known country in the window.

```sh
curl -s -H "$T" "localhost:8080/v1/admin/projects/$P/geo?days=7&level=region"
```
```json
{ "days": 7, "level": "region", "country": null, "min_users": 5,
  "total_users": 240, "total_sessions": 610,
  "rows": [
    {"country": "IN", "region": "Telangana", "users": 120, "sessions": 300},
    {"country": "US", "region": "California", "users": 40, "sessions": 90},
    {"country": "IN", "region": "other", "users": 7, "sessions": 9},
    {"country": "other", "region": null, "users": 3, "sessions": 3}
  ] }
```

- Rows carry `region` only for `level=region|city` and `city` only for `level=city`
  (`null` = unknown, e.g. a database entry without a subdivision).
- **k-anonymity** (`GEO_MIN_USERS`, default 5), applied hierarchically on exact counts:
  a group whose *country* has `< k` users goes to the global `{"country":"other"}` row; at
  city level a group whose *(country, region)* has `< k` users goes to
  `{country, "region":"other"}`; any remaining group with `< k` users goes to its parent's
  `"other"` bucket (`{"country":"other"}`, `{country, "region":"other"}` or
  `{country, region, "city":"other"}`). Bucket counts are sums of the folded groups.
- Sorted by `users` desc, at most 200 rows. `total_users` / `total_sessions` cover **all**
  events in the window (incl. unknown location; restricted to `country` when given), so
  `total_users − Σ known` approximates "unknown".

## Storage

See [`infra/clickhouse/init.sql`](../../infra/clickhouse/init.sql). `events` is a
`ReplacingMergeTree` with `ORDER BY (project_id, toDate(client_ts), session_id, seq, event_id)`
and `PARTITION BY toYYYYMM(client_ts)`: only values that are identical on a retry are in the
key (not `server_ts`, which depends on `received_at`). `props` is stored as JSON text to keep
value types. Optional strings are `''` when absent. TTL 90 days.
