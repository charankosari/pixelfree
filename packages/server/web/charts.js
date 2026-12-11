import { h } from './draw.js';

const NS = 'http://www.w3.org/2000/svg';
export function svg(tag, attrs, ...children) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs ?? {})) e.setAttribute(k, v);
  e.append(...children);
  return e;
}
export const num = (n) => Math.round(n).toLocaleString('en');
export const percent = (n, of) => (!of ? '0%' : n && n / of < 0.01 ? '<1%' : `${Math.round((n / of) * 100)}%`);
export function time(ms) {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${num(Math.floor(s / 3600))}h ${Math.floor((s % 3600) / 60)}m`;
}
export const plural = (n, word) => `${num(n)} ${word}${n === 1 ? '' : 's'}`;
export const dayName = (d) => new Date(Date.UTC(+d.slice(0, 4), d.slice(4, 6) - 1, +d.slice(6))).toLocaleDateString('en', { day: 'numeric', month: 'short', timeZone: 'UTC' });

// ── hover text ──
const box = h('div', { id: 'tip', role: 'status', hidden: true });
document.body.append(box);
export function hideTip() {
  box.hidden = true;
}
/** lines: [[value, name, colour?], …] under an optional title */
export function showTip(e, title, lines) {
  box.replaceChildren(...(title ? [h('small', null, title)] : []), ...lines.map(([value, name, colour]) => h('div', null, colour && h('i', { style: { background: colour } }), h('b', null, value), h('span', null, name))));
  box.hidden = false;
  const r = e.clientX === undefined ? e.target.getBoundingClientRect() : { left: e.clientX, top: e.clientY };
  box.style.left = `${Math.max(8, Math.min(innerWidth - box.offsetWidth - 10, r.left + 14))}px`;
  box.style.top = `${Math.max(8, Math.min(innerHeight - box.offsetHeight - 10, r.top + 14))}px`;
}
function tip(node, title, lines) {
  for (const on of ['pointermove', 'focus']) node.addEventListener(on, (e) => showTip(e, title, lines));
  for (const off of ['pointerleave', 'blur']) node.addEventListener(off, hideTip);
  return node;
}

/** rows: [{ label, n, text?, icon?, kind?, onclick?, more: [[value, name], …] }] */
export function bars(rows, empty = 'Nothing in this time.') {
  if (!rows.length) return h('p.muted', null, empty);
  const most = Math.max(1, ...rows.map((r) => r.n));
  return h('div.bars', null, rows.map((r) => {
    const row = h(r.onclick ? 'button.bar' : 'div.bar', { onclick: r.onclick, type: r.onclick && 'button' },
      r.icon, h('span.name', { title: r.label }, r.label), h('span.track', null, h(r.kind ? `i.${r.kind}` : 'i', { style: { width: `${(Math.max(0, r.n) / most) * 100}%` } })), h('b', null, r.text ?? num(r.n)));
    return r.more ? tip(row, r.label, r.more) : row;
  }));
}

/** head: [name, …]; rows: [[cell, …]]. A cell is text or an element. The first column is the name. */
export function table(head, rows, { empty = 'Nothing in this time.', onrow } = {}) {
  if (!rows.length) return h('p.muted', null, empty);
  return h('div.scroll', null, h('table', null, h('thead', null, h('tr', null, head.map((x) => h('th', { scope: 'col' }, x)))),
    h('tbody', null, rows.map((r, i) => h('tr', null, r.map((c, j) => h('td', null, j === 0 && onrow ? h('button.link', { type: 'button', onclick: () => onrow(i) }, c) : c)))))));
}

const nice = (v) => {
  const p = 10 ** Math.floor(Math.log10(Math.max(1, v)));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= v) ?? v;
};
/** series: [{ name, colour, values }], one value per label. */
export function lines(labels, series, width) {
  const H = 210, L = 44, R = 14, T = 12, B = 26, W = Math.max(280, width), top = Math.max(4, nice(Math.max(1, ...series.flatMap((s) => s.values))));
  const x = (i) => (labels.length < 2 ? (L + W - R) / 2 : L + (i / (labels.length - 1)) * (W - L - R)), y = (v) => T + (1 - v / top) * (H - T - B);
  const s = svg('svg', { width: W, height: H, role: 'img', 'aria-label': `${series.map((q) => q.name).join(' and ')} per day` });
  for (const f of [0, 0.5, 1]) s.append(svg('line', { class: 'grid', x1: L, x2: W - R, y1: y(top * f), y2: y(top * f) }), svg('text', { x: L - 8, y: y(top * f) + 4, 'text-anchor': 'end' }, num(top * f)));
  const every = Math.max(1, Math.ceil(labels.length / Math.max(2, Math.floor((W - L) / 80))));
  labels.forEach((l, i) => {
    if ((labels.length - 1 - i) % every === 0) s.append(svg('text', { x: x(i), y: H - 6, 'text-anchor': labels.length > 1 && i === labels.length - 1 ? 'end' : 'middle' }, l));
  });
  for (const q of series) {
    if (labels.length > 1) s.append(svg('path', { d: q.values.map((v, i) => `${i ? 'L' : 'M'}${x(i)},${y(v)}`).join(''), fill: 'none', stroke: q.colour, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    s.append(svg('circle', { class: 'ring', cx: x(labels.length - 1), cy: y(q.values.at(-1)), r: 4.5, fill: q.colour }));
  }
  const cross = svg('line', { class: 'cross', y1: T, y2: H - B, visibility: 'hidden' }), dots = series.map((q) => svg('circle', { class: 'ring', r: 4.5, fill: q.colour, visibility: 'hidden' }));
  s.append(cross, ...dots);
  s.addEventListener('pointermove', (e) => {
    const i = Math.max(0, Math.min(labels.length - 1, Math.round(((e.clientX - s.getBoundingClientRect().left - L) / (W - L - R)) * (labels.length - 1))));
    cross.setAttribute('x1', x(i));
    cross.setAttribute('x2', x(i));
    cross.setAttribute('visibility', 'visible');
    dots.forEach((d, j) => { d.setAttribute('cx', x(i)); d.setAttribute('cy', y(series[j].values[i])); d.setAttribute('visibility', 'visible') });
    showTip(e, labels[i], series.map((q) => [num(q.values[i]), q.name, q.colour]));
  });
  s.addEventListener('pointerleave', () => {
    for (const d of [cross, ...dots]) d.setAttribute('visibility', 'hidden');
    hideTip();
  });
  return s;
}

const OTHER = 'Other pages';
/**
 * One column per page of a visit. Each bar is a page, split into visits that went on and visits
 * that ended there; the bands between show where people went.
 */
export function flowChart(r, width, { steps = 6, onpage }) {
  const total = r.moves.filter((m) => m.step === 1).reduce((n, m) => n + m.n, 0);
  if (!total) return h('p.muted', null, 'No visits in this time.');
  const opened = new Map();
  for (const m of r.moves) opened.set(m.to, (opened.get(m.to) ?? 0) + m.n);
  const pages = [...opened].sort((a, b) => b[1] - a[1]).map(([p]) => p), keep = new Set(pages.length > 8 ? pages.slice(0, 7) : pages), as = (p) => (keep.has(p) ? p : OTHER);
  const shown = Math.min(r.steps, steps, r.moves.reduce((n, m) => Math.max(n, m.step), 1)), H = 270, GAP = 24, BAR = 14, W = Math.max(width, shown * 132), across = shown > 1 ? (W - 124 - BAR) / (shown - 1) : 0, scale = H / total;
  const cols = Array.from({ length: shown }, () => new Map());
  const at = (k, page) => {
    const c = cols[k - 1];
    if (!c.has(page)) c.set(page, { page, k, n: 0, left: 0, to: new Map() });
    return c.get(page);
  };
  for (const m of r.moves) {
    if (m.step > shown) continue;
    at(m.step, as(m.to)).n += m.n;
    if (m.step > 1) {
      const to = at(m.step - 1, as(m.from)).to;
      to.set(as(m.to), (to.get(as(m.to)) ?? 0) + m.n);
    }
  }
  for (const l of r.left) if (l.step <= shown) at(l.step, as(l.page)).left += l.n;
  const order = [...keep, OTHER], rank = (p) => order.indexOf(p), under = svg('g'), over = svg('g');
  let tall = 0;
  cols.forEach((c, i) => {
    let y = 30;
    over.append(svg('text', { class: 'head', x: i * across, y: 12 }, i ? `Page ${i + 1}` : 'First page'));
    for (const n of [...c.values()].sort((a, b) => rank(a.page) - rank(b.page))) {
      Object.assign(n, { x: i * across, y, h: Math.max(3, n.n * scale), out: y, in: y });
      y += n.h + GAP;
      tall = Math.max(tall, y);
    }
  });
  cols.forEach((c, i) => {
    for (const n of c.values()) {
      const ended = Math.min(n.h, (n.left / (n.n || 1)) * n.h), g = svg('g', { class: 'node', tabindex: 0, role: 'button', 'aria-label': `${n.page}, page ${n.k}: ${plural(n.n, 'visit')}, ${num(n.left)} ended here` }), bands = [];
      g.append(svg('rect', { class: 'hit', x: n.x - 5, y: n.y - 6, width: 120, height: Math.max(24, n.h + 12) }));
      if (n.h - ended > 0.5) g.append(svg('rect', { class: 'go', x: n.x, y: n.y, width: BAR, height: Math.max(1, n.h - ended - (n.left ? 2 : 0)), rx: 2 }));
      if (n.left > 0) g.append(svg('rect', { class: 'end', x: n.x, y: n.y + n.h - ended, width: BAR, height: Math.max(2, ended), rx: 2 }));
      g.append(svg('text', { x: n.x + BAR + 7, y: n.y + Math.max(11, Math.min(n.h / 2 + 4, 40)) }, `${n.page} ${num(n.n)}`));
      for (const [page, count] of [...n.to].sort((a, b) => rank(a[0]) - rank(b[0]))) {
        const to = cols[i + 1].get(page), thick = Math.max(1, count * scale), x1 = n.x + BAR, x2 = to.x, mid = (x1 + x2) / 2, a = n.out, b = to.in;
        n.out += count * scale;
        to.in += count * scale;
        const band = svg('path', { class: 'band', d: `M${x1},${a}C${mid},${a} ${mid},${b} ${x2},${b}L${x2},${b + thick}C${mid},${b + thick} ${mid},${a + thick} ${x1},${a + thick}Z` });
        tip(band, `${n.page} to ${page}`, [[num(count), 'visits'], [percent(count, n.n), `of those on ${n.page}`]]);
        bands.push(band);
        under.append(band);
      }
      tip(g, `${n.page}, page ${n.k} of the visit`, [[num(n.n), 'visits'], [num(n.left), `ended here (${percent(n.left, n.n)})`]]);
      const light = (on) => bands.forEach((b) => b.classList.toggle('on', on));
      for (const t of ['pointerenter', 'focus']) g.addEventListener(t, () => light(true));
      for (const t of ['pointerleave', 'blur']) g.addEventListener(t, () => light(false));
      if (n.page !== OTHER) {
        g.addEventListener('click', () => onpage(n.page));
        g.addEventListener('keydown', (e) => { if (e.key === 'Enter') onpage(n.page) });
      }
      over.append(g);
    }
  });
  return h('div.scroll', null, svg('svg', { class: 'flow', width: W, height: tall, role: 'group', 'aria-label': 'Pages opened, step by step' }, under, over));
}
