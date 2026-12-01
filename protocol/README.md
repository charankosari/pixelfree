# pixelfree protocol — v1

This document is the **contract** between every client SDK (React Native, Flutter,
Android Kotlin/Java, and future iOS/web SDKs) and the ingestion service.
An SDK is "compliant" when it passes every scenario in `fixtures/conformance/`.

Machine-readable schema: [`schema/batch.v1.schema.json`](schema/batch.v1.schema.json).
Consent rules: [`consent.md`](consent.md).

## 1. Transport

- `POST {endpoint}/v1/events/batch`
- Headers: `Content-Type: application/json`, optional `Content-Encoding: gzip`,
  `X-Project-Key: <public project key>` (must equal `project_key` in the body).
- Limits: ≤ 500 events per batch, ≤ 1 MiB decompressed body.
- Responses:
  | Status | Meaning | Client action |
  |---|---|---|
  | `202` | Batch accepted. Body: `{"accepted": n, "rejected": [{"index": i, "reason": "..."}]}` | Remove the whole batch from the queue (rejected events are never retried). |
  | `400` | Envelope invalid | Drop batch, increment `sdk_dropped` counter. |
  | `401` | Unknown / disabled project key | Drop batch, pause sending for the lifetime of the SDK instance (until app restart). |
  | other `4xx` (except 408) | Client error that will not succeed on retry | Drop batch. |
  | `413` | Too large | Split batch in half and retry. |
  | `429` | Rate limited | Retry after `Retry-After` seconds (default 60). |
  | `408`, `5xx` / network error | Transient | Retry with exponential backoff + jitter (1s, 2s, 4s … max 5 min). |

Retries MUST resend the same `batch_id` and the same event `id`s; the server
deduplicates on event `id`. A batch that shrank while waiting (purge, overflow,
stripped coordinates) keeps its `batch_id`. An explicit `flush()` ignores backoff
but still honours a 429 `Retry-After` window. `Retry-After` may be seconds or an
HTTP date. The client does not pre-check the 1 MiB limit; it relies on 413 + split.

`error_summary.screen_id` is only attached when `analytics` consent is also granted.
A `screen_view` re-emitted at session start never carries `prev_screen_id`.

## 2. Batch envelope

```json
{
  "protocol_version": 1,
  "project_key": "pk_demo_123",
  "batch_id": "0b8a4a6e-…",
  "sent_at": 1764590400000,
  "sdk": { "name": "pixelfree-react-native", "version": "0.1.0" },
  "app": { "version": "1.2.0", "build": "120" },
  "device": {
    "platform": "android",
    "os_version": "15",
    "ui_toolkit": "react_native",
    "form_factor": "phone"
  },
  "anon_id": "a3f1…",
  "events": [ … ]
}
```

| Field | Notes |
|---|---|
| `platform` | `android` \| `ios` \| `web` \| `other` |
| `ui_toolkit` | `react_native` \| `flutter` \| `android_views` \| `jetpack_compose` \| `uikit` \| `swiftui` \| `web` \| `other` — new SDKs add values here, no version bump needed |
| `anon_id` | Random UUID created on first consent, stored on device, scoped to this app + project. Rotated by `reset()`. **Never** an advertising ID, device ID or fingerprint. |
| `sent_at` | Client wall clock (epoch ms) at send time. Server uses it with `received_at` to correct clock skew. |
| `os_version` | Major version only (e.g. `"15"`, `"18"`). No device model — reduces fingerprinting. |

## 3. Event common fields

| Field | Type | Notes |
|---|---|---|
| `id` | string (UUID) | Unique; dedup key. |
| `type` | string | See §4. |
| `session_id` | string (UUID) | See §5. |
| `seq` | integer ≥ 1 | Monotonic per session, starts at 1. |
| `ts` | integer | Client wall clock, epoch ms, at capture. |
| `purpose` | `analytics` \| `diagnostics` \| `replay` | Which consent this event depends on. |
| `screen_id` | string? | Current screen (stable route name, never a URL with params). |

Identifier format (`screen_id`, `target_id`, `layout_id`): `^[A-Za-z0-9_.:/-]{1,128}$`.
Custom event names: `^[a-z][a-z0-9_]{0,63}$`.

