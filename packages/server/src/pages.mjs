// One name per page, however an app calls it.
//
// Every framework names screens its own way: ProductActivity (Java/Kotlin), /product/42
// (Flutter), product/:id (Expo Router), product (React Navigation). Without any setup these
// four all become "Product", and 42 is counted as the product. Where an app's names are too
// different, rules say which belong together; they can be changed later and then apply to old
// visits too, because counts are stored under the app's own names.
//
// rules: [{ name: 'Product', match: ['ItemDetail*', 'shop/:category/:product_id'] }]
//   :word  takes one part of the name and counts it as that item
//   *      anything (inside a part), or everything that follows (as the last part)

const ID = /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?=[^\d]*\d)[0-9a-f]{16,64}|(?=.*\d)[0-9A-HJKMNP-TV-Z]{26})$/i;
const parts = (screen) => screen.split('/').filter(Boolean);
const single = (w) => (/ies$/.test(w) ? w.replace(/ies$/, 'y') : /(ss|us)$/.test(w) ? w : w.replace(/s$/, ''));
const snake = (w) => w.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '').toLowerCase();

/** "/products/42/page/3" → { key: "products/:product_id/page/:page", items: { product_id: "42", page: "3" } } */
function automatic(screen) {
  const list = parts(screen), items = {};
  const key = list.map((part, i) => {
    if (!ID.test(part)) return part;
    const before = snake(list[i - 1] ?? ''), name = before === 'page' || before === 'p' ? 'page' : before && !before.startsWith('_') ? `${single(before)}_id` : 'id';
    if (name in items) return ':id';
    items[name] = part;
    return `:${name}`;
  });
  return { key: key.join('/') || '/', items };
}

/** "ProductDetailActivity" → "Product detail", "product/:id" → "Product" */
export function plainName(key) {
  const list = parts(key).filter((p, i, all) => !p.startsWith(':') && !(/^(page|p)$/i.test(p) && all[i + 1]?.startsWith(':')));
  const words = list.map((p) => snake(p.replace(/(Activity|Fragment|Screen|Page|View|Route|Controller)$/, '') || p).replace(/_/g, ' ')).filter(Boolean);
  if (!words.length || (words.length === 1 && words[0] === 'index')) return 'Home';
  const text = words.join(' / ');
  return text[0].toUpperCase() + text.slice(1);
}

const wild = (p) => new RegExp(`^${p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');

export class Pages {
  #rules = [];
  #names = new Map();
  #keys = new Map();
  rules = [];

  constructor(rules = []) {
    this.set(rules);
  }
  set(rules) {
    this.rules = rules;
    this.#names.clear();
    this.#keys.clear();
    this.#rules = rules.flatMap((r) => r.match.map((m) => ({ name: r.name, to: parts(m).join('/') || '/', parts: parts(m).map((p) => (p.startsWith(':') ? { take: p.slice(1) } : p === '*' ? { any: true } : { is: wild(p) })) })));
  }
  #match(list) {
    for (const rule of this.#rules) {
      const items = {}, rest = rule.parts.at(-1)?.any;
      if (rest ? list.length < rule.parts.length - 1 : list.length !== rule.parts.length) continue;
      if (rule.parts.every((p, i) => p.any || (p.take ? ((items[p.take] = list[i]), true) : p.is.test(list[i])))) return { rule, items };
    }
    return null;
  }
  /** What to count a screen under. Ids never become part of it, or every product would be its own page. */
  read(screen) {
    let out = this.#keys.get(screen);
    if (!out) {
      const hit = this.#match(parts(screen));
      out = hit && Object.keys(hit.items).length ? { key: hit.rule.to, items: hit.items } : automatic(screen);
      if (this.#keys.size > 20_000) this.#keys.clear();
      this.#keys.set(screen, out);
    }
    return out;
  }
  /** The name people see, and items a newer rule finds in names counted before it existed. */
  show(key) {
    let out = this.#names.get(key);
    if (!out) {
      const hit = this.#match(parts(key));
      out = { name: hit?.rule.name ?? plainName(key), items: Object.entries(hit?.items ?? {}).filter(([, v]) => !v.startsWith(':')) };
      if (this.#names.size > 20_000) this.#names.clear();
      this.#names.set(key, out);
    }
    return out;
  }
}

/** Checks rules typed by a person. Returns clean rules or throws with what is wrong. */
export function checkRules(rules) {
  if (!Array.isArray(rules) || rules.length > 200) throw new Error('rules must be a list of at most 200');
  return rules.map((r) => {
    const name = String(r?.name ?? '').replace(/[|>\u0000-\u001f]/g, ' ').trim().slice(0, 60), match = (Array.isArray(r?.match) ? r.match : []).map((m) => String(m).trim()).filter(Boolean);
    if (!name) throw new Error('A page needs a name');
    if (!match.length) throw new Error(`"${name}" needs at least one screen`);
    for (const m of match) if (!/^[A-Za-z0-9_.:/*-]{1,128}$/.test(m)) throw new Error(`"${m}" contains characters a screen name cannot have`);
    return { name, match };
  });
}
