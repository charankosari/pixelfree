// Redraws an app page from its layout (boxes, colours, text-shaped bars) and paints taps on it.

/** h('div.card', { title: 'x', onclick }, child, 'text', [more]) */
export function h(tag, props, ...children) {
  const [name, ...classes] = tag.split('.'), e = document.createElement(name || 'div');
  if (classes.length) e.className = classes.join(' ');
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'style') Object.assign(e.style, v);
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...children.flat(3).filter((c) => c !== null && c !== undefined && c !== false));
  return e;
}

const px = (v) => `${v}px`;

/**
 * full: unroll the main scroll area to its whole length (what sits below it, like a tab bar,
 * moves down). Otherwise one screenful, scrolled with scrollTo().
 * photo(part id) → image address or null
 */
export function drawPage(tree, { width, full = false, photo = () => null, label = (id) => id }) {
  const { viewport, nodes } = tree, k = width / viewport.w;
  const size = nodes.map((n) => ({ x: n.x, y: n.y, w: n.w, h: n.h }));
  let main = -1;
  if (full) {
    nodes.forEach((n, i) => {
      if (n.ch > n.h + 1 && (main < 0 || n.w * n.h > nodes[main].w * nodes[main].h)) main = i;
    });
    if (main >= 0) {
      const grow = nodes[main].ch - nodes[main].h;
      for (let i = main; i >= 0; i = nodes[i].p) {
        const bottom = nodes[i].y + nodes[i].h;
        nodes.forEach((n, j) => {
          if (j !== i && n.p === nodes[i].p && n.y >= bottom - 2) size[j].y += grow;
        });
        size[i].h += grow;
      }
    }
  }
  const height = (full ? size[0].h : viewport.h) * k;
  const page = h('div.wire', { style: { width: px(width), height: px(height) } });
  const boxes = [], inner = [], byId = new Map();
  const pictures = nodes.map((n) => (n.k === 'image' && !n.m ? photo(n.id) : null));
  nodes.forEach((n, i) => {
    const s = size[i], d = h('div.n'), st = d.style;
    Object.assign(st, { left: px(s.x * k), top: px(s.y * k), width: px(s.w * k), height: px(s.h * k) });
    if (n.bg) st.background = n.bg;
    if (n.r) st.borderRadius = px(n.r * k);
    if (n.bw) st.boxShadow = `inset 0 0 0 ${Math.max(1, n.bw * k)}px ${n.bc}`;
    if (n.o !== undefined) st.opacity = n.o;
    if (!n.id.startsWith('a:')) d.title = label(n.id);
    const hasLooks = (c) => c.p === i && (c.bg || c.bw || ['icon', 'image', 'text'].includes(c.k));
    if (n.m) d.classList.add('mask');
    else if (n.k === 'image') d.classList.add('img');
    else if (n.k === 'icon') d.classList.add('icon');
    else if (n.k === 'switch' && !n.bg && !nodes.some(hasLooks)) {
      // Painted by the phone itself, so its colours are not known.
      const tall = Math.min(s.h, 22) * k, wide = Math.min(s.w * k, tall * 1.7);
      d.append(h('div.ln', { style: { width: px(wide), height: px(tall), top: px((s.h * k - tall) / 2), left: px((s.w * k - wide) / 2), background: '#c3c8d2' } }));
    } else if (n.k === 'other' && !n.bg && nodes[n.p]?.k !== 'switch') st.background = '#8088981f';
    else if (n.k === 'text') {
      const rows = Math.min(60, Math.max(1, n.ln ?? 1)), row = s.h / rows, bar = Math.min(row * 0.8, (n.fs ?? 14) * 0.62);
      for (let l = 0; l < rows; l++) {
        const w = s.w * (l === rows - 1 ? n.lw ?? (rows > 1 ? 0.6 : 1) : 0.97), left = n.ta === 'c' ? (s.w - w) / 2 : n.ta === 'r' ? s.w - w : 0;
        d.append(h('div.ln', { style: { width: px(w * k), height: px(bar * k), top: px((l * row + (row - bar) / 2) * k), left: px(left * k), background: n.fg ?? '#888', opacity: (n.fw ?? 400) >= 600 ? 0.72 : 0.5 } }));
      }
    }
    if (pictures[i]) d.append(h('img.photo', { src: pictures[i], alt: '' }));
    if (pictures[i] || pictures[n.p]) d.classList.add('bare');
    let holder = d;
    if (n.cw !== undefined) {
      d.classList.add('clip');
      d.append((holder = h('div.in')));
    }
    (n.p < 0 ? page : inner[n.p]).append(d);
    inner[i] = holder;
    const up = n.p < 0 ? { x: 0, y: 0 } : boxes[n.p];
    boxes[i] = { el: d, holder, node: n, x: up.x + s.x * k, y: up.y + s.y * k, w: s.w * k, h: s.h * k };
    byId.set(n.id, boxes[i]);
  });
  return {
    page, height, width, boxes, byId, k,
    frame: h(viewport.w < 600 ? 'div.phone' : 'div.phone.wide', null, page),
    main: main < 0 ? null : boxes[main], seen: main < 0 ? 0 : nodes[main].h * k,
    scrollTo(id, x, y) {
      const b = byId.get(id);
      if (b) b.holder.style.transform = `translate(${-x * k}px,${-y * k}px)`;
    },
  };
}

