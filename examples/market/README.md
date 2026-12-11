# Market

A demo shop made with Expo, its analytics server and dashboard, all on one address. It has categories with numbered pages, products, search, a cart, checkout and orders.

```sh
pnpm install
pnpm --filter @pixelfree/example-market web:build
pnpm --filter @pixelfree/example-market demo      # optional: a month of made-up shoppers (stop the server first)
pnpm --filter @pixelfree/example-market server
```

- Shop: <http://localhost:4200>
- Dashboard: <http://localhost:4200/dashboard>

What you do in the shop appears in the dashboard after you allow sharing. The app sends once a minute, and what is left when it closes is sent at the next opening.

`demo` first drives the real app in a headless browser and checks that every page, tap and product was counted. Then it **replaces** the demo database with made-up shoppers, some of them with Java or Flutter page names.

## On a phone

Phone and computer must be on the same Wi-Fi. Use the computer's address:

```sh
EXPO_PUBLIC_ANALYTICS_ENDPOINT=http://192.168.1.20:4200 pnpm --filter @pixelfree/example-market start
```

## Another database

```sh
DATABASE_URL=mysql://root@localhost/market pnpm --filter @pixelfree/example-market server
```

Photos: see `assets/products/CREDITS.md`.
