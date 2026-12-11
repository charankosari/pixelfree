# Mini Shop

A small Expo shop (Home, Product, Wishlist, Cart, Profile) that uses the pixelfree SDK from this
repo, with a Node + Postgres backend that collects what it sends.

```
phone / browser ── https ──► Cloudflare tunnel ──► server/server.mjs :4100 ──► Postgres :55432
```

## Run

From the repo root, once: `pnpm install && pnpm build`. Then in this folder:

```sh
pnpm db              # private Postgres in .local/pgdata (uses your installed Postgres programs)
pnpm web:build       # the shop, served by the backend
pnpm server          # shop on http://localhost:4100, collected data on http://localhost:4100/admin
pnpm tunnel          # prints a public https URL; open it on your phone
pnpm drive           # six automated shoppers use the app, then Postgres is checked against what they did
```

`/admin` has an overview, **Hotspots** (taps drawn on each page) and **Session preview** (one visit,
step by step). Both are redrawn from `screen_tree`, `scroll_sample` and `tap` events; there are no screenshots.
Product photos in the redrawn pages come from `assets/products` by product id; the app sends only the id.
**Users** shows what each anonymous user opened and for how long.

The app uploads once per minute of use. Closing it only saves what is left on the phone; the next
opening sends that (`sendOnBackground` in `App.tsx`).

Storage (`server/store.mjs`): one compressed row per upload while a visit is running; 45 minutes after
its last upload the visit is packed into one small block (`server/lean.mjs`). Visits are deleted after
`KEEP_DAYS` (default 30); users, counts, time spent and hotspots stay. Run `pnpm drive` against a test database
(`DATABASE_URL=…`, and a second server on another `PORT`) if you want to keep your own numbers clean.
It only answers on this PC, never through the tunnel. The tunnel URL changes on every start.
Use another database with `DATABASE_URL=postgres://…`. Stop the demo database with `pnpm db:stop`.

**In Expo Go:** put `EXPO_PUBLIC_ANALYTICS_ENDPOINT=https://<tunnel>.trycloudflare.com` in
`.env.local`, then `pnpm start` (port 8083). Don't set it for `web:build`, which uses its own address.

After changing `packages/react-native/src`, run `pnpm build` at the root before `web:build`: web
bundles the SDK's `dist/`, native bundles its `src/`.
