# pixelfree protocol — v1 (+ v1.1 additions, §4e)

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
**Lifecycle sends also ignore backoff** (but honour `Retry-After`): going to the background
always sends now, and coming to the foreground sends now if a previous upload failed. A
lifecycle send that arrives while a send is in progress is queued behind it, never dropped.
Otherwise events queued during an offline spell would wait out the backoff (up to 5 min) after
the network returns. Uploads should not reuse pooled connections: a socket can die silently
on a network change.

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
| `tap` | analytics | `target_id` (required), `x?`, `y?` — normalized 0..1 viewport coords; v1.1: `node?`, `nx?`, `ny?`, `tree_hash?` (§4e). Coordinates and node fields **only present when replay consent is granted** |
| `scroll_summary` | analytics | `target_id`, `max_offset_y` (logical px), `duration_ms` |
| `custom` | analytics | `name` (required), `props?` |
| `error_summary` | diagnostics | `error_type` (class/kind name, ≤128 chars), `handled` (bool). **No messages or stack traces in v1.** |
| `layout_keyframe` | **replay** | `screen_id` (required), `viewport` `{w, h}` (logical px, required), `nodes` (required, 1–200) — see §4b |
| `screen_tree` | **replay** | v1.1 — `screen_id`, `tree_hash`, `viewport`, `nodes` (1–3000): the whole screen, styled, full scroll length — see §4e |
| `scroll_sample` | **replay** | v1.1 — `screen_id`, `node`, `samples` `[[dt_ms, y, x], …]` (1–50) — see §4e |
| `request_summary` | diagnostics | `method`, `host`, `route`, `status_class`, `duration_ms` — see §4d |
| `startup_summary` | diagnostics | `duration_ms`, `start_kind` (`cold` \| `warm`) — see §4d |
| `frame_summary` | diagnostics | `screen_id`, `frames`, `slow_frames`, `frozen_frames`, `duration_ms` — see §4d |

`props`: object, ≤ 20 keys, keys match `^[a-z][a-z0-9_]{0,39}$`,
values are `string` (≤ 128 chars), `number`, `boolean` or `null`. No nested objects.

### 4b. Layout keyframes (semantic replay)

A snapshot of where the **developer-registered** components of the current screen are,
so the dashboard can draw a faithful wireframe. Never text, labels, images or pixels.

```json
{ "type": "layout_keyframe", "purpose": "replay", "screen_id": "product",
  "viewport": { "w": 411.4, "h": 914.3 },
  "nodes": [ { "id": "add_to_cart", "kind": "button", "x": 0.0389, "y": 0.6563, "w": 0.9222, "h": 0.0394 } ] }
```

| Node field | Rule |
|---|---|
| `id` | identifier (`^[A-Za-z0-9_.:/-]{1,128}$`) — the same id used for taps, so taps light up the right box |
| `kind` | `button` \| `text` \| `image` \| `input` \| `list` \| `card` \| `container` \| `other` |
| `x`, `y` | top-left in window coordinates, **normalized by the viewport** (x / w, y / h), range −10..10 (off-screen allowed) |
| `w`, `h` | size normalized the same way, range 0..10 |

Client rules (all SDKs, verified by conformance):
1. Captured only with `analytics` **and** `replay` consent; never on sensitive screens.
2. Attached to the current screen; dropped if no screen is known.
3. Node coordinates are **rounded to 4 decimal places** and `viewport.w`/`h` to **1 decimal
   place** by the SDK before validation and dedupe (rounding: `round(v * 10^n) / 10^n`).
4. A keyframe whose `viewport` and `nodes` are identical to the previous keyframe
   emitted for the **same screen in the same session** is skipped (dedupe).
5. An invalid keyframe (bad id/kind, > 200 nodes, out-of-range numbers, empty nodes) is
   dropped entirely.
6. Revoking `replay` purges queued `layout_keyframe` events (purpose `replay`).

Platform bindings decide *when* to capture (screen shown, layout changed, scroll ended);
the core only enforces the rules above.

Unknown `type` values MUST be rejected per event by the server (other events
in the batch are still accepted), so new event types require a protocol minor bump.

### 4e. Screen trees (v1.1) — zero-config, styled, full-length screens

v1.1 SDKs capture the **whole** screen automatically from the UI toolkit's own tree (Android
views / Compose semantics, Flutter render objects, React Native host components) — no
wrapping, no registration. The dashboard redraws it as a styled replica: real positions,
colours, corner radii, borders, font sizes, and the **full scroll length** of every scroll
container. It never contains characters, image pixels, accessibility labels or class names.

