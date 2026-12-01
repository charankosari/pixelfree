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
  // `--flag value`, or a bare `--flag` (e.g. `--geo`) which means "true".
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (!a.startsWith('--')) return acc;
    const next = all[i + 1];
    return [...acc, [a.slice(2), next === undefined || next.startsWith('--') ? 'true' : next]];
  }, []),
);
const USERS = Number(args.users ?? 30);
const ENDPOINT = args.endpoint ?? 'http://localhost:8080';
const KEY = args.key ?? 'pk_demo_local';
// --geo: send each user's batches with an X-Forwarded-For from a public IP in one of these
// places (the dev server runs with TRUST_PROXY=true). The server resolves country/region and
// discards the IP. Weights roughly mimic an India-first app.
const GEO = args.geo !== undefined;
const GEO_IPS = [
  ...Array(9).fill('49.36.128.1'), // Jio, India
  ...Array(5).fill('106.51.0.1'), // ACT Fibernet, India
  ...Array(3).fill('8.8.8.8'), // United States
  ...Array(2).fill('81.2.69.142'), // United Kingdom
  ...Array(2).fill('5.9.0.1'), // Germany
  '1.1.1.1', // Australia
  '41.0.0.1', // South Africa
];

const rand = (a, b) => a + Math.random() * (b - a);
const chance = (p) => Math.random() < p;

const VIEWPORT = { w: 411.4, h: 817.5 };
const N = (id, kind, x, y, w, h) => ({ id, kind, x, y, w, h });
const LAYOUTS = {
  home: [
    N('featured_title', 'text', 0.0389, 0.0881, 0.9222, 0.0363),
    ...[1, 2, 3, 4, 5, 6].map((i) => N(`product_card_${i}`, 'button', 0.0389, 0.1365 + (i - 1) * 0.2272, 0.9222, 0.2125)),
  ],
  product: [
    N('product_image', 'image', 0.0389, 0.0881, 0.9222, 0.3183),
    N('product_title', 'text', 0.0389, 0.4208, 0.9222, 0.0363),
    N('product_description', 'text', 0.0389, 0.472, 0.9222, 0.0732),
    N('product_reviews', 'list', 0.0389, 0.5601, 0.9222, 0.0732),
    N('wishlist', 'button', 0.0389, 0.6482, 0.9222, 0.0531),
    N('add_to_cart', 'button', 0.0389, 0.7163, 0.9222, 0.0531),
  ],
  cart: [
    N('cart_title', 'text', 0.0389, 0.0881, 0.9222, 0.0363),
    N('cart_item', 'card', 0.0389, 0.1394, 0.9222, 0.0979),
    N('checkout', 'button', 0.0389, 0.2522, 0.9222, 0.0531),
  ],
  checkout: [
    N('checkout_title', 'text', 0.0389, 0.0881, 0.9222, 0.0363),
    N('order_summary', 'card', 0.0389, 0.1394, 0.9222, 0.0979),
    N('go_to_payment', 'button', 0.0389, 0.2522, 0.9222, 0.0531),
  ],
};
const box = (screen, id) => LAYOUTS[screen].find((n) => n.id === id);

async function simulateUser(i) {
  let clock = Date.now() - Math.floor(rand(0, 6 * 3600_000));
  const toolkit = chance(0.5) ? 'react_native' : 'flutter';
  const flutter = toolkit === 'flutter';
  const xff = GEO ? GEO_IPS[Math.floor(Math.random() * GEO_IPS.length)] : null;
  const transport = createFetchTransport({
    endpoint: ENDPOINT,
    projectKey: KEY,
    fetch: xff ? (url, init) => fetch(url, { ...init, headers: { ...init.headers, 'X-Forwarded-For': xff } }) : undefined,
  });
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
      networkHosts: ['api.shop.example'],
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
        uiToolkit: toolkit,
        formFactor: chance(0.9) ? 'phone' : 'tablet',
      },
      sdk: { name: 'pixelfree-simulator', version: '0.1.0' },
      now: () => clock,
      timers: { setTimeout: () => 0, clearTimeout: () => undefined },
    },
  );
  const wait = (lo, hi) => (clock += Math.floor(rand(lo, hi)));
  // Like the real SDK: a keyframe shortly after each screen appears (replay consent only).
  const show = (screen, opts) => {
    core.screen(screen, opts);
    wait(300, 400);
    if (LAYOUTS[screen]) core.layout(VIEWPORT, LAYOUTS[screen]);
  };
  // Tap somewhere inside a component's captured box (people aim roughly for the middle).
  const tapOn = (screen, id) => {
    const b = box(screen, id);
    const pick = (o, s) => o + s * Math.min(0.95, Math.max(0.05, 0.5 + (Math.random() - 0.5) * 0.8));
    core.tap(id, { x: pick(b.x, b.w), y: pick(b.y, b.h) });
  };
  const api = (method, path, okMs, errRate) => {
    const status = chance(errRate) ? (chance(0.5) ? 0 : 503) : method === 'POST' ? 201 : 200;
    core.request(method, `https://api.shop.example${path}`, status, rand(okMs[0], okMs[1]));
  };
  // Frame stats are only reported by the Flutter SDK; emulate that for Flutter devices.
  const leaveScreen = () => {
    if (!flutter) return;
    const frames = Math.floor(rand(60, 600));
    core.frames(frames, Math.floor(frames * rand(0, 0.12)), chance(0.08) ? 1 : 0, rand(1000, 9000));
  };

  await core.init();
  core.screen('home');
  core.setConsent({ analytics: true, diagnostics: true, replay: chance(0.6) });
  core.layout(VIEWPORT, LAYOUTS.home);
  core.startup(rand(500, flutter ? 1800 : 2600), 'cold');
  api('GET', '/v1/home/feed?page=1', [60, 350], 0.02);
  wait(1500, 6000);
  core.scroll('home_feed', Math.floor(rand(200, 1800)), Math.floor(rand(400, 2500)));
  wait(800, 4000);

  if (chance(0.8)) {
    tapOn('home', `product_card_${1 + Math.floor(rand(0, 3))}`);
    leaveScreen();
    show('product', { layoutId: 'product_v3' });
    api('GET', `/v1/products/${1000 + Math.floor(rand(0, 500))}?ref=home`, [40, 420], 0.03);
    wait(2000, 9000);
    core.scroll('product_scroll', Math.floor(rand(100, 900)), Math.floor(rand(300, 1500)));
    wait(1000, 5000);
    if (chance(0.3)) {
      // A button that does nothing: should surface as a dead tap.
      tapOn('product', 'wishlist');
      wait(2500, 4000);
    }
    if (chance(0.55)) {
      // Rage-ish double tap sometimes
      const taps = chance(0.15) ? 4 : 1; // some users rage-tap a slow button
      for (let t = 0; t < taps; t++) {
        tapOn('product', 'add_to_cart');
        wait(150, 400);
      }
      core.track('add_to_cart', { item_count: 1 + Math.floor(rand(0, 3)), currency: 'INR' });
      wait(500, 2000);
      core.tap('cart_icon', { x: 0.92, y: 0.05 });
      leaveScreen();
      show('cart');
      api('POST', '/v1/cart/items', [80, 300], 0.02);
      wait(2000, 8000);
      if (chance(0.6)) {
        tapOn('cart', 'checkout');
        leaveScreen();
        show('checkout');
        // The slow, flaky endpoint the Performance page should surface.
        api('POST', '/v1/orders', [400, 2600], 0.12);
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
