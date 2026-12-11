// Uses the app the way shoppers do: a real (headless) browser with a phone-sized touch screen,
// tapping what is visible on screen. Keeps a list of everything it did, then checks that
// Postgres holds exactly that.
//   node scripts/drive.mjs [--url https://….trycloudflare.com] [--only buyer,browser]
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { openStore } from '../server/store.mjs';

const local = resolve(dirname(fileURLToPath(import.meta.url)), '../.local');
const arg = (n) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1] : undefined);
const tunnelFile = join(local, 'tunnel-url.txt');
const URL_ = arg('url') ?? (existsSync(tunnelFile) ? readFileSync(tunnelFile, 'utf8').trim() : 'http://localhost:4100');
const shots = join(local, 'shots');
mkdirSync(shots, { recursive: true });
const exe = process.env.BROWSER_PATH ?? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome'].find(existsSync);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pause = () => sleep(500 + Math.random() * 900); // people look before they tap

class Shopper {
  constructor(page, name) {
    Object.assign(this, { page, name, screens: [], taps: [], events: [], n: 0 });
  }
  /** Finds the topmost visible element with this label, scrolling to it like a user would. */
  async find(label) {
    for (let i = 0; i < 12; i++) {
      const hit = await this.page.evaluate((label) => {
        const all = [...document.querySelectorAll('[role=button],[role=tab],[role=switch],a,button,input')];
        for (const e of all) {
          const text = (e.getAttribute('aria-label') ?? e.innerText ?? '').replace(/\s+/g, ' ').trim();
          if (!(text === label || text.includes(label))) continue;
          const r = e.getBoundingClientRect();
          if (!r.width || !r.height) continue;
          const x = r.x + r.width / 2, y = r.y + r.height / 2;
          const top = document.elementFromPoint(x, y);
          if (top && (e.contains(top) || top.contains(e))) return { x, y };
          if (e.checkVisibility() && (y > innerHeight - 60 || y < 60)) return { scroll: y > 60 ? 260 : -260 };
        }
        return null;
      }, label);
      if (hit && !hit.scroll) return hit;
      if (hit) await this.swipe(hit.scroll);
      else await sleep(300);
    }
    await this.shot('not-found');
    throw new Error(`${this.name}: cannot see "${label}"`);
  }
  /** id: the analytics id this tap must be recorded under (null = not checked by id). */
  async tap(label, { id = null, screen, event, recorded = true } = {}) {
    await pause();
    const { x, y } = await this.find(label);
    await this.page.touchscreen.tap(x, y);
    if (recorded) this.taps.push(id);
    if (event) this.events.push(event);
    if (screen) this.screens.push(screen);
    await sleep(450);
  }
  async back(screen) {
    // Alternate between the app's back arrow and the phone's own back gesture.
    if ((this.backs = (this.backs ?? 0) + 1) % 2) return this.tap('back', { screen });
    await pause();
    await this.page.goBack();
    this.screens.push(screen);
    await sleep(450);
  }
  async swipe(dy) {
    const t = this.page.touchscreen;
    const from = dy > 0 ? 600 : 300;
    await t.touchStart(200, from);
    for (let i = 1; i <= 8; i++) {
      await t.touchMove(200, from - (dy * i) / 8);
      await sleep(16);
    }
    await t.touchEnd();
    await sleep(400);
    this.scrolled = Math.max(this.scrolled ?? 0, await this.page.evaluate(() => Math.max(...[...document.querySelectorAll('*')].map((e) => e.scrollTop))));
  }
  async shot(label) {
    await this.page.screenshot({ path: join(shots, `${this.name}-${String(++this.n).padStart(2, '0')}-${label}.png`) });
  }
  // shopping vocabulary
  allow() {
    // Consent is granted during this tap, so it is recorded; the current screen is re-announced.
    return this.tap('Allow', { screen: 'home', recorded: false });
  }
  open(name, id) {
    return this.tap(name, { id: `product_card_${id}`, screen: 'product', event: 'product_viewed' });
  }
  tab(label) {
    return this.tap(label, { id: `tab_${label.toLowerCase()}`, screen: label.toLowerCase() });
  }
  addToCart() {
    return this.tap('Add to cart', { id: 'add_to_cart', event: 'add_to_cart', screen: 'cart' });
  }
  save() {
    return this.tap('Save to wishlist', { id: 'wishlist_toggle', event: 'wishlist_added' });
  }
  category(c) {
    return this.tap(c, { id: `category_${c.toLowerCase()}`, event: 'category_selected' });
  }
}

