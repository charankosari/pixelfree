// Every database must give exactly the same counts. SQLite always runs; the others run when
// TEST_DATABASES names empty databases that may be filled and cleared:
//   TEST_DATABASES="postgres://…/pf_test mysql://…/pf_test mongodb://…/pf_test" pnpm test
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openDb, under } from '../src/db/index.mjs';
import { openEngine } from '../src/engine.mjs';
import { cut, pick, recount, rnd, upload, visit } from './random.mjs';

const dir = mkdtempSync(join(tmpdir(), 'pf-test-'));
process.on('exit', () => { try { rmSync(dir, { recursive: true, force: true }) } catch { /* a failed test left a file open */ } });
const urls = [`sqlite:${join(dir, 'a.db')}`, ...(process.env.TEST_DATABASES ?? '').split(/\s+/).filter(Boolean)];
const everything = ['', '\u{10FFFF}'];
const clear = async (url) => {
  const db = await openDb(url);
  await db.dropDocs(...everything);
  await db.dropTallies(...everything);
  await db.close();
};
const by = (rows, key, n) => Object.fromEntries(rows.map((r) => [key(r), n(r)]));
const positive = (o) => Object.fromEntries(Object.entries(o).filter(([, n]) => n));

for (const url of urls) {
  const kind = url.split(':')[0];

  test(`${kind}: the storage does what the engine relies on`, async () => {
    await clear(url);
    const db = await openDb(url);
    await db.commit({ add: [['a|x', 1, 10], ['a|X', 2, 0], ['b', -1, 0]], put: [['k1', Buffer.from([0, 255, 10])], ['k2', Buffer.alloc(0)], ['K1', Buffer.from('upper')], ['k1é', Buffer.from('é')], ['k1\u{1F600}', Buffer.from('smile')]] });
    await db.commit({ add: [['a|x', 4, 5_000_000_000], ['b', 1, 0]], put: [['k2', Buffer.alloc(3_000_000, 7)]], del: ['K1'] });
    assert.deepEqual((await db.tallies(...under('a|'))).sort(), [['a|X', 2, 0], ['a|x', 5, 5_000_000_010]]);
    assert.deepEqual([...(await db.get(['k1', 'K1', 'nope'])).entries()], [['k1', Buffer.from([0, 255, 10])]]);
    assert.deepEqual((await db.docs(...under('k1'))).map(([k]) => k), ['k1', 'k1é', 'k1\u{1F600}']);
    assert.deepEqual((await db.docs(...under('k'), { desc: true, limit: 1 })).map(([k, v]) => [k, v.length]), [['k2', 3_000_000]]);
    await db.dropZeros();
    assert.equal((await db.tallies('b', 'c')).length, 0);
    await assert.rejects(db.commit({ add: [['z', 1, 0]], put: [['z', 'not bytes {'.repeat(1)], [undefined, undefined]] }));
    assert.equal((await db.tallies('z', 'z~')).length, 0, 'a commit that fails leaves nothing behind');
    await db.close();
  });

  test(`${kind}: counts equal a plain recount, however the uploads arrive`, async () => {
    await clear(url);
    const coldUrl = `sqlite:${join(dir, `cold-${kind}.db`)}`;
    let engine = await openEngine(url, { coldUrl, rest: 0 });
    const people = Array.from({ length: 12 }, randomUUID), now = Date.now();
    const visits = Array.from({ length: 60 }, () => visit(now - rnd(5 * 86_400_000) - 3_600_000, pick(people)));
    const queues = visits.map(cut);
    const late = queues[0].splice(Math.ceil(queues[0].length / 2)); // sent at the next opening of the app
    const broken = upload(visits[1], [{ id: randomUUID(), session_id: randomUUID(), seq: 1, ts: now, purpose: 'analytics', type: 'screen_tree', screen_id: 'x', tree_hash: '0'.repeat(16) }]);
    const waiting = [];
    let restarted = false;
    while (queues.some((q) => q.length)) {
      waiting.push(engine.accept(pick(queues.filter((q) => q.length)).shift()));
      if (Math.random() < 0.1) await Promise.all(waiting.splice(0));
      if (!restarted && queues.filter((q) => q.length).length < 30) {
        restarted = true;
        await Promise.all(waiting.splice(0));
        await assert.rejects(Promise.race([engine.accept(broken)]));
        await engine.close();
        engine = await openEngine(url, { coldUrl, rest: 0 });
      }
    }
    await Promise.all(waiting);
    assert.equal(await engine.finish(0), 60);
    for (const u of late) assert.ok((await engine.accept(u)) >= 0);
    assert.equal(await engine.accept(upload(visits[5], visits[5].events)), 0, 'a repeated upload counts nothing, also after packing');

    const check = async () => {
      const want = recount(visits), got = await engine.report(7);
      assert.equal(got.totals.visits, 60);
      assert.equal(got.totals.users, new Set(visits.map((v) => v.anon)).size);
      assert.equal(got.totals.ms, want.total);
      assert.deepEqual(by(got.pages, (p) => p.name, (p) => p.views), want.views);
      assert.deepEqual(by(got.pages, (p) => p.name, (p) => p.users), want.users);
      assert.deepEqual(positive(by(got.pages, (p) => p.name, (p) => p.ms)), positive(want.ms));
      assert.deepEqual(by(got.taps, (t) => `${t.page} ${t.target}`, (t) => t.n), want.taps);
      assert.deepEqual(by(got.moves, (m) => `${m.step} ${m.from} ${m.to}`, (m) => m.n), want.moves);
      assert.deepEqual(by(got.left, (m) => `${m.step} ${m.page}`, (m) => m.n), want.left);
      const items = Object.entries(got.items).flatMap(([what, i]) => i.rows.map((r) => [`${what} ${r.value}`, r]));
      assert.deepEqual(positive(Object.fromEntries(items.map(([k, r]) => [k, r.viewed]))), want.items);
      assert.deepEqual(positive(Object.fromEntries(items.map(([k, r]) => [k, r.users]))), want.itemUsers);
      assert.deepEqual(positive(Object.fromEntries(items.map(([k, r]) => [k, r.ms]))), positive(want.itemMs));
      assert.equal(got.items.product_id.rows.find((r) => r.value === '11').events.add_to_cart ?? 0, want.added);
      assert.equal(got.items.price, undefined, 'amounts are not items');
      assert.equal(got.paths.reduce((n, p) => n + p.n, 0), got.paths.length < 40 ? 60 : got.paths.reduce((n, p) => n + p.n, 0));
      for (const p of got.paths) assert.equal(p.n, want.paths[p.pages.join('>')]);
      for (const name of ['Main', 'Product', 'Cart', 'Category']) {
        const heat = await engine.heat(name, 'phone'), taps = Object.entries(want.taps).filter(([k]) => k.startsWith(`${name} `)).reduce((n, [, c]) => n + c, 0);
        assert.equal(heat.points.reduce((n, p) => n + p[3], 0) + heat.unplaced, taps);
        assert.deepEqual(Object.fromEntries(heat.reach.map(([y, n]) => [`${name} ${y}`, n])), Object.fromEntries(Object.entries(want.reach).filter(([k]) => k.startsWith(`${name} `))));
        const exact = await engine.exact(name, 'phone');
        assert.ok(exact.points.length <= taps && exact.points.length >= taps - heat.unplaced, `${exact.points.length} of ${taps}`);
      }
    };
    await check();

    // Every visit can be replayed to the pixel, also the one that went on after it was packed.
    await engine.finish(0);
    assert.equal((await openDb(url).then(async (db) => { const n = (await db.docs(...under('w/'))).length; await db.close(); return n })), 0);
    for (const v of visits) {
      const { list, trees } = await engine.visit(v.sid);
      assert.equal(list.length, v.events.length);
      list.forEach((e, i) => {
        const w = v.events[i];
        assert.equal(e.type, w.type);
        assert.ok(Math.abs(e.ts - w.ts) <= 60, `time ${e.ts} ${w.ts}`);
        if (w.node && w.type === 'tap') {
          const n = trees[e.look].nodes.find((x) => x.id === w.node);
          assert.equal(e.node, w.node);
          assert.ok(Math.abs(e.nx - w.nx) * n.w <= 0.51 && Math.abs(e.ny - w.ny) * n.h <= 0.51, 'within half a pixel');
        }
        if (w.type === 'screen_tree') assert.deepEqual(trees[e.look].nodes, w.nodes.map(({ sx, sy, ...n }) => n));
        if (w.type === 'custom') assert.deepEqual(e.props, w.props);
      });
    }

    // After a restart nothing is in memory: the same answers must come from the database alone.
    await engine.close();
    engine = await openEngine(url, { coldUrl, rest: 0 });
    await check();

    const person = await engine.user(visits[3].anon);
    assert.equal(person.visits, visits.filter((v) => v.anon === visits[3].anon).length);
    assert.equal((await engine.latest(500)).length, 60);

    // Old visits go, counts stay.
    assert.equal(await engine.tidy(now + 40 * 86_400_000), 60);
    assert.equal((await engine.latest(500)).length, 0);
    assert.equal((await engine.report(7)).totals.visits, 60);
    await engine.close();
  });
}

