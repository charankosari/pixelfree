// Deleting a user, funnels, performance and CSV. Runs on the same databases as engine.test.mjs.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { bucketMs, bucketOf } from '../src/count.mjs';
import { EXPORTS } from '../src/csv.mjs';
import { openDb, under } from '../src/db/index.mjs';
import { openEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';
import { Sketch, userHash } from '../src/sketch.mjs';
import { pick, upload, visit } from './random.mjs';

const dir = mkdtempSync(join(tmpdir(), 'pf-new-'));
process.on('exit', () => { try { rmSync(dir, { recursive: true, force: true }) } catch { /* a failed test left a file open */ } });
const urls = [`sqlite:${join(dir, 'a.db')}`, ...(process.env.TEST_DATABASES ?? '').split(/\s+/).filter(Boolean)];
const everything = ['', '\u{10FFFF}'];
const clear = async (url) => {
  const db = await openDb(url);
  await db.dropDocs(...everything);
  await db.dropTallies(...everything);
  await db.close();
};
/** One visit from short steps: 'Home' opens a page, '+add_to_cart' is an event, an object is any other event. */
const story = (steps, anon = randomUUID(), ts = Date.now() - 60_000) => {
  const session_id = randomUUID();
  return upload({ anon, os: 'android' }, steps.map((s, i) => ({
    id: randomUUID(), session_id, seq: i + 1, ts: ts + i * 1000, purpose: 'analytics',
    ...(typeof s === 'object' ? s : s[0] === '+' ? { type: 'custom', name: s.slice(1) } : { type: 'screen_view', screen_id: s }),
  })));
};

for (const url of urls) {
  const kind = url.split(':')[0];

  test(`${kind}: a deleted user is gone, everyone else and all totals stay`, async () => {
    await clear(url);
    const coldUrl = `sqlite:${join(dir, `cold-${kind}.db`)}`;
    const engine = await openEngine(url, { coldUrl, rest: 0 });
    const [gone, ...others] = Array.from({ length: 5 }, randomUUID), now = Date.now();
    const visits = Array.from({ length: 130 }, (_, i) => visit(now - 3_600_000 - i * 1_800_000, i < 105 ? gone : pick(others))); // more visits than a user record lists
    visits.splice(0, 0, visits.pop()); // mixed into the same cold blocks
    await Promise.all(visits.slice(0, 120).map((v) => engine.accept(upload(v, v.events))));
    await engine.finish(0);
    await Promise.all(visits.slice(120).map((v) => engine.accept(upload(v, v.events)))); // these are not packed yet
    const late = upload(visits.find((v) => v.anon === gone), [{ id: randomUUID(), session_id: randomUUID(), seq: 1, ts: now, purpose: 'analytics', type: 'screen_view', screen_id: 'last' }]);
    await engine.accept(late);

    const before = await engine.report(7), packing = engine.finish(0); // deleting while visits are being packed
    const mine = visits.filter((v) => v.anon === gone).length + 1;
    assert.equal(await engine.erase(gone), mine);
    await packing;
    await engine.finish(0);
    assert.equal(await engine.erase(gone), null, 'unknown now');
    assert.equal(await engine.user(gone), null);
    const left = await engine.latest(500);
    assert.equal(left.length, visits.length + 1 - mine);
    assert.ok(left.every((v) => v.user !== gone));
    for (const v of visits) {
      const found = await engine.visit(v.sid);
      if (v.anon === gone) assert.equal(found, null);
      else assert.equal(found.list.length, v.events.length, 'visits of others can still be read');
    }
    await engine.close();

    // Nothing of the user is left in either database, not even the number that stood for them.
    const db = await openDb(url), cold = await openDb(coldUrl), sids = new Set(visits.filter((v) => v.anon === gone).map((v) => v.sid));
    for (const [k, b] of await db.docs(...everything)) {
      assert.ok(!k.includes(gone) && ![...sids].some((s) => k.includes(s)), k);
      if (k.startsWith('v/')) assert.ok(!b.includes(gone));
      if (k.startsWith('s/')) assert.ok(!Sketch.from(b).users.has(userHash(gone)), k);
    }
    const bytes = Buffer.concat((await cold.docs(...under('c/'))).map(([, b]) => b)), zeros = bytes.reduce((n, b) => n + (b === 0), 0);
    assert.ok(zeros > bytes.length * 0.5, 'their part of the cold blocks is overwritten');
    await db.close();
    await cold.close();

    const again = await openEngine(url, { coldUrl, rest: 0 });
    assert.deepEqual(await again.report(7), before, 'all totals are the same, also different users');
    await again.close();
  });

  test(`${kind}: funnels count visits that did the steps in order`, async () => {
    await clear(url);
    const engine = await openEngine(url, { rest: 0, keepDays: 10 }), ann = randomUUID();
    for (const u of [
      story(['home', 'product', '+add_to_cart', 'cart', 'done'], ann),
      story(['home', 'product', 'home'], ann),
      story(['home', 'search', 'ProductActivity', 'help', 'CartActivity', '+add_to_cart']), // added only after the cart
      story(['product', 'home']),
      story(['home', 'product', '+add_to_cart'], undefined, Date.now() - 4 * 86_400_000),
    ]) await engine.accept(u);
    const steps = (...l) => l.map((s) => (s[0] === '+' ? { kind: 'event', name: s.slice(1) } : { kind: 'page', name: s }));
    const counts = async (days, ...l) => (await engine.funnel(days, steps(...l))).steps.map((s) => [s.visits, s.users]);
    assert.deepEqual(await counts(7, 'Home', 'Product', '+add_to_cart', 'Cart'), [[5, 4], [4, 3], [3, 3], [1, 1]]);
    assert.deepEqual(await counts(1, 'Home', 'Product', '+add_to_cart', 'Cart'), [[4, 3], [3, 2], [2, 2], [1, 1]]);
    assert.deepEqual(await counts(7, 'Home', 'Cart', '+add_to_cart'), [[5, 4], [2, 2], [1, 1]]);
    assert.deepEqual(await counts(7, 'Home', 'Home'), [[5, 4], [1, 1]]);
    const f = await engine.funnel(90, steps('Home', 'Product', '+add_to_cart'));
    assert.equal(f.days, 10, 'not further back than visits are kept');
    assert.deepEqual(f.steps[0].ended, [{ page: 'Home', n: 1 }]);
    assert.deepEqual(f.steps[1].ended.sort((a, b) => (a.page < b.page ? -1 : 1)), [{ page: 'Home', n: 1 }]);
    await engine.close();
  });

  test(`${kind}: performance`, async () => {
    await clear(url);
    let engine = await openEngine(url, { rest: 0 });
    const call = (duration_ms, status_class = 2, route = '/v1/items/:id') => ({ type: 'request_summary', purpose: 'diagnostics', method: 'GET', host: 'api.shop.com', route, status_class, duration_ms });
    const start = (duration_ms, start_kind) => ({ type: 'startup_summary', purpose: 'diagnostics', duration_ms, start_kind });
    const u = story([start(800, 'cold'), 'home', ...Array.from({ length: 100 }, (_, i) => call(i < 90 ? 100 : 3000)), call(50, 5, '/pay'), call(0, 0, '/pay'), call(20, 4, '/pay'), call(20, 2, '/pay'),
      { type: 'frame_summary', purpose: 'diagnostics', screen_id: 'home', frames: 600, slow_frames: 30, frozen_frames: 2, duration_ms: 10_000 }, { type: 'error_summary', purpose: 'diagnostics', error_type: 'TypeError', handled: false }, start(200, 'warm')]);
    await engine.accept(u);
    assert.equal(await engine.accept(u), 0);
    const near = (a, b) => assert.ok(Math.abs(a / b - 1) < 0.06, `${a} is not near ${b}`);
    for (let i = 0; i < 2; i++) {
      const p = await engine.performance(7), [items, pay] = p.requests;
      near(p.starts.cold.half, 800);
      near(p.starts.warm.slowest, 200);
      assert.deepEqual([items.method, items.host, items.route, items.n, items.failed], ['GET', 'api.shop.com', '/v1/items/:id', 100, 0]);
      near(items.half, 100);
      near(items.slowest, 3000);
      assert.deepEqual([pay.n, pay.failed, pay.refused], [4, 2, 1]);
      assert.deepEqual(p.frames, [{ page: 'Home', all: 600, slow: 30, frozen: 2 }]);
      assert.deepEqual(p.errors, [{ type: 'TypeError', n: 1 }]);
      await engine.close(); // the same from the database alone
      engine = await openEngine(url, { rest: 0 });
    }
    await engine.close();
  });
}

test('durations keep their size in buckets', () => {
  for (const ms of [0, 1, 9, 16, 250, 5000, 599_999]) assert.ok(Math.abs(bucketMs(bucketOf(ms)) - ms) <= Math.max(1, ms * 0.051), String(ms));
  assert.equal(bucketOf(1e12), bucketOf(600_000));
});

test('CSV is safe to open in a spreadsheet', () => {
  const report = { items: { product_id: { rows: [{ value: '=1+1', users: 1, viewed: 2, ms: 3000, events: { add_to_cart: 4 } }] }, page: { hidden: true, rows: [{ value: '2', events: {} }] } } };
  assert.equal(EXPORTS.items(report, { product_id: { '=1+1': { name: 'Lamp, "big"' } } }), '﻿item,id,name,users,views,seconds_total,add_to_cart\r\nproduct_id,\'=1+1,"Lamp, ""big""",1,2,3,4\r\n');
});

test('the new addresses of the server', async () => {
  const s = await startServer({ database: `sqlite:${join(dir, 'http.db')}`, projectKey: 'pk_test', port: 0, token: 'secret', rest: 0, log: () => {} });
  const at = (path, options = {}) => fetch(`http://localhost:${s.port}/dashboard/api/${path}`, { ...options, headers: { cookie: 'pf_token=secret', ...options.headers } });
  const erase = (body, type = 'application/json') => at('erase', { method: 'POST', headers: { 'content-type': type }, body: JSON.stringify(body) });
  try {
    const anon = randomUUID();
    await s.engine.accept(story(['home', 'cart'], anon));
    for (const path of ['performance', 'funnel?step=page:Home&step=page:Cart', 'export?what=days']) {
      assert.equal((await at(path)).status, 200, path);
      assert.equal((await at(path, { headers: { cookie: '' } })).status, 404, `${path} needs the token`);
    }
    for (const bad of ['funnel', 'funnel?step=page:Home', 'funnel?step=page:Home&step=x', 'export?what=toString']) assert.equal((await at(bad)).status, 400, bad);
    const csv = await at('export?what=pages&days=7');
    assert.match(csv.headers.get('content-disposition'), /pages-7-days\.csv/);
    assert.match(await csv.text(), /\r\nHome,1,1,/);
    assert.equal((await erase({ id: anon }, 'text/plain')).status, 415);
    assert.equal((await erase({ id: 'x' })).status, 400);
    assert.equal((await erase(null)).status, 400);
    assert.deepEqual(await (await erase({ id: anon.toUpperCase() })).json(), { erased: true, visits: 1 });
    assert.equal((await erase({ id: anon })).status, 404);
  } finally {
    await s.close();
  }
});