const PERSONAS = {
  async buyer(u) {
    await u.shot('consent');
    await u.allow();
    await u.shot('home');
    await u.open('Wireless Headphones', 'p1');
    await u.shot('product');
    await u.addToCart();
    await u.tap('Add one Wireless Headphones', { id: 'qty_plus_p1' });
    await u.shot('cart');
    await u.tap('Place order', { id: 'place_order', event: 'purchase_completed' });
    await u.tab('Profile');
    await u.shot('profile');
  },
  async wishlister(u) {
    await u.allow();
    await u.category('Bags');
    await u.open('Everyday Backpack', 'p7');
    await u.save();
    await u.back('home');
    await u.category('Home');
    await u.open('Desk Lamp', 'p4');
    await u.save();
    await u.back('home');
    await u.tab('Wishlist');
    await u.shot('wishlist');
    await u.open('Everyday Backpack', 'p7');
    await u.addToCart();
    await u.tap('Place order', { id: 'place_order', event: 'purchase_completed' });
  },
  async window_shopper(u) {
    await u.allow();
    await u.swipe(300);
    await u.open('Running Shoes', 'p5');
    await u.back('home');
    await u.open('Weekend Duffel', 'p8');
    await u.back('home');
    await u.category('Audio');
    await u.tab('Profile');
  },
  async cart_abandoner(u) {
    await u.allow();
    await u.open('Ceramic Mug', 'p3');
    await u.addToCart();
    await u.tap('Remove one Ceramic Mug', { id: 'qty_minus_p3' });
    await u.shot('empty-cart');
    await u.tab('Home');
  },
  /** Stays over two minutes: one upload per minute, however much is tapped. */
  async slow_reader(u) {
    await u.allow();
    const end = Date.now() + 130_000;
    while (Date.now() < end) {
      await u.open('Desk Lamp', 'p4');
      await sleep(4000);
      await u.back('home');
    }
  },
  /** Says no: nothing at all may be recorded. */
  async private_person(u) {
    await u.tap('No thanks', { recorded: false });
    const quiet = { recorded: false };
    await u.tap('Cotton Tee', quiet);
    await u.tap('Add to cart', quiet);
    await u.tap('Place order', quiet);
    u.declined = true;
  },
};

