import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Pages, plainName } from '../src/pages.mjs';
import { Sketch, userHash } from '../src/sketch.mjs';

test('the same page has one name in every framework', () => {
  const pages = new Pages(), name = (s) => pages.show(pages.read(s).key).name;
  for (const s of ['ProductActivity', 'ProductFragment', 'ProductScreen', 'product', '/product/42', 'product/:id', '/Product', 'product/550e8400-e29b-41d4-a716-446655440000']) assert.equal(name(s), 'Product', s);
  for (const s of ['HomePage', 'home', '/', 'index', '/home']) assert.equal(name(s), 'Home', s);
  for (const s of ['OrderHistoryActivity', 'order_history', 'orderHistory', '/order-history']) assert.equal(name(s), 'Order history', s);
  assert.equal(name('category/7/page/3'), 'Category');
  assert.equal(plainName('Screen'), 'Screen');
});

test('ids and page numbers are taken out of the name', () => {
  const pages = new Pages();
  assert.deepEqual(pages.read('/categories/7/page/3'), { key: 'categories/:category_id/page/:page', items: { category_id: '7', page: '3' } });
  assert.deepEqual(pages.read('user/01ARZ3NDEKTSV4RRFFQ69G5FAV').items, { user_id: '01ARZ3NDEKTSV4RRFFQ69G5FAV' });
  for (const plain of ['step2', 'checkout', 'deadbeef', 'top10', 'p3']) assert.deepEqual(pages.read(plain).items, {}, plain);
});

test('different users are counted exactly while few and closely when many', () => {
  const all = Array.from({ length: 60_000 }, () => userHash(randomUUID()));
  const a = new Sketch(), b = new Sketch();
  for (const h of all.slice(0, 500)) { a.add(h); a.add(h) }
  assert.equal(a.size, 500);
  assert.equal(Sketch.from(a.bytes()).size, 500);
  for (const h of all.slice(0, 40_000)) a.add(h);
  for (const h of all.slice(20_000)) b.add(h);
  const joined = Sketch.from(a.bytes()).join(Sketch.from(b.bytes()));
  for (const [s, real] of [[a, 40_000], [b, 40_000], [joined, 60_000]]) assert.ok(Math.abs(s.size / real - 1) < 0.07, `${s.size} for ${real}`);
  assert.ok(a.bytes().length < 3500);
});