```json
{ "type": "screen_tree", "purpose": "replay", "screen_id": "product/:id",
  "tree_hash": "9f3a0c1d77e2b410", "viewport": { "w": 411.4, "h": 914.3 },
  "nodes": [
    { "id": "a:5c1e09aa", "p": -1, "k": "view",   "x": 0, "y": 0, "w": 411.4, "h": 914.3, "bg": "#ffffffff" },
    { "id": "a:0b7d2f10", "p": 0,  "k": "scroll", "x": 0, "y": 56, "w": 411.4, "h": 858.3, "cw": 411.4, "ch": 2140, "sy": 0 },
    { "id": "a:77aa0c01", "p": 1,  "k": "image",  "x": 16, "y": 16, "w": 379.4, "h": 240, "r": 12 },
    { "id": "a:1f2e3d4c", "p": 1,  "k": "text",   "x": 16, "y": 272, "w": 379.4, "h": 58, "fg": "#111111ff", "fs": 22, "fw": 700, "ln": 2, "lw": 0.46 },
    { "id": "add_to_cart", "p": 1, "k": "button", "x": 16, "y": 2060, "w": 379.4, "h": 48, "bg": "#ffc700ff", "r": 24 }
  ] }
```

**Nodes** form a flat list in pre-order (a parent always precedes its children):

| Field | Rule |
|---|---|
| `id` | the developer id if the node is registered (§4b / `TrackedPressable` …), else `a:` + 8 hex — FNV-1a 32 of the node's **structural path** `kind#n/kind#n/…` from the root, where `n` is its index among same-kind siblings. Stable for the same layout, so taps from many users aggregate on the same node. Never derived from text or labels. |
| `p` | index of the parent node, `-1` for the root (exactly one root, index 0) |
| `k` | `view` \| `text` \| `image` \| `icon` \| `input` \| `button` \| `switch` \| `scroll` \| `list` \| `other` |
| `x`, `y`, `w`, `h` | logical px, **relative to the parent's content origin** (children of a scroll container are in its *content* space, so the full page is reconstructable). Rounded to 0.1. |
| `bg`, `fg`, `bc` | `#rrggbbaa` background, text colour, border colour (optional) |
| `r`, `bw` | corner radius, border width, px (optional) |
| `fs`, `fw`, `ta` | font size px, weight 100–900, align `l`\|`c`\|`r` (text only) |
| `ln`, `lw` | number of rendered lines, width of the last line as a fraction of `w` (text only — lets the dashboard draw text-shaped bars) |
| `o` | opacity if < 1 |
| `cw`, `ch`, `sx`, `sy` | scroll/list only: full content size and the scroll offset at capture |
| `m` | `true` = masked (developer-marked private view, or any `input`): drawn as a hatched block; no children, no `fg`/`ln`/`lw` |

Client rules (all SDKs, verified by conformance):
1. Only with `analytics` **and** `replay` consent; never on sensitive screens (§6).
2. Captured after the screen settles (≥ 300 ms without layout change), after a scroll ends
   if new content was laid out, and at most once per second per screen.
3. `tree_hash` = FNV-1a 64 (16 hex) of the canonical JSON `{"viewport":{"w","h"},"nodes":[…]}`
   **with `sx`/`sy` removed**: no spaces, node keys in the order `id p k x y w h bg fg bc r bw fs
   fw ta ln lw o cw ch m` (absent keys omitted), whole numbers without a decimal point. A tree whose hash equals the last one sent for the same screen in the
   same session is skipped.
4. Invisible nodes (alpha 0, zero size, fully clipped, `GONE`/`Offstage`) are skipped; nodes
   that add nothing visual (no style, one child, same frame) may be collapsed into their child.
5. Over 3000 nodes: keep pre-order up to 3000, then drop the deepest leaves first.
6. Inputs are always `m: true`. Text metrics come from layout (line count / last line width),
   never from the string.

**Taps on trees.** With replay consent, a v1.1 tap also carries `node` (id of the deepest
node in the current tree containing the point), `nx`/`ny` (position inside that node, 0..1)
and `tree_hash`. The dashboard places every tap exactly on its node in the full-length
screen, whatever the scroll position or device size.

Scenarios for this section are in `fixtures/conformance/scenarios.v1_1.json`.

