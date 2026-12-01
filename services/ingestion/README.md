# app-analytics-server

Rust (Axum + Tokio) service that serves both **event ingestion** (`POST /v1/events/batch`)
and the **admin/query API** (`/v1/admin/...`) used by the dashboard.
The wire contract is [`protocol/README.md`](../../protocol/README.md) and
[`protocol/schema/batch.v1.schema.json`](../../protocol/schema/batch.v1.schema.json)
(embedded into the binary at compile time).

Storage: events → ClickHouse (HTTP interface), projects/keys → Postgres.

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
DATABASE_URL=postgres://app_analytics:app_analytics@localhost:5432/app_analytics \
CLICKHOUSE_URL=http://localhost:8123 CLICKHOUSE_USER=app_analytics CLICKHOUSE_PASSWORD=app_analytics \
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
| `ADMIN_TOKEN` | — (**required**) | Bearer token for `/v1/admin`. The server refuses to start without it. |
| `BIND_ADDR` | `0.0.0.0:8080` | |
| `DATABASE_URL` | `postgres://app_analytics:app_analytics@localhost:5432/app_analytics` | Pool connects lazily; requests return 503 until reachable. |
| `CLICKHOUSE_URL` | `http://localhost:8123` | HTTP interface. Plain HTTP only in this MVP (no TLS compiled in). |
| `CLICKHOUSE_USER` / `CLICKHOUSE_PASSWORD` | `default` / empty | Sent as `X-ClickHouse-User` / `X-ClickHouse-Key`. |
| `CLICKHOUSE_DB` | `app_analytics` | |
| `RATE_LIMIT_PER_SEC` | `200` | Token-bucket refill per project key (requests/s). `0` disables. |
| `RATE_LIMIT_BURST` | `1000` | Bucket capacity per project key. |
| `KEY_CACHE_TTL_SECS` | `30` | In-memory cache of project-key lookups (positive and negative). |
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
8. **202** `{"accepted": n, "rejected": [{"index": i, "reason": "..."}]}`.

Clock skew: every row stores `client_ts` (event `ts`), `sent_at`, `received_at` and
`server_ts = ts + (received_at - sent_at)`.

```sh
cat > /tmp/batch.json <<'EOF'
{"protocol_version":1,"project_key":"pk_demo_local","batch_id":"0b8a4a6e-0000-4000-8000-000000000001",
 "sent_at":1764590460000,"sdk":{"name":"app-analytics-react-native","version":"0.1.0"},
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

## Admin API — `/v1/admin`

All endpoints require `Authorization: Bearer $ADMIN_TOKEN` and allow any origin (CORS).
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
| `GET /projects` | `{"projects":[{id,name,public_key,created_at}]}` |
| `POST /projects` `{"name":"My app"}` | **201** with the new project and a generated `pk_<32 hex>` key |
| `GET /projects/{id}/overview?days=7` | `{project_id, days, series:[{day,sessions,users,events}], totals:{sessions,users,events}}` — `series` is dense (zero-filled), `days` 1..90 |
| `GET /projects/{id}/sessions?limit=50&before=<ms>` | `{sessions:[{session_id,anon_id,start_ts,end_ts,duration_ms,event_count,screen_count,platform,ui_toolkit,app_version}], next_before}` newest first; pass `next_before` as `before` for the next page |
| `GET /projects/{id}/sessions/{session_id}/events` | `{session_id, events:[…]}` ordered by `seq`; 404 if empty |
| `GET /projects/{id}/screens?days=7` | `{days, screens:[{screen_id,views,unique_sessions,avg_time_on_screen_ms}]}` |
| `POST /projects/{id}/funnel` | see below |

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

## Storage

See [`infra/clickhouse/init.sql`](../../infra/clickhouse/init.sql). `events` is a
`ReplacingMergeTree` with `ORDER BY (project_id, toDate(client_ts), session_id, seq, event_id)`
and `PARTITION BY toYYYYMM(client_ts)`: only values that are identical on a retry are in the
key (not `server_ts`, which depends on `received_at`). `props` is stored as JSON text to keep
value types. Optional strings are `''` when absent. TTL 90 days.
