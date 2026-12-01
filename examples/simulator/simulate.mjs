#!/usr/bin/env node
/**
 * Sends realistic e-commerce sessions through the real SDK core to a server.
 *
 *   pnpm --filter @pixelfree/core build
 *   node examples/simulator/simulate.mjs --users 50 --endpoint http://localhost:8080 --key pk_demo_local
 *
 * Each simulated user gets its own AnalyticsCore with a fake clock, so session
 * timings look real while the run finishes in seconds.
 */
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const { AnalyticsCore, createFetchTransport } = require(resolve(here, '../../packages/js-core/dist/index.js'));

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const USERS = Number(args.users ?? 30);
const ENDPOINT = args.endpoint ?? 'http://localhost:8080';
const KEY = args.key ?? 'pk_demo_local';

const rand = (a, b) => a + Math.random() * (b - a);
const chance = (p) => Math.random() < p;

async function simulateUser(i) {
  let clock = Date.now() - Math.floor(rand(0, 6 * 3600_000));
  const transport = createFetchTransport({ endpoint: ENDPOINT, projectKey: KEY });
  const statuses = [];
  const store = new Map();
  const core = new AnalyticsCore(
    {
      projectKey: KEY,
      endpoint: ENDPOINT,
      appVersion: chance(0.7) ? '1.2.0' : '1.1.3',
      appBuild: '120',
      flushAt: 50,
      flushIntervalMs: 0,
      sensitiveScreens: ['payment'],
    },
    {
      transport: async (b) => {
        const r = await transport(b);
        statuses.push(r.status);
        return r;
      },
      storage: { getItem: async (k) => store.get(k) ?? null, setItem: async (k, v) => void store.set(k, v) },
      device: {
        platform: chance(0.6) ? 'android' : 'ios',
        osVersion: String(Math.floor(rand(13, 18))),
        uiToolkit: chance(0.5) ? 'react_native' : 'flutter',
        formFactor: chance(0.9) ? 'phone' : 'tablet',
      },
      sdk: { name: 'pixelfree-simulator', version: '0.1.0' },
      now: () => clock,
      timers: { setTimeout: () => 0, clearTimeout: () => undefined },
    },
  );
  const wait = (lo, hi) => (clock += Math.floor(rand(lo, hi)));

  await core.init();
  core.screen('home');
  core.setConsent({ analytics: true, diagnostics: true, replay: chance(0.6) });
  wait(1500, 6000);
  core.scroll('home_feed', Math.floor(rand(200, 1800)), Math.floor(rand(400, 2500)));
  wait(800, 4000);

  if (chance(0.8)) {
    core.tap('product_card', { x: rand(0.1, 0.9), y: rand(0.25, 0.8) });
    core.screen('product', { layoutId: 'product_v3' });
    wait(2000, 9000);
    core.scroll('product_scroll', Math.floor(rand(100, 900)), Math.floor(rand(300, 1500)));
    wait(1000, 5000);
    if (chance(0.3)) {
      // A button that does nothing: should surface as a dead tap.
      core.tap('wishlist', { x: rand(0.3, 0.7), y: rand(0.78, 0.8) });
      wait(2500, 4000);
    }
    if (chance(0.55)) {
      // Rage-ish double tap sometimes
      const taps = chance(0.15) ? 4 : 1; // some users rage-tap a slow button
      for (let t = 0; t < taps; t++) {
        core.tap('add_to_cart', { x: rand(0.4, 0.6), y: rand(0.86, 0.9) });
        wait(150, 400);
      }
      core.track('add_to_cart', { item_count: 1 + Math.floor(rand(0, 3)), currency: 'INR' });
      wait(500, 2000);
      core.tap('cart_icon', { x: 0.92, y: 0.05 });
      core.screen('cart');
      wait(2000, 8000);
      if (chance(0.6)) {
        core.tap('checkout', { x: 0.5, y: 0.92 });
        core.screen('checkout');
        wait(3000, 15000);
        if (chance(0.15)) core.captureError('TimeoutException', true);
        if (chance(0.7)) {
          core.screen('payment');
          core.tap('pay_now', { x: 0.5, y: 0.9 }); // dropped: sensitive screen
          wait(4000, 12000);
          if (chance(0.75)) {
            core.track('purchase_completed', { item_count: 1, currency: 'INR' });
            core.screen('order_confirmed');
            wait(1000, 4000);
          }
        }
      }
    }
  }
  if (chance(0.1)) core.captureError('TypeError', false);
  core.onBackground();
  await core.idle();
  await core.flush();
  core.dispose();
  return { statuses, left: core.queueSize() };
}

const results = [];
for (let i = 0; i < USERS; i += 10) {
  results.push(...(await Promise.all(Array.from({ length: Math.min(10, USERS - i) }, (_, j) => simulateUser(i + j)))));
}
const statuses = results.flatMap((r) => r.statuses);
const tally = statuses.reduce((m, s) => ((m[s] = (m[s] ?? 0) + 1), m), {});
const unsent = results.reduce((n, r) => n + r.left, 0);
console.log(`users=${USERS} batches=${statuses.length} statuses=${JSON.stringify(tally)} unsent_events=${unsent}`);
process.exit(unsent > 0 || statuses.some((s) => s < 200 || s >= 300) ? 1 : 0);
