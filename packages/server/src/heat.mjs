// Puts taps from all versions of a page onto one drawing of it. A tap is stored by the part it
// hit and where in that part, so it lands on the right button on every phone size.
import { middle } from './count.mjs';

/** Where every part is on the fully unrolled page. */
function spread(look) {
  const at = [];
  look.nodes.forEach((n, i) => {
    const p = n.p < 0 ? { x: 0, y: 0 } : at[n.p];
    at[i] = { x: p.x + n.x, y: p.y + n.y, w: n.w, h: n.h, k: n.k, p: n.p, i };
  });
  return at;
}
const near = (a, b) => Math.abs(a - b) <= 2;
const unit = (v) => Math.min(1, Math.max(0, v));

/** Returns find(node id, x, y) → [part number on the drawing, x, y] or null. looks[0] is the drawing. */
function finder(looks) {
  const [base, ...others] = looks, here = spread(base), ways = new Map(), spreads = new Map();
  /** The same part on the drawing: same id, or same kind and box. */
  const twin = (look, part, id) => {
    if (base.at.has(id)) return here[base.at.get(id)];
    if (part.w >= look.viewport.w - 2 && part.h >= look.viewport.h - 2) return null;
    return here.find((b) => b.k === part.k && near(b.x, part.x) && near(b.y, part.y) && near(b.w, part.w) && near(b.h, part.h)) ?? null;
  };
  /** Not on the drawing (another user's cart, say): use the nearest part around it that is. */
  const around = (id) => {
    const look = others.find((l) => l.at.has(id));
    if (!look) return null;
    if (!spreads.has(look)) spreads.set(look, spread(look));
    const all = spreads.get(look), hit = all[look.at.get(id)];
    for (let p = hit; p; p = all[p.p]) {
      const to = twin(look, p, look.nodes[p.i].id);
      if (to) return to.i === 0 && p !== hit ? null : { to: to.i, hit, from: p };
    }
    return null;
  };
  return (id, x, y) => {
    if (base.at.has(id)) return [base.at.get(id), x, y];
    if (!ways.has(id)) ways.set(id, around(id));
    const way = ways.get(id);
    return way && [way.to, unit((way.hit.x + x * way.hit.w - way.from.x) / (way.from.w || 1)), unit((way.hit.y + y * way.hit.h - way.from.y) / (way.from.h || 1))];
  };
}

/** taps: "<part>|<spot x>|<spot y>|<o: outside buttons>" → count. Points: [part, x, y, taps, outside], x and y in 1/1000. */
export function place(looks, taps) {
  if (!looks.length) return { tree: null, points: [], unplaced: 0 };
  const find = finder(looks), points = new Map();
  let unplaced = 0;
  for (const [k, n] of taps) {
    const [id, x, y, o] = k.split('|'), at = find(id, middle(x), middle(y));
    if (!at) {
      unplaced += n;
      continue;
    }
    const point = [at[0], Math.round(at[1] * 1000), Math.round(at[2] * 1000), n, o ? 1 : 0];
    const key = `${point[0]}|${point[1]}|${point[2]}|${point[4]}`, same = points.get(key);
    if (same) same[3] += n;
    else points.set(key, point);
  }
  return { tree: { viewport: looks[0].viewport, nodes: looks[0].nodes }, points: [...points.values()].filter((p) => p[3] > 0), unplaced };
}

/** taps: tap events with their exact position. Returns [part, x, y] with x and y from 0 to 1. */
export function placeExact(looks, taps) {
  if (!looks.length) return [];
  const find = finder(looks), fine = (v) => Math.round(v * 10_000) / 10_000;
  return taps.flatMap((e) => {
    const at = find(e.node, e.nx, e.ny);
    return at ? [[at[0], fine(at[1]), fine(at[2])]] : [];
  });
}
