# @pixelfree/server

Receives events from the pixelfree SDKs (React Native/Expo, Flutter, Android), counts them, and serves the dashboard. One Node program, one database of your choice.

```sh
DATABASE_URL=postgres://user:pass@host/db PROJECT_KEY=pk_yours node packages/server/src/cli.mjs
```

Open `http://localhost:4200/dashboard`. Needs Node 22.16 or newer.

| Variable | Meaning |
| --- | --- |
| `DATABASE_URL` | `sqlite:./pixelfree.db`, `postgres://…`, `mysql://…` (also MariaDB), `mongodb://…` |
| `COLD_DATABASE_URL` | Optional second database, of any kind, for finished visits with every exact tap |
| `PROJECT_KEY` | The key your apps send |
| `PORT` | 4200 |
| `DASHBOARD_TOKEN` | Opens the dashboard to other computers, as `/dashboard?token=…`. Without it only this computer can open it |
| `KEEP_DAYS` | How long single visits and exact taps are kept: 30 |

Postgres needs the package `pg`, MySQL `mysql2`, MongoDB `mongodb`. SQLite is built into Node. Run **one** server per database: it counts in memory for a moment before it writes.

## Pages and products, however an app names them

`ProductActivity` (Java), `/product/42` (Flutter) and `product` (Expo) are all counted as **Product**. Ids and page numbers in a screen name are taken out and counted on their own. An app whose screen name does not say which product it shows tells it with an event:

```ts
analytics.track('product_viewed', { product_id: '42' });
analytics.track('category_viewed', { category: 'Shoes', page: 3 });
```

A name ending in `_viewed`, `_opened` or `_shown` counts as a view, with its users and the time spent. Any other event with the same id, like `add_to_cart`, becomes its own column.

If names still do not match, join or rename them under **Page names** in the dashboard. `*` stands for anything and `:product_id` for a part that says which product it is, for example `shop/:category/:product_id`. Changes also apply to what was counted before.

## Funnels

**Funnel** in the dashboard shows how many users do the steps you pick, for example Home, Product, *Add to cart*, Cart, and on which page the others stopped. A step is a page or an event of your app. Steps count when they happen in this order within one visit, with anything in between.

Funnels are read from single visits, so they go back `KEEP_DAYS` at most and use the latest 50,000 visits. Events are remembered for funnels from version 0.2 on; pages also work for older visits.

## Performance

App start, network calls, slow frames and errors, from users who agreed to share diagnostics. Network calls are only measured for hosts the app lists as `networkHosts`. Counting starts with version 0.2. Times are kept in steps of 10%, so they are right to about 5%.

## Deleting a user's data

Open the user under **Visits** and choose **Delete this user's data**, or let your own backend ask for it:

```sh
curl -X POST "https://analytics.example.com/dashboard/api/erase?token=$DASHBOARD_TOKEN" \
  -H 'content-type: application/json' -d '{"id":"<anonymous id>"}'
```

The answer is `{"erased":true,"visits":12}`, or 404 if the id is unknown. In React Native the app reads its id with `getAnonId()`. Withdraw consent in the app first: it then stops sending and forgets the id. Anything sent with the same id afterwards is recorded again.

This removes the user's record, all their visits, and their exact taps in cold storage. Daily totals and heatmaps stay, because they are sums over everyone. The number that stood for the user in the daily user lists is replaced by a random one, so the totals do not change. Backups of your database are yours to clean.

## CSV

**Download CSV** is on Overview, Pages, Products and items, and on each page for its buttons. The same files for scripts: `/dashboard/api/export?what=days&days=30`, with `what` one of `days`, `pages`, `items`, `buttons`.

## What is stored

- **Counts**, per day: visits, users, views, time, moves between pages, taps per button, and taps per small area of each page for the heatmap. Reports, performance and heatmaps read only these, so they do not get slower with more visits. Different users are estimated above 512 (usually within 2%); everything else is exact.
- **Cold storage**: each finished visit, packed into one value. It keeps every tap to the pixel of the part that was tapped. It is read only for "Exact taps" and "Visits", and when a user is deleted.

Measured with hour-long visits of 300 actions (real layouts of `examples/market`): about 4.3 KB per visit. That makes about 6.4 GB for 50,000 users, one hour a day, for 30 days. This is an estimate from 2,000 visits; your app's numbers depend on how much people tap and scroll.

## In your own program

```js
import { startServer } from '@pixelfree/server';

await startServer({
  database: process.env.DATABASE_URL,
  projectKey: 'pk_yours',
  // Names and photos stay in your shop; apps only send ids.
  catalog: () => ({ product_id: { 42: { name: 'Desk Lamp', photo: 'lamp.jpg' } } }),
  photos: './photos',
});
```

## Tests

```sh
pnpm --filter @pixelfree/server test
TEST_DATABASES="postgres://… mysql://… mongodb://…" pnpm --filter @pixelfree/server test
```

They send random visits, some twice and out of order, and compare every number with a plain recount. **Use an empty database: the tests clear it.**

Checked on SQLite, Postgres and MySQL 8. The MongoDB part is written against the same tests but has not been run on a real server yet.
