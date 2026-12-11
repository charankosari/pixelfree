// Random visits for the tests, and a plain recount of them to compare the engine with.
import { randomUUID } from 'node:crypto';

export const rnd = (n) => Math.floor(Math.random() * n);
export const pick = (a) => a[rnd(a.length)];
const hex = (s) => Buffer.from(s.padEnd(8, '.')).toString('hex');

/** The same page as different apps would name it. */
const STYLES = {
  android: { home: 'MainScreen', product: (id) => ['ProductActivity', id], cart: 'CartActivity', list: (c, n) => ['CategoryActivity', null, c, n] },
  ios: { home: 'main', product: (id) => ['product', id], cart: 'cart', list: (c, n) => ['category', null, c, n] },
  flutter: { home: '/main', product: (id) => [`/product/${id}`], cart: '/cart', list: (c, n) => [`/category/${c}/page/${n}`] },
};

const LOOKS = Object.fromEntries(['home', 'product', 'cart', 'list'].map((s) => [s, Array.from({ length: 4 }, (_, v) => ({
  tree_hash: hex(`${s}${v}`), viewport: { w: 390, h: 800 },
  nodes: [
    { id: 'a:0', k: 'view', p: -1, x: 0, y: 0, w: 390, h: 800 },
    { id: 'list', k: 'scroll', p: 0, x: 0, y: 50, w: 390, h: 700, cw: 390, ch: 1500 },
    ...Array.from({ length: 20 + v }, (_, i) => ({ id: i % 3 ? `a:0.0.${i}` : `${s}_button_${i}`, k: i % 3 ? 'text' : 'button', p: 1, x: 10, y: i * 70, w: 181, h: 61, bg: '#2747c7', r: 8 })),
  ],
}))]));

/** One visit: its events, and `did`: what happened in plain words. */
export function visit(start, anon) {
  const os = pick(Object.keys(STYLES)), style = STYLES[os], sid = randomUUID(), events = [], did = [];
  let ts = start, seq = 0, screen, look, page;
  const put = (e) => events.push({ id: randomUUID(), session_id: sid, seq: ++seq, ts, purpose: 'analytics', ...e });
  const open = (kind) => {
    const id = String(10 + rnd(5)), cat = String(100 + rnd(3)), n = 1 + rnd(4);
    const name = kind === 'home' ? [style.home] : kind === 'cart' ? [style.cart] : kind === 'product' ? style.product(id) : style.list(cat, n);
    [screen] = name;
    look = pick(LOOKS[kind]);
    page = { home: 'Main', cart: 'Cart', product: 'Product', list: 'Category' }[kind];
    put({ type: 'screen_view', screen_id: screen });
    if (name.length > 1) {
      if (kind === 'product') put({ type: 'custom', name: 'product_viewed', screen_id: screen, props: { product_id: id, price: 12.5 } });
      else put({ type: 'custom', name: 'category_viewed', screen_id: screen, props: { category_id: cat, page: n } });
    }
    did.push({ ts, page, items: kind === 'product' ? { product_id: id } : kind === 'list' ? { category_id: cat, page: String(n) } : {} });
    const nodes = rnd(2) ? look.nodes : look.nodes.map((x) => (x.id === 'list' ? { ...x, sx: 0, sy: 40 } : x));
    if (nodes !== look.nodes) did.push({ ts, scrolled: 40 });
    put({ type: 'screen_tree', purpose: 'replay', screen_id: screen, ...look, nodes });
  };
  put({ type: 'session_start' });
  open('home');
  for (let i = rnd(60); i > 0; i--) {
    ts += 1200 + rnd(9000);
    const x = Math.random();
    if (x < 0.5) {
      const node = pick(look.nodes), nx = Math.random(), ny = Math.random(), auto = node.id.startsWith('a:');
      put({ type: 'tap', screen_id: screen, target_id: auto ? `auto:c${rnd(8)}r${rnd(9)}` : node.id, x: 0.5, y: 0.5, node: node.id, nx, ny, tree_hash: look.tree_hash });
      did.push({ ts, tap: auto ? 'auto:' : node.id, page });
    } else if (x < 0.75) open(pick(['home', 'product', 'cart', 'list']));
    else if (x < 0.9) {
      const deep = rnd(800);
      put({ type: 'scroll_sample', purpose: 'replay', screen_id: screen, node: 'list', samples: [[0, 0, 0], [90, deep / 3, 0], [200, deep, 0]] });
      did.push({ ts, scrolled: deep });
    } else {
      put({ type: 'custom', name: 'add_to_cart', screen_id: screen, props: { product_id: '11', currency: 'INR', price: 12.5 } });
      did.push({ ts, bought: '11' });
    }
  }
  ts += 1000;
  put({ type: 'app_background', screen_id: screen, foreground_ms: ts - start });
  did.push({ ts });
  return { sid, anon, os, events, did };
}

export const upload = (v, events) => ({ batch_id: randomUUID(), anon_id: v.anon, app: { version: '1.0.0' }, device: { platform: v.os === 'flutter' ? 'android' : v.os }, events });

/** Cuts visits into uploads; some are sent twice and some overlap. */
export function cut(v) {
  const out = [];
  for (let i = 0; i < v.events.length;) {
    const n = 1 + rnd(25);
    out.push(upload(v, v.events.slice(i, i + n)));
    if (Math.random() < 0.3) out.push(structuredClone(out.at(-1)));
    if (Math.random() < 0.2) out.push(upload(v, v.events.slice(Math.max(0, i - 5), i + n)));
    i += n;
  }
  return out;
}

/** Counts the simple way, from everything at once. */
export function recount(visits) {
  const add = (o, k, n = 1) => { o[k] = (o[k] ?? 0) + n };
  const want = { views: {}, ms: {}, users: {}, taps: {}, items: {}, itemUsers: {}, itemMs: {}, moves: {}, left: {}, paths: {}, reach: {}, total: 0, added: 0 };
  const meet = (o, k, who) => (o[k] ??= new Set()).add(who);
  for (const v of visits) {
    const pages = [];
    let page = null, on = {}, deep = null, last = v.did[0].ts;
    const close = () => { if (page) add(want.reach, `${page} ${Math.floor(deep / 40) * 40}`) };
    for (const d of v.did) {
      const ms = d.ts - last;
      last = d.ts;
      want.total += ms;
      if (page) add(want.ms, page, ms);
      for (const k in on) add(want.itemMs, `${k} ${on[k]}`, ms);
      if (d.items) {
        add(want.views, d.page);
        meet(want.users, d.page, v.anon);
        if (d.page !== page) {
          close();
          add(want.moves, `${Math.min(9, pages.length + 1)} ${page} ${d.page}`);
          pages.push(d.page);
          [page, deep] = [d.page, 0];
        }
        on = d.items;
        for (const k in on) { add(want.items, `${k} ${on[k]}`); meet(want.itemUsers, `${k} ${on[k]}`, v.anon) }
      }
      if (d.scrolled !== undefined) deep = Math.max(deep, d.scrolled);
      if (d.tap) add(want.taps, `${d.page} ${d.tap}`);
      if (d.bought) want.added++;
    }
    close();
    add(want.left, `${Math.min(9, pages.length)} ${page}`);
    add(want.paths, pages.slice(0, 6).join('>'));
  }
  for (const k of ['users', 'itemUsers']) for (const x in want[k]) want[k][x] = want[k][x].size;
  return want;
}
