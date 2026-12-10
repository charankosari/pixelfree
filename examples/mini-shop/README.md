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
pnpm drive           # five automated shoppers use the app, then Postgres is checked against what they did
```

`/admin` has an overview, **Hotspots** (taps drawn on each page) and **Session preview** (one visit,
step by step). Both are redrawn from `screen_tree`, `scroll_sample` and `tap` events; there are no screenshots.
Each distinct page look is stored once in `screen_trees`.
It only answers on this PC, never through the tunnel. The tunnel URL changes on every start.
Use another database with `DATABASE_URL=postgres://…`. Stop the demo database with `pnpm db:stop`.

**In Expo Go:** put `EXPO_PUBLIC_ANALYTICS_ENDPOINT=https://<tunnel>.trycloudflare.com` in
`.env.local`, then `pnpm start` (port 8083). Don't set it for `web:build`, which uses its own address.

After changing `packages/react-native/src`, run `pnpm build` at the root before `web:build`: web
bundles the SDK's `dist/`, native bundles its `src/`.
