# pixelfree testbed — does it *really* work?

Unit tests and conformance scenarios prove the SDK logic. The testbed proves the product:
a bot **installs a real app on a real Android device/emulator and uses it like a new user** —
welcome screen → privacy choice → Android's notification-permission dialog → sign-up → shopping
— while recording exactly what it did. Everything the SDK sends is captured on the way out and
compared with what really happened.

```
 ┌──────────── emulator / phone ─────────────┐      ┌───────────── your PC ─────────────┐
 │ example app (RN / Flutter / Kotlin)       │      │ wiretap :8091                      │
 │   + pixelfree SDK ── POST /v1/events ─────┼─────►│  logs every byte, schema-checks,   │──► ingestion :8090
 │                                           │      │  injects 503s / offline            │    (optional)
 │ ▲ taps, typing, back, scroll (adb)        │      └────────────────────────────────────┘
 └─┼─────────────────────────────────────────┘
   │  testbed/run.mjs — personas (scripted or Claude-driven) → ledger.json (ground truth)
   └─ testbed/verify.mjs — ledger vs wire (vs server) → report.md
```

## What gets checked

| Area | Check |
|---|---|
| Consent | "No thanks" (or quitting before the privacy screen) ⇒ **zero** requests. Nothing from welcome/privacy screens before the choice. |
| Journey | The `screen_view` sequence equals the screens the bot actually saw, in order. |
| Taps | Every real tap is recorded with the right `target_id`; the rage burst (5 fast taps on "Save for later") shows up. |
| Privacy | Text typed into sign-up and card fields (canary values) **never appears in any payload**; no on-screen text either. Payment screen: no taps/scrolls/layout, `sensitive: true`. |
| Replay consent | With replay: every tap has x/y, keyframes for visited screens. Analytics-only: no x/y, no keyframes. |
| Events | `add_to_cart`, `purchase_completed`, `sign_up_completed`, `notifications_permission`, handled errors: counted exactly. |
| Revoke | After "Turn off", nothing more is recorded. |
| Reliability | No `seq` gaps (= no lost events) with the network offline, 40% upload failures, or the app killed with a full queue. No re-sends after success. |
| Server (`--server`) | Every accepted event is stored exactly once (admin API). |
| Protocol | Every batch validates against `protocol/schema/batch.v1.schema.json`; gzip used. |

## Personas

`buyer`, `window_shopper`, `cart_abandoner`, `frustrated` (rage taps + error), `privacy_conscious`
(declines), `analytics_only`, `revoker`, `subway_rider` (offline), `flaky_network` (40% 503s),
`app_killer` (killed offline, relaunched). Each also makes its own first-run choices (allow/deny
the system notification dialog, sign up or skip). Run any subset with `--mix buyer,frustrated`.

**AI shoppers** (`--ai N`): Claude role-plays a random person (budget student, hurried parent,
first-time elderly user, app-distruster, …) and decides every action, including the privacy choice
and the permission dialog, from the screen it sees. The driver still records what was done, so
verification is identical. Needs credentials: `ant auth login` (or set `ANTHROPIC_API_KEY`).
Default model `claude-opus-5-5` at low effort; change with `--model` / `--effort`. Each AI action
is one API call (~15–25 per shopper).

## Run it

1. **Emulator** (or a phone with USB debugging): any Android 13+ image so the notification dialog
   appears. Turn off animations for speed:
   `adb shell settings put global animator_duration_scale 0` (also `window_` / `transition_`).
2. **Build the app pointed at the wiretap** (`10.0.2.2` = your PC from the emulator):

   | App | Build |
   |---|---|
   | Kotlin | `cd examples/android-shop && ./gradlew :app:assembleDebug -PpixelfreeEndpoint=http://10.0.2.2:8091` → `app/build/outputs/apk/debug/app-debug.apk` |
   | Flutter | `cd examples/flutter-shop && node tool/prepare.mjs && flutter build apk --debug --dart-define=PIXELFREE_ENDPOINT=http://10.0.2.2:8091` → `build/app/outputs/flutter-apk/app-debug.apk` |
   | React Native | `cd examples/expo-shop && npx expo prebuild -p android && cd android && ./gradlew assembleDebug` with Metro started as `EXPO_PUBLIC_PIXELFREE_ENDPOINT=http://10.0.2.2:8091 npx expo start` → `android/app/build/outputs/apk/debug/app-debug.apk` |

3. **Run** (from the repo root):

   ```sh
   node testbed/run.mjs --app android --apk <apk>                 # all scripted personas
   node testbed/run.mjs --app flutter --apk <apk> --ai 5          # + 5 AI shoppers
   node testbed/run.mjs --app rn --apk <apk> --mix buyer,flaky_network --repeat 3
   ```

   Add `--upstream http://localhost:8090 --server http://localhost:8090` to forward everything
   to the real ingestion server (Docker stack running) and also check what it stored. Then open
   the dashboard: the runs show up as real sessions, funnels, heatmaps and rage taps.

4. Output in `testbed/runs/<time>-<app>/`: `report.md` (✅/⚠️/❌ per check), `ledger.json` (what
   the bot did), `wire.jsonl` (every decompressed batch the SDK sent). Exit code 1 on failures,
   so it can run in CI.

Without `--apk`, the installed app is reset to fresh-install state (`pm clear` + permission
reset) before each persona.

**Manual testing on your own phone:** `node testbed/wiretap.mjs --upstream http://localhost:8090`
and build the app with your PC's LAN IP and port 8091; every batch your real taps produce is
printed and logged, so you can see exactly what leaves the phone.

## Load / volume

The bots exercise the real SDKs and the real UI, so they measure **correctness**. For **volume**
(thousands of users, dashboard with weeks of data), use `examples/simulator/simulate.mjs
--users 5000`, which pushes synthetic sessions through the JS core straight to the server.