## 4. Event types (v1)

| `type` | purpose | Extra fields |
|---|---|---|
| `session_start` | analytics | — |
| `app_foreground` | analytics | — |
| `app_background` | analytics | `foreground_ms` (time since last foreground) |
| `screen_view` | analytics | `screen_id` (required), `prev_screen_id?`, `layout_id?`, `sensitive?` (true when the screen is on the sensitive list) |
| `tap` | analytics | `target_id` (required), `x?`, `y?` — normalized 0..1 viewport coords, **only present when replay consent is granted** |
| `scroll_summary` | analytics | `target_id`, `max_offset_y` (logical px), `duration_ms` |
| `custom` | analytics | `name` (required), `props?` |
| `error_summary` | diagnostics | `error_type` (class/kind name, ≤128 chars), `handled` (bool). **No messages or stack traces in v1.** |

`props`: object, ≤ 20 keys, keys match `^[a-z][a-z0-9_]{0,39}$`,
values are `string` (≤ 128 chars), `number`, `boolean` or `null`. No nested objects.

Unknown `type` values MUST be rejected per event by the server (other events
in the batch are still accepted), so new event types require a protocol minor bump.

## 5. Sessions

- A session starts immediately when `analytics` consent is granted (or at init when a
  stored grant exists), and when the app is foregrounded after ≥ `session_timeout_ms`
  (default 30 min, measured from `app_background`) in background.
- New session ⇒ new `session_id`, `seq` restarts at 1. Emission order:
  `session_start`, then (on foreground) `app_foreground`, then a `screen_view` for the
  current screen if one is known.
- The SDK always remembers the *current screen id in memory* (not persisted, not sent)
  so the session can start with the right screen once consent arrives.
- `seq` increments only for events that are actually enqueued (dropped events do not
  consume a number). Diagnostics-only sessions still have a `session_id` but no
  `session_start` event.
- `app_background.foreground_ms` = time since the later of: SDK init, last
  `app_foreground`, session start.
- `reset()` (e.g. logout) ⇒ new `anon_id` and new session (same rules as above).
  Each queued event remembers the `anon_id` it was captured under, and **a batch never
  mixes `anon_id`s**, so pre-reset events are never attributed to the new identity.

## 5b. Local validation

An event that fails the schema (bad name, bad id, > 20 props, nested prop value,
string > 128 chars, …) is **dropped entirely** — never truncated or partially sent.

## 6. Sensitive screens

Configured locally (`sensitiveScreens: ["checkout_payment", "login"]`).
While the current screen is sensitive:

- `screen_view` is still emitted, with `"sensitive": true` (funnels keep working).
- `tap` and `scroll_summary` are **dropped** — auto-captured or manual.
- `custom` events are kept (they are explicit developer intent, e.g. `purchase_completed`).
- `error_summary` is kept.

## 7. Client runtime requirements

1. Nothing is captured, stored or sent before consent for the event's purpose (see `consent.md`).
2. Validation happens locally; invalid events are dropped (never sent) and counted.
3. Queue is bounded (default 1000 events). On overflow, drop the **oldest** events.
4. Flush when the queue has ≥ `flush_at` events (default 20), every `flush_interval_ms`
   (default 15 000), and on `app_background`.
5. Never block the UI thread on I/O.
6. **The unsent queue survives process death.** The SDK persists queued events (each with
   the `anon_id` it was captured under, and the `batch_id` of a batch awaiting retry) to
   app-private storage under one key. Writes are:
   - **immediate** on `app_background`, on any consent change, on `reset()`, and after a
     batch is acknowledged or dropped (so a kill right after a send never resends it);
   - **debounced** (≤ 1 s) after other enqueues.
   On `init()` the stored queue is loaded *before* any new event is captured, then filtered
   with the stored consent (purposes no longer granted are discarded), capped to
   `max_queue_size` (oldest dropped), and delivered with its original event ids, so the
   server deduplicates anything that was in flight when the process died.
   Persisted events are never re-validated against changed config and never re-sequenced.
7. Persistence is best-effort: if storage fails the SDK keeps working in memory.
