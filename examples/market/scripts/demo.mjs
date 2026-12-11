// Fills the demo database with a month of made-up shoppers, so the dashboard has something to show.
//   node scripts/demo.mjs [--users 2500]     stop the demo server first, and make the web build before
//
// 1. A headless phone browser opens the real app, page by page, and shops once. What the server
//    counted must be what the browser did. This also yields the real layout of every page.
// 2. Made-up shoppers walk through those layouts. A third of them use an app that names its pages
//    the Java way (ProductActivity), a quarter the Flutter way (/product/p3).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openEngine, startServer } from '@pixelfree/server';
import puppeteer from 'puppeteer-core';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), local = resolve(root, '.local');
const USERS = Number(process.argv[process.argv.indexOf('--users') + 1]) || 2500;
const products = JSON.parse(readFileSync(resolve(root, 'src/products.json'), 'utf8'));
const browserPath = process.env.BROWSER_PATH ?? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome'].find(existsSync);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(local, { recursive: true });

// ── 1. the real app ──
async function realLayouts() {
  const server = await startServer({ database: 'sqlite::memory:', projectKey: 'pk_market', port: 4298, app: resolve(root, 'dist'), log: () => {}, rest: 0 });
  const browser = await puppeteer.launch({ executablePath: browserPath, headless: true, args: ['--disable-gpu'] });
  const base = 'http://localhost:4298';
  try {
    // Not "network idle": the SDK does not read the reply of an upload, so the browser never calls it finished.
    const page = await browser.newPage();
    await page.emulate({ viewport: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148' });
    const tap = async (name) => {
      for (let i = 0; i < 20; i++) {
        const at = await page.evaluate((name) => {
          const all = [...document.querySelectorAll('[role=button],[role=tab],[role=radio],button,a')].filter((e) => e.checkVisibility() && (e.getAttribute('aria-label') ?? e.innerText).replace(/\s+/g, ' ').includes(name));
          for (const e of all) {
            e.scrollIntoView({ block: 'center' });
            const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2, top = document.elementFromPoint(x, y);
            if (r.width && top && (e.contains(top) || top.contains(e))) return { x, y };
          }
          return null;
        }, name);
        if (at) {
          await sleep(350);
          await page.touchscreen.tap(at.x, at.y);
          return sleep(900);
        }
        await sleep(150);
      }
      await page.screenshot({ path: resolve(local, 'not-found.png') });
      throw new Error(`Cannot see "${name}"`);
    };
    const sent = async () => { // the app saves on leaving and sends at the next opening
      await page.goto(base, { waitUntil: 'load' });
      await sleep(1500);
    };

    await page.goto(base, { waitUntil: 'load' });
    await tap('Allow');
    for (const name of ['City Bicycle', 'Add to cart', 'Go to checkout', 'UPI', 'Place order']) await tap(name);
    await sent();
    const r = await server.engine.report(1), seen = Object.fromEntries(r.pages.map((p) => [p.name, p.views]));
    // Home once before, once after opening again; the order page ends the walk.
    for (const p of ['Product', 'Cart', 'Checkout', 'Orders']) assert.equal(seen[p], 1, `${p}: ${JSON.stringify(seen)}`);
    assert.deepEqual(r.items.product_id.rows.map((i) => [i.value, i.viewed, i.users, i.events.add_to_cart]), [['p27', 1, 1, 1]]);
    assert.ok(r.paths.some((p) => p.pages.join('>') === 'Home>Product>Cart>Checkout>Orders'), JSON.stringify(r.paths));
    for (const t of ['banner_p27', 'add_to_cart', 'go_to_checkout', 'pay_upi', 'place_order']) assert.equal(r.taps.find((x) => x.target === t)?.n, 1, `tap on ${t}`);
    assert.equal((await server.engine.heat('Product', 'phone')).points.reduce((n, p) => n + p[3], 0), 1);
    console.log('The real app: every page, tap, product and the path were counted exactly.');

    // Carts first: they also put saved products and orders in place for the pages after them.
    const open = [{}, { p1: 1 }, { p20: 1, p15: 2 }, { p23: 1, p10: 1, p18: 1 }].map((cart) => [`cart ${Object.keys(cart).length}`, 'cart', cart]);
    open.push(['home', ''], ['shop', 'shop'], ['search', 'search'], ['checkout', 'checkout'], ['orders', 'orders'], ['profile', 'profile']);
    for (const [c, n] of [['All', 7], ['Tech', 2], ['Home', 2], ['Wear', 2], ['Outdoor', 3]]) for (let i = 1; i <= n; i++) open.push([`category ${c} ${i}`, `category/${c}/${i}`]);
    for (const p of products) open.push([`product ${p.id}`, `product/${p.id}`]);
    for (const [, path, cart] of open) {
      if (cart) await page.evaluate((c) => localStorage.setItem('market.state', JSON.stringify({ cart: c, wishlist: ['p4', 'p19'], orders: [2, 1] })), cart);
      await page.goto(`${base}/${path}`, { waitUntil: 'load' });
      await sleep(900);
    }
    await sent();
    // Each opening was one visit to one page; match them in order.
    const visits = (await server.engine.latest(open.length + 1)).reverse().slice(0, open.length), layouts = {};
    for (const [i, [name]] of open.entries()) {
      const v = await server.engine.visit(visits[i].id), last = v.list.filter((e) => e.type === 'screen_tree').at(-1);
      assert.ok(last, `no layout of ${name}`);
      assert.ok(name.startsWith(last.screen_id), `${name} is not ${last.screen_id}`);
      layouts[name] = { ...v.trees[last.look], tree_hash: last.look.split('|').at(-1) };
    }
    console.log(`The real app: ${open.length} page layouts.`);
    return layouts;
  } finally {
    await browser.close();
    await server.close();
  }
}

// ── 2. made-up shoppers ──
const rnd = (n) => Math.floor(Math.random() * n), pick = (a) => a[rnd(a.length)], chance = (p) => Math.random() < p;
const bell = () => (Math.random() + Math.random() + Math.random()) / 3;
function weighted(list) {
  let x = Math.random() * list.reduce((n, [, w]) => n + w, 0);
  return list.find(([, w]) => (x -= w) < 0)?.[0] ?? list[0][0];
}
/** Some products are simply liked more. */
const liking = Object.fromEntries(products.map((p, i) => [p.id, 0.4 + ((i * 7) % 11) / 4 + ({ p27: 5, p1: 4, p20: 2.5, p10: 2 }[p.id] ?? 0)]));
const JAVA = (p) => [{ home: 'HomeActivity', shop: 'ShopActivity', search: 'SearchActivity', cart: 'CartActivity', checkout: 'CheckoutActivity', orders: 'OrdersActivity', profile: 'ProfileActivity', category: 'CategoryActivity', product: 'ProductActivity' }[p.kind]];
const EXPO = (p) => [p.kind];
const FLUTTER = (p) => [p.kind === 'product' ? `/product/${p.id}` : p.kind === 'category' ? `/category/${p.category}/page/${p.page}` : `/${p.kind}`, true];

function shop(layouts, user, start, put) {
  let ts = start, at = { kind: 'home' }, cart = 0, look, screen;
  const back = [];
  const show = () => {
    const [name, named] = user.style(at);
    const key = at.kind === 'product' ? `product ${at.id}` : at.kind === 'category' ? `category ${at.category} ${at.page}` : at.kind === 'cart' ? `cart ${Math.min(3, cart)}` : at.kind;
    look = layouts[key];
    screen = name;
    put({ type: 'screen_view', ts, screen_id: screen });
    // Flutter's address already names the product and page number; the others say it with an event.
    if (!named && at.kind === 'product') put({ type: 'custom', name: 'product_viewed', ts, screen_id: screen, props: { product_id: at.id } });
    if (!named && at.kind === 'category') put({ type: 'custom', name: 'category_viewed', ts, screen_id: screen, props: { category: at.category, page: at.page } });
    put({ type: 'screen_tree', purpose: 'replay', ts: ts + 120, screen_id: screen, ...look });
  };
  const open = (next) => { back.push(at); at = next; show() };
  const main = () => look.nodes.find((n) => n.ch > n.h + 1 && n.w > 300);
  const top = (n) => { let y = 0; for (let x = n; x; x = look.nodes[x.p]) y += x.y; return y };
  let scrolled = 0;
  const scrollTo = (y) => {
    const m = main();
    y = Math.round(Math.max(0, Math.min(m ? m.ch - m.h : 0, y)));
    if (!m || Math.abs(y - scrolled) < 30) return;
    const from = scrolled, ms = 400 + rnd(700);
    put({ type: 'scroll_sample', purpose: 'replay', ts, screen_id: screen, node: m.id, samples: [0, 0.25, 0.5, 0.75, 1].map((f) => [Math.round(ms * f), Math.round(from + (y - from) * f * (2 - f)), 0]) });
    ts += ms + 300 + rnd(900);
    scrolled = y;
  };
  const touch = (n, auto) => {
    const nx = auto ? Math.random() : 0.12 + bell() * 0.76, ny = auto ? Math.random() : 0.15 + bell() * 0.7;
    put({ type: 'tap', ts, screen_id: screen, target_id: auto ? 'auto:c3r5' : n.id, x: 0.5, y: 0.5, node: n.id, nx, ny, tree_hash: look.tree_hash });
    ts += 250 + rnd(500);
  };
  const tap = (id) => {
    const n = look.nodes.find((x) => x.id === id);
    if (!n) return false;
    const y = top(n);
    if (y > 700 || y - scrolled < 60) scrollTo(y - 350);
    touch(n);
    return true;
  };
  const cards = () => look.nodes.filter((n) => n.id.startsWith('product_card_')).map((n) => [n.id, liking[n.id.slice(13)] / (1 + top(n) / 900)]);

  put({ type: 'session_start', ts });
  show();
  for (let i = 0; i < 60; i++) {
    ts += 1500 + rnd(at.kind === 'product' ? 22_000 : 9000);
    scrolled = 0;
    if (chance(0.45)) scrollTo(rnd(1100) * Math.random());
    if (chance(0.1)) touch(pick(look.nodes.filter((n) => ['image', 'text'].includes(n.k) && n.h > 12)), true);
    if (chance(0.06)) { ts += 800; if (at.kind === 'product' && tap('product_image')) ts += 900 } // people try to enlarge the photo
    if (chance({ home: 0.16, shop: 0.08, category: 0.12, product: 0.17, search: 0.2, cart: 0.2, checkout: 0.22, orders: 0.7, profile: 0.4 }[at.kind])) break;
    const goBack = () => { if (back.length) { at = back.pop(); show() } };
    const product = () => { const all = cards(); if (!all.length) return goBack(); const id = weighted(all); if (tap(id)) open({ kind: 'product', id: id.slice(13) }) };
    const category = (c) => { if (tap(`category_${c.toLowerCase()}`)) open({ kind: 'category', category: c, page: 1 }) };
    const anyCategory = () => weighted([['Tech', 5], ['Wear', 4], ['All', 3], ['Home', 2.5], ['Outdoor', 2]]);
    const tab = (kind) => { if (tap(`tab_${kind}`)) open({ kind }) };
    if (at.kind === 'home') weighted([[product, 44], [() => category(anyCategory()), 22], [() => tab('shop'), 13], [() => { tap('open_search'); open({ kind: 'search' }) }, 8], [() => { tap('banner_p27'); open({ kind: 'product', id: 'p27' }) }, 13], [() => tab('cart'), cart ? 12 : 2], [() => tab('profile'), 3]])();
    else if (at.kind === 'shop') weighted([[() => { const c = anyCategory(); tap(`shop_${c.toLowerCase()}`); open({ kind: 'category', category: c, page: 1 }) }, 85], [() => tab('home'), 10], [() => tab('cart'), 5]])();
    else if (at.kind === 'category') {
      const last = { All: 7, Tech: 2, Home: 2, Wear: 2, Outdoor: 3 }[at.category], turn = (page, id) => { if (page <= last && tap(id)) { at = { ...at, page }; show() } else goBack() };
      weighted([[product, 50], [() => turn(at.page + 1, 'page_next'), 24], [() => { const n = 1 + rnd(last); turn(n, `page_${n}`) }, 7], [() => category(anyCategory()), 8], [goBack, 11]])();
    } else if (at.kind === 'product') {
      weighted([[() => {
        tap('add_to_cart');
        put({ type: 'custom', name: 'add_to_cart', ts, screen_id: screen, props: { product_id: at.id } });
        cart++;
        open({ kind: 'cart' });
      }, 10 + 3 * liking[at.id]], [() => { tap('wishlist_toggle'); put({ type: 'custom', name: 'saved_for_later', ts, screen_id: screen, props: { product_id: at.id } }) }, 8], [product, 12], [goBack, 45]])();
    } else if (at.kind === 'cart') {
      if (!cart) { tap('start_shopping'); open({ kind: 'shop' }) }
      else weighted([[() => { tap('go_to_checkout'); open({ kind: 'checkout' }) }, 50], [() => { const n = look.nodes.find((x) => x.id.startsWith('more_')); if (n) tap(n.id) }, 12], [() => tab('home'), 28], [() => tab('shop'), 14]])();
    } else if (at.kind === 'checkout') {
      const pay = weighted([['UPI', 6], ['Card', 3], [null, 5]]);
      if (pay) tap(`pay_${pay.toLowerCase()}`);
      if (chance(0.74)) {
        tap('place_order');
        put({ type: 'custom', name: 'order_placed', ts, screen_id: screen, props: { payment: pay ?? 'Cash on delivery', items: cart } });
        cart = 0;
        open({ kind: 'orders' });
      } else goBack();
    } else if (at.kind === 'search') weighted([[product, 75], [goBack, 25]])();
    else if (at.kind === 'profile') weighted([[() => { tap('open_orders'); open({ kind: 'orders' }) }, 40], [() => tab('home'), 50], [product, 10]])();
    else goBack();
  }
  put({ type: 'app_background', ts: ts + 400, screen_id: screen, foreground_ms: ts + 400 - start });
}

const layouts = await realLayouts();
for (const f of ['market.db', 'market-cold.db']) for (const end of ['', '-wal', '-shm']) rmSync(resolve(local, f + end), { force: true });
const engine = await openEngine(`sqlite:${resolve(local, 'market.db')}`, { coldUrl: `sqlite:${resolve(local, 'market-cold.db')}` });
await engine.saveSettings({
  rules: [{ name: 'Product', match: ['product/:product_id'] }, { name: 'Category', match: ['category/:category/page/:page'] }],
  items: { page: { name: 'Page number' }, payment: { name: 'Payment' } },
});

const DAY = 86_400_000, now = Date.now(), uploads = [];
let events = 0;
for (let i = 0; i < USERS; i++) {
  const [style, platform] = weighted([[[JAVA, 'android'], 33], [[FLUTTER, 'android'], 15], [[FLUTTER, 'ios'], 10], [[EXPO, 'ios'], 42]]);
  const user = { id: randomUUID(), style }, first = (1 - Math.sqrt(Math.random())) * 30; // more new users lately
  for (let ago = 30 - first, n = 0; ago >= 0 && n < 40; n++) {
    const start = now - ago * DAY - rnd(DAY / 6);
    if (start < now - 120_000) {
      const list = [], sid = randomUUID();
      shop(layouts, user, start, (e) => list.push({ id: randomUUID(), session_id: sid, seq: list.length + 1, purpose: 'analytics', ...e }));
      const done = list.filter((e) => e.ts < now);
      uploads.push({ start, batch: { anon_id: user.id, app: { version: '1.0.0' }, device: { platform }, events: done } });
      events += done.length;
    }
    ago -= chance(0.3) ? 0.05 + Math.random() * 0.2 : 0.6 + Math.random() * 9; // some come back the same day
  }
}
uploads.sort((a, b) => a.start - b.start);
const began = Date.now();
for (let i = 0; i < uploads.length; i += 400) await Promise.all(uploads.slice(i, i + 400).map((u) => engine.accept(u.batch)));
const took = (Date.now() - began) / 1000;
await engine.finish(0);
const size = await engine.size(), r = await engine.report(30);
assert.equal((await engine.latest(1)).length, 1);
console.log(`Made-up shoppers: ${USERS} users, ${uploads.length} visits, ${events} events, stored in ${took.toFixed(1)} s`);
console.log(`Counts ${(size.bytes / 1e6).toFixed(1)} MB, cold storage ${(size.coldBytes / 1e6).toFixed(1)} MB (${Math.round(size.coldBytes / uploads.length)} bytes per visit)`);
console.log(`Last 30 days: ${r.totals.visits} visits by ${r.totals.users} users`);
await engine.close();