**`scroll_sample`** records the offset of one scroll container (`node`) for replay:
`samples` = `[dt_ms_since_event_ts, y, x]` triples (the event's `ts` is when the movement began), at most 10 per second while scrolling,
flushed when scrolling stops or 50 samples accumulate.

The server stores each distinct `(screen_id, tree_hash)` once; events refer to it by hash.

### 4c. Auto-captured taps

Bindings may observe completed taps at the app root (without claiming gestures) so apps
need not wrap every button. An auto-captured tap is an ordinary `tap` event whose
`target_id` is resolved, in order:

1. the id of the **smallest registered layout node** (§4b) on the current screen whose
   last captured box contains the tap point;
2. otherwise `auto:c<col>r<row>` — the cell of a coarse **8 × 16 grid** over the viewport
   (`col = min(7, floor(x·8))`, `row = min(15, floor(y·16))`), e.g. `auto:c3r12`.

Never derive ids from text, accessibility labels or view-hierarchy names. A tap already
recorded explicitly (e.g. by `TrackedPressable` / `AnalyticsTap`) within 300 ms at the
same point must not be recorded again. A movement > 10 logical px or a press longer than
600 ms is not a tap. All other tap rules (consent, sensitive screens, coordinates only
with replay) apply unchanged.

### 4d. Network & performance (diagnostics)

**`request_summary`** — one per completed HTTP request, **opt-in per host**:

| Field | Rule |
|---|---|
| `method` | `GET` \| `POST` \| `PUT` \| `PATCH` \| `DELETE` \| `HEAD` \| `OPTIONS` \| `OTHER` |
| `host` | hostname only (lower-case, no port/credentials), must match the app's `networkHosts` allowlist (exact, or `*.example.com` for subdomains). Requests to any other host are **not recorded at all**. |
| `route` | path **template** produced by the core (below); never the raw URL |
| `status_class` | `floor(status / 100)` (1–5), or `0` for a network error / no response |
| `duration_ms` | integer ≥ 0 |

Route templating (identical in every SDK; verified by conformance):
1. Drop scheme, host, query (`?…`) and fragment (`#…`); keep the path. Empty path → `/`.
2. Split on `/`, ignore empty segments. Each segment is replaced by `:id` if it is all
   digits, a UUID, ≥ 8 hex characters, longer than 32 characters, or contains any
   character outside `[A-Za-z0-9_.-]` (e.g. `@`, `=`, `%`, `+`, `:`); otherwise kept.
3. If there are more than 8 segments, keep the first 8 and append a final `:rest`.
4. Result: `/` + segments joined by `/` (e.g. `/v2/users/:id/orders`). While the result is
   longer than 128 characters, drop the last kept segment before `:rest` (adding `:rest`
   if not present).

**`startup_summary`** — once per process: time from the earliest point the binding can
observe (JS bundle start, Dart `main`) to the first screen being shown. `start_kind`:
`cold` for a new process, `warm` when the app returns from background after the session
timeout.

**`frame_summary`** — per screen visit (emitted when leaving the screen or backgrounding):
`frames` rendered, `slow_frames` (> 16.7 ms), `frozen_frames` (> 700 ms), `duration_ms`
of the visit. Bindings without frame timing (e.g. React Native without a native module)
do not emit it.

All three require `diagnostics` consent and carry the current `screen_id` only when
`analytics` consent is also granted (as for `error_summary`). Because `frame_summary`
*requires* a screen, it is effectively emitted only with both consents. Durations are
rounded to whole milliseconds by the core; HTTP methods are upper-cased before mapping
unknown ones to `OTHER`. Request/response bodies,
headers, query strings and full URLs are never collected.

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
4. Flush every `flush_interval_ms` (default 60 000: one upload per minute of use), early when
   the queue has ≥ `flush_at` events (default 200), on `app_background`, and on `init()` when
   events of an earlier run were restored. Events captured while an upload is running wait for
   the next flush. With `send_on_background: false` (default true)
   `app_background` only persists the queue; it is sent on the next `init()` or foreground.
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

## 8. Server-side enrichment: coarse location

The server (not the SDK) derives a **coarse location** for each batch. There are **no
client changes**: SDKs send nothing new, and no location API or permission is used on
the device.

- **Source**: the client IP of the `POST /v1/events/batch` request — the TCP peer, or,
  only when the server runs with `TRUST_PROXY=true` (behind a reverse proxy that sets the
  header), the **first** address in `X-Forwarded-For`. Private, loopback, link-local,
  CGNAT (`100.64.0.0/10`), unspecified, documentation, multicast and IPv4-mapped private
  addresses resolve to nothing.
- **The IP is discarded**: it is resolved once per batch against an offline GeoIP database
  (DB-IP "IP to City Lite") and dropped. It is never stored, logged, written to
  ClickHouse or Postgres, or included in error messages. Only the names below are kept,
  on every event of the batch.
- **Per-project level** (`geo_level`, set by a project owner; default `region`; changes
  apply to newly received batches only):

  | `geo_level` | Stored |
  |---|---|
  | `off` | nothing |
  | `country` | `geo_country` — ISO 3166-1 alpha-2, upper-case (`IN`) |
  | `region` | + `geo_region` — English name of the state/province (`Telangana`) |
  | `city` | + `geo_city` — English city name (`Hyderabad`) |

- **Reporting threshold (k-anonymity)**: location reports group distinct `anon_id`s; any
  group with fewer than `GEO_MIN_USERS` (default **5**) users is folded into an `"other"`
  bucket (per parent country/region, or a global `"other"` country), so small groups are
  never shown individually.
- **Consent = `analytics`**: there is no extra consent purpose. Location is attached only
  to events whose `purpose` is `analytics` or `replay` (replay requires analytics consent);
  `diagnostics` events — which may be sent without analytics consent — never carry it.
  Apps should describe it under analytics in their consent text.
- **App-store disclosure**: declare **"Coarse Location"** (Apple privacy label: *Coarse
  Location*, used for *Analytics*, not linked to identity, not used for tracking; Google
  Play Data safety: *Approximate location*, collected for *Analytics*). Projects with
  `geo_level = off` collect no location.
- Attribution for the database: "IP Geolocation by DB-IP" (CC BY 4.0, https://db-ip.com).
