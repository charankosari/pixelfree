#!/usr/bin/env node
// DATABASE_URL=mysql://… PROJECT_KEY=pk_… pixelfree-server
import { startServer } from './server.mjs';

const env = process.env;
if (!env.PROJECT_KEY) {
  console.error('Set PROJECT_KEY to the key your apps send, for example pk_my_app');
  process.exit(1);
}
const server = await startServer({
  database: env.DATABASE_URL ?? 'sqlite:./analytics.db',
  coldDatabase: env.COLD_DATABASE_URL,
  projectKey: env.PROJECT_KEY,
  port: Number(env.PORT ?? 4200),
  token: env.DASHBOARD_TOKEN ?? null,
  title: env.TITLE,
  keepDays: Number(env.KEEP_DAYS ?? 30),
});
console.log(`Apps send to  http://localhost:${server.port}\nDashboard     http://localhost:${server.port}/dashboard`);
for (const s of ['SIGINT', 'SIGTERM']) process.once(s, () => server.close().then(() => process.exit(0)));