const browser = await puppeteer.launch({ executablePath: exe, headless: true, args: ['--no-first-run', '--disable-extensions'] });
const store = await openStore(process.env.DATABASE_URL ?? 'postgres://shop@127.0.0.1:55432/postgres');
const db = store.db;
let failed = 0;
const check = (ok, what, detail = '') => {
  if (!ok) failed++;
  console.log(`   ${ok ? 'PASS' : 'FAIL'}  ${what}${ok ? '' : `  ${detail}`}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

console.log(`Shopping at ${URL_}\n`);
const only = arg('only')?.split(',');
for (const [name, act] of Object.entries(PERSONAS)) {
  if (only && !only.includes(name)) continue;
  console.log(name);
  const ctx = await browser.createBrowserContext(); // a brand-new visitor every time
  const page = await ctx.newPage();
  await page.setViewport({ width: 400, height: 820, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const errors = [];
  let uploads = 0;
  const began = Date.now();
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('request', (r) => r.url().includes('/v1/events') && r.method() === 'POST' && uploads++);
  const u = new Shopper(page, name);
  try {
    await page.goto(URL_, { waitUntil: 'networkidle2', timeout: 60000 });
    await act(u);
    await sleep(1500); // the app saves what it has within a second
    check(errors.length === 0, 'no app errors', errors.join(' | '));
    const during = uploads;
    const minutes = (Date.now() - began) / 60000;
    if (!u.declined) check(during <= Math.ceil(minutes), `${during} upload(s) in ${minutes.toFixed(1)} minutes of use`);
    // Close the app, look at the database, open the app again: the rest must arrive then.
    const anon = await page.evaluate(() => JSON.stringify({ ...localStorage }).match(/anon[A-Za-z_]*\W+([0-9a-f]{8}-[0-9a-f-]{27})/)?.[1]);
    await page.goto('about:blank');
    await sleep(1500);
    if (!u.declined) check(uploads === during, 'closing the app sends nothing');
    await page.goto(URL_, { waitUntil: 'networkidle2', timeout: 60000 });
    await sleep(3000);
    if (u.declined) {
      check(uploads === 0, 'declined consent: zero requests sent', `${uploads} sent`);
      continue;
    }
    check(uploads === during + 1, 'opening it again sends the rest in one upload', `${uploads - during} sent`);
    if (!anon) throw new Error('no anonymous id in app storage');
    const visits = (await db.query('SELECT s.id, s.sid, s.ms::int FROM sessions s JOIN users u ON u.id=s.user_id WHERE u.anon=$1 ORDER BY s.started', [anon])).rows;
    const { events: rows, trees: looks } = await store.session(visits[0].sid);
    check(visits[0].ms > 1000 && visits[0].ms < Date.now() - began, `time spent counted (${(visits[0].ms / 1000).toFixed(0)}s)`);
    const screens = rows.filter((r) => r.type === 'screen_view').map((r) => r.screen_id);
    const taps = rows.filter((r) => r.type === 'tap').map((r) => r.target_id);
    const custom = rows.filter((r) => r.type === 'custom').map((r) => r.name);
    const expectedTaps = u.taps.filter(Boolean);
    check(same(screens, u.screens), `screens (${u.screens.length}) in order: ${u.screens.join(' → ')}`, `stored: ${screens.join(' → ')}`);
    check(same(taps.filter((t) => !t.startsWith('auto:') && t !== 'consent_allow'), expectedTaps), `button taps (${expectedTaps.length}) all stored once`, `did: ${expectedTaps} | stored: ${taps}`);
    check(same(custom, u.events), `custom events (${u.events.length})`, `did: ${u.events} | stored: ${custom}`);
    const seqs = rows.map((r) => r.seq).sort((a, b) => a - b);
    check(seqs.every((v, i) => v === i + 1), `no lost events (${rows.length} stored, no gaps)`, seqs.join(','));
    const of = (type) => rows.filter((r) => r.type === type);
    if (u.scrolled) {
      const furthest = Math.max(0, ...of('scroll_sample').flatMap((r) => r.samples.map((s) => s[1])));
      check(Math.abs(furthest - u.scrolled) < 3, `scrolling recorded (${Math.round(u.scrolled)}px)`, `stored ${furthest}px`);
    }
    check(of('tap').every((r) => r.node && r.look), 'every tap is placed on the page layout', JSON.stringify(of('tap').filter((r) => !r.node).map((r) => r.target_id)));
    const seen = new Set(of('screen_tree').map((r) => r.screen_id));
    check(u.screens.every((s) => seen.has(s)), `page looks captured: ${[...seen].join(', ')}`);
    const trees = JSON.stringify(looks);
    check(!/headphones|backpack|mini shop|₹|https?:|guest/i.test(trees), 'no text or links inside the captured pages');
    check(!rows.some((r) => r.type === 'layout_keyframe'), 'no page boxes sent twice');
    const autoDid = u.taps.filter((t) => t === null).length;
    const autoGot = taps.filter((t) => t.startsWith('auto:')).length;
    check(autoDid === autoGot, `other taps auto-captured (${autoDid})`, `stored ${autoGot}`);
  } catch (e) {
    check(false, 'finished the visit', e.message);
  } finally {
    await ctx.close();
  }
}
await browser.close();
await db.end();
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
