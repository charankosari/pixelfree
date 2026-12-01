# Conformance scenarios

`scenarios.v1.json` is an array of language-neutral scenarios. Every SDK ships a small
**runner** (in its own test suite) that:

1. Creates the SDK with a **fake clock** starting at `1764590400000` (epoch ms), a
   **mock transport** and in-memory storage, using these defaults merged with the
   scenario's `config`:
   ```json
   { "projectKey": "pk_test_conformance", "appVersion": "1.0.0", "flushAt": 1000,
     "maxQueueSize": 1000, "sessionTimeoutMs": 1800000, "sensitiveScreens": [],
     "networkHosts": [] }
   ```
   Timer-based flushing must be disabled (or never fire) in the runner.
2. Executes `steps` in order:

   | op | fields | SDK call |
   |---|---|---|
   | `set_consent` | `analytics`, `diagnostics`, `replay` | `setConsent(...)` |
   | `screen` | `screen_id`, `layout_id?` | `screen(...)` |
   | `tap` | `target_id`, `x?`, `y?` | `tap(...)` |
   | `scroll` | `target_id`, `max_offset_y`, `duration_ms` | `scroll(...)` |
   | `track` | `name`, `props?` | `track(...)` |
   | `error` | `error_type`, `handled` | `captureError(...)` |
   | `background` / `foreground` | — | lifecycle hooks |
   | `advance_time` | `ms` | advance fake clock |
   | `network` | `mode`: `ok` \| `fail` | mock transport answers 202 / 503 from now on |
   | `flush` | — | `flush()` and await it |
   | `reset` | — | `reset()` |
   | `layout` | `viewport` `{w,h}`, `nodes` (array of `{id, kind, x, y, w, h}`) | `layout(viewport, nodes)` — keyframe for the current screen |
   | `request` | `method`, `url`, `status` (0 = network error), `duration_ms` | `request(method, url, status, durationMs)` — core applies allowlist + templating |
   | `startup` | `duration_ms`, `start_kind` | `startup(durationMs, kind)` |
   | `frames` | `frames`, `slow_frames`, `frozen_frames`, `duration_ms` | `frames(...)` for the current screen |
   | `restart` | — | simulate process death: wait for idle, drop the instance **without** flushing, then create a new instance with the **same storage**, same config and the same fake clock, and `await init()` |

   After **every** step the runner waits until any send **and any storage write**
   triggered by that step (e.g. `flushAt` reached, `background`) has completed.
3. After the last step, performs a final `flush()` **with the network forced to `ok`**.
4. Asserts on the batches the mock transport **accepted** (202), in order:
   - `expect.events` — the concatenated events, in order. Each expected object is a
     partial match. Special values:
     - `"$absent"` — the field must not be present.
     - `"$session": "<label>"` — events with the same label share a `session_id`;
       different labels must have different ids.
     - `"$anon": "<label>"` — same idea for the envelope `anon_id` of the batch that
       carried the event.
   - The number of delivered events must equal `expect.events.length`.
   - `expect.batch_sizes` (optional) — exact sizes of accepted batches, in order.
   - `expect.envelope` (optional) — partial match applied to every accepted batch.
   - No event id may be delivered twice.