const RAMP = (() => {
  const c = document.createElement('canvas'), g = c.getContext('2d', { willReadFrequently: true });
  c.width = 256;
  c.height = 1;
  const l = g.createLinearGradient(0, 0, 256, 0);
  ['#fee187', '#feab49', '#fc5b2e', '#d41020', '#800026'].forEach((x, i) => l.addColorStop(i / 4, x));
  g.fillStyle = l;
  g.fillRect(0, 0, 256, 1);
  return g.getImageData(0, 0, 256, 1).data;
})();

/** Averages each value with its neighbours along one direction; running sums, so the radius costs nothing. */
function blur(from, to, lines, length, stepLine, step, r) {
  const share = 1 / (2 * r + 1);
  for (let l = 0; l < lines; l++) {
    const at = l * stepLine;
    let sum = 0;
    for (let i = 0; i < Math.min(r, length); i++) sum += from[at + i * step];
    for (let i = 0; i < length; i++) {
      if (i + r < length) sum += from[at + (i + r) * step];
      if (i - r - 1 >= 0) sum -= from[at + (i - r - 1) * step];
      to[at + i * step] = sum * share;
    }
  }
}

/**
 * points: [{ x, y, n }] in px. Every tap is added into a grid once and the whole grid is then
 * softened, so ten million taps take as long to draw as ten.
 */
export function paintHeat(points, width, height, radius = 11) {
  const S = 2, w = Math.max(1, Math.ceil(width / S)), tall = Math.max(1, Math.ceil(height / S));
  let a = new Float32Array(w * tall), b = new Float32Array(w * tall);
  for (const p of points) {
    const x = Math.min(w - 1, Math.max(0, Math.floor(p.x / S))), y = Math.min(tall - 1, Math.max(0, Math.floor(p.y / S)));
    a[y * w + x] += p.n;
  }
  const r = Math.max(1, Math.round(radius / S / 1.6));
  for (let pass = 0; pass < 3; pass++) {
    blur(a, b, tall, w, w, 1, r);
    blur(b, a, w, tall, 1, w, r);
  }
  let most = 0;
  for (const v of a) if (v > most) most = v;
  const c = h('canvas.heat', { width: w, height: tall, style: { width: px(width), height: px(height) } });
  const g = c.getContext('2d'), img = g.createImageData(w, tall), d = img.data;
  if (most) {
    for (let i = 0; i < a.length; i++) {
      if (a[i] <= 0) continue;
      const v = Math.sqrt(a[i] / most), at = Math.min(255, Math.floor(v * 255)) * 4; // square root: quiet places stay visible beside a very busy one
      d[i * 4] = RAMP[at];
      d[i * 4 + 1] = RAMP[at + 1];
      d[i * 4 + 2] = RAMP[at + 2];
      d[i * 4 + 3] = 225 * Math.min(1, Math.max(0, v - 0.1) * 2.8);
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

/** One dot per tap, sharp on every display. */
export function paintDots(points, width, height) {
  const s = Math.min(3, window.devicePixelRatio || 1), c = h('canvas.heat', { width: Math.ceil(width * s), height: Math.ceil(height * s), style: { width: px(width), height: px(height) } }), g = c.getContext('2d');
  g.scale(s, s);
  g.fillStyle = 'rgba(212,16,32,.55)';
  g.strokeStyle = 'rgba(255,255,255,.85)';
  g.lineWidth = 0.75;
  for (const p of points) {
    g.beginPath();
    g.arc(p.x, p.y, 2.6, 0, 7);
    g.fill();
    g.stroke();
  }
  return c;
}