test('renaming pages applies to everything counted before', async () => {
  const engine = await openEngine(`sqlite:${join(dir, 'names.db')}`, { rest: 0 });
  const v = { anon: randomUUID(), os: 'ios' }, sid = randomUUID(), ts = Date.now() - 60_000;
  const open = (screen_id, seq) => ({ id: randomUUID(), session_id: sid, seq, ts: ts + seq * 2000, purpose: 'analytics', type: 'screen_view', screen_id });
  await engine.accept(upload(v, ['Start', 'shop/shoes/red-sneaker', 'shop/shoes/blue-boot', 'ItemDetailActivity', 'products/42', 'products/43/page/2'].map((s, i) => open(s, i + 1))));
  let r = await engine.report(1);
  assert.deepEqual(r.pages.map((p) => p.name).sort(), ['Item detail', 'Products', 'Shop / shoes / blue boot', 'Shop / shoes / red sneaker', 'Start']);
  assert.deepEqual(r.items.product_id.rows.map((x) => x.value).sort(), ['42', '43']);
  assert.deepEqual(r.items.page.rows.map((x) => x.value), ['2']);

  await engine.saveSettings({ rules: [{ name: 'Product', match: ['shop/:category/:product_id', 'ItemDetail*', 'products/*'] }], items: { product_id: { name: 'Products' } } });
  r = await engine.report(1);
  assert.deepEqual(r.pages.map((p) => [p.name, p.views, p.users]), [['Product', 5, 1], ['Start', 1, 1]]);
  assert.deepEqual(r.items.product_id.rows.map((x) => [x.value, x.viewed, x.users]).sort(), [['42', 1, 1], ['43', 1, 1], ['blue-boot', 1, 1], ['red-sneaker', 1, 1]]);
  assert.deepEqual(r.items.category.rows.map((x) => [x.value, x.viewed]), [['shoes', 2]]);
  assert.equal(r.items.product_id.label, 'Products');
  await engine.accept(upload(v, [open('shop/hats/cap', 7)]));
  r = await engine.report(1);
  assert.equal(r.pages[0].views, 6);
  assert.ok(r.items.product_id.rows.some((x) => x.value === 'cap'));
  await assert.rejects(engine.saveSettings({ rules: [{ name: 'x', match: ['a b'] }] }), /cannot have/);
  await engine.close();
});
