# Consent model — v1

Three independent purposes. Default for all three: **false** (collection off until the
host app calls `setConsent`).

| Purpose | Covers |
|---|---|
| `analytics` | lifecycle, sessions, screen views, taps (without coordinates), scrolls, custom events |
| `diagnostics` | `error_summary` (later: performance, crashes) |
| `replay` | tap coordinates (`x`,`y`) and `layout_keyframe` events. **Has no effect unless `analytics` is also granted.** |

Granting `analytics` never implies `replay`. Remote config may *reduce* collection but
can never grant a purpose.

## State transitions

```
setConsent({analytics, diagnostics, replay})
```

| Transition | Required behaviour |
|---|---|
| none → any granted | Create `anon_id` if absent. If `analytics` is granted, start a new session **immediately**: emit `session_start`, then a `screen_view` for the current screen if one is known. |
| purpose X granted → revoked | Immediately stop capturing X. **Purge** all queued (unsent) events whose purpose is X. |
| `replay` revoked, `analytics` kept | Stop attaching `x`/`y`; strip `x`/`y` from queued tap events; **purge** queued `replay`-purpose events (`layout_keyframe`). |
| `analytics` revoked | Purge all queued analytics + replay events, end the session locally (no event sent). Next grant starts a fresh session. |
| all revoked | As above for every purpose; additionally stop the flush timer. `anon_id` is kept unless `reset()` is called. |
| any → re-granted | Behaves like a first grant for that purpose (new session if analytics). |

## Persistence

The SDK persists the consent state and `anon_id` locally, so the decision survives app
restarts. The host app remains responsible for showing the consent UI and, for replay,
a visible recording indicator (Apple App Review Guideline 2.5.14).
