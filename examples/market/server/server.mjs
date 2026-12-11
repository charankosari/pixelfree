// The demo: one address for the shop (web build), its events, and the dashboard.
//   DATABASE_URL        sqlite:… (default), postgres://…, mysql://…, mongodb://…
//   COLD_DATABASE_URL   optional second database for finished visits with every exact tap
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '@pixelfree/server';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const products = JSON.parse(readFileSync(resolve(root, 'src/products.json'), 'utf8'));
/** The app sends only ids. Names and photos come from the shop's own list. */
const catalog = { product_id: Object.fromEntries(products.map((p) => [p.id, { name: p.name, photo: `${p.id}.jpg` }])) };

const server = await startServer({
  database: process.env.DATABASE_URL ?? `sqlite:${resolve(root, '.local/market.db')}`,
  coldDatabase: process.env.COLD_DATABASE_URL ?? (process.env.DATABASE_URL ? undefined : `sqlite:${resolve(root, '.local/market-cold.db')}`),
  projectKey: 'pk_market',
  port: Number(process.env.PORT ?? 4200),
  title: 'Market analytics',
  demo: true,
  catalog: () => catalog,
  photos: resolve(root, 'assets/products'),
  app: resolve(root, 'dist'),
});
console.log(`Shop       http://localhost:${server.port}\nDashboard  http://localhost:${server.port}/dashboard`);
for (const s of ['SIGINT', 'SIGTERM']) process.once(s, () => server.close().then(() => process.exit(0)));
