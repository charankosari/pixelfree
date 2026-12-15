import { bars, dayName, flowChart, hideTip, lines, num, percent, plural, table, time } from './charts.js';
import { drawPage, h, paintDots, paintHeat } from './draw.js';

const $ = (id) => document.getElementById(id);
async function api(path, body) {
  const r = await fetch(`/dashboard/api/${path}`, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const value = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(value.error ?? `The server answered ${r.status}`);
  return value;
}
const q = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));

// ── names ──
let about;
const PLATFORM = { ios: 'iPhone', android: 'Android', web: 'Web', other: 'Other' };
const sentence = (s) => s.replace(/_/g, ' ').trim().replace(/^./, (c) => c.toUpperCase());
/** "product_id" → "Product", unless it was given a name in Page names. */
const kindName = (what) => about.settings.items[what]?.name ?? sentence(what.replace(/_id$/, ''));
const known = (what, value) => about.catalog[what]?.[value];
const itemName = (what, value) => known(what, value)?.name ?? value;
const photoOf = (what, value) => (known(what, value)?.photo ? `/dashboard/photo/${known(what, value).photo}` : null);
const pic = (what, value) => { const p = photoOf(what, value); return p && h('img.pic', { src: p, alt: '', loading: 'lazy' }) };
/** "product_card_p3" names the product, "tab_cart" is the tab "Cart". */
function partItem(id) {
  for (const what in about.catalog) for (let at = id.length; (at = id.lastIndexOf('_', at - 1)) > 0;) if (known(what, id.slice(at + 1))) return [what, id.slice(at + 1), id.slice(0, at)];
  return null;
}
function partName(id) {
  if (id.startsWith('auto:')) return 'Outside buttons';
  const item = partItem(id);
  return item ? `${itemName(item[0], item[1])} (${sentence(item[2]).toLowerCase()})` : sentence(id);
}
/** Photos come from your own catalog: the app only ever sends ids. on: the items that were on screen. */
const photos = (on = {}) => (id) => {
  const item = partItem(id);
  if (item) return photoOf(item[0], item[1]);
  for (const [what, value] of Object.entries(on)) if (id === `${what.replace(/_id$/, '')}_image`) return photoOf(what, value);
  return null;
};

// ── what is being looked at ──
const VIEWS = { overview, pages, items, flow, funnel, heatmap, performance: speed, visits, names };
const TITLES = { overview: 'Overview', pages: 'Pages', items: 'Products and items', flow: 'User flow', funnel: 'Funnel', heatmap: 'Touch heatmap', performance: 'Performance', visits: 'Visits', names: 'Page names' };
const at = { view: 'overview', days: 7, page: null, item: null, device: 'phone', layer: 'all', user: null, visit: null, steps: null };
const report = () => api(`report?days=${at.days}`);
let stopPlaying = () => {};

/** Opens a view. What it shows is part of the address, so Back and reload work. */
function go(view, change = {}) {
  Object.assign(at, change, { view });
  const { view: _, ...rest } = at;
  history.pushState(null, '', `#${view}?${q(rest)}`);
  void show();
}
function readAddress() {
  const [view, rest] = location.hash.slice(1).split('?'), p = new URLSearchParams(rest);
  at.view = VIEWS[view] ? view : 'overview';
  for (const k of ['page', 'item', 'user', 'visit', 'steps']) at[k] = p.get(k);
  at.days = [1, 7, 30, 90].includes(Number(p.get('days'))) ? Number(p.get('days')) : 7;
  at.device = p.get('device') === 'wide' ? 'wide' : 'phone';
  at.layer = ['all', 'outside', 'exact', 'depth'].includes(p.get('layer')) ? p.get('layer') : 'all';
}
let turn = 0;
async function show(quiet = false) {
  const mine = ++turn, view = $('view');
  stopPlaying();
  if (!quiet) view.classList.add('busy');
  $('nav').replaceChildren(...Object.keys(VIEWS).map((v) => h('button', { type: 'button', 'aria-current': v === at.view && 'page', onclick: () => go(v, { visit: null, user: null }) }, TITLES[v])));
  try {
    const made = await VIEWS[at.view]();
    if (mine !== turn) return; // something else was opened meanwhile
    hideTip();
    const y = scrollY;
    view.replaceChildren(...[made].flat().filter(Boolean));
    if (quiet) scrollTo(0, y);
  } catch (e) {
    if (mine === turn && !quiet) view.replaceChildren(h('p.error', null, `Could not load this: ${e.message}`));
  }
  if (mine === turn) view.classList.remove('busy');
}

const card = (title, more, ...children) => h('section.card', null, h('header', null, h('h2', null, title), more), ...children);
const seg = (options, now, pick) => h('div.seg', { role: 'group' }, options.map(([v, label]) => h('button', { type: 'button', 'aria-pressed': String(v === now), onclick: () => pick(v) }, label)));
const daysRow = (...more) => h('div.row', null, seg([[1, 'Today'], [7, '7 days'], [30, '30 days'], [90, '90 days']], at.days, (days) => go(at.view, { days })), ...more);
const download = (what) => h('a.button', { href: `/dashboard/api/export?${q({ what, days: at.days })}`, download: '' }, 'Download CSV');
const pagePicker = (r, pick) => h('select', { 'aria-label': 'Page', onchange: (e) => pick(e.target.value) }, r.pages.map((p) => h('option', { value: p.name, selected: p.name === at.page }, `${p.name} (${plural(p.views, 'view')})`)));
const pathSteps = (names) => h('div.steps', null, names.flatMap((p, i) => [i ? h('i', { 'aria-hidden': 'true' }, '→') : null, h('span', null, p)]));
const width = () => Math.min(1120, document.documentElement.clientWidth - 40);

// ── overview ──
async function overview() {
  const r = await report(), t = r.totals, top = r.pages.slice(0, 5);
  if (!t.visits) return [daysRow(), card('Nothing here yet', null, h('p.muted', null, 'Open the app and look around. It sends what happened once a minute.'))];
  const heats = await Promise.all(top.slice(0, 5).map((p) => api(`heat?${q({ page: p.name })}`)));
  const change = (now, was) => (!was || now > was * 10 || at.days === 90 ? null : h(now >= was ? 'small.up' : 'small.down', null, `${now >= was ? '▲' : '▼'} ${percent(Math.abs(now - was), was)} from the ${at.days === 1 ? 'day' : `${at.days} days`} before`));
  const stat = (value, label, extra, hero) => h(hero ? 'div.stat.hero' : 'div.stat', null, h('b', null, value), h('span', null, label), extra);
  const what = mainItem(r);
  return [
    daysRow(h('span.gap'), download('days')),
    h('section.card.stats', null,
      stat(num(t.visits), 'Visits', change(t.visits, r.before.visits), true), stat(num(t.users), 'Users'), stat(num(t.fresh), 'New users'),
      stat(time(t.ms / t.visits), 'Average visit', r.before.visits && t.visits <= r.before.visits * 10 ? change(t.ms / t.visits, r.before.ms / r.before.visits) : null), stat(num(t.taps), 'Taps')),
    at.days > 1 && card('Visits and users per day', null,
      h('div.legend', null, h('span', null, h('i', { style: { background: 'var(--blue)' } }), 'Visits'), h('span', null, h('i', { style: { background: 'var(--orange)' } }), 'Users')),
      lines(r.series.map((d) => dayName(d.day)), [{ name: 'Visits', colour: 'var(--blue)', values: r.series.map((d) => d.visits) }, { name: 'Users', colour: 'var(--orange)', values: r.series.map((d) => d.users) }], width() - 40)),
    h('div.grid', null,
      card('Most visited pages', h('button.link', { type: 'button', onclick: () => go('pages', { page: null }) }, 'All pages'),
        bars(r.pages.slice(0, 8).map((p) => ({ label: p.name, n: p.views, onclick: () => go('pages', { page: p.name }), more: [[num(p.views), 'views'], [num(p.users), 'users'], [time(p.ms / Math.max(1, p.views)), 'per view']] })))),
      what && card(`Most viewed: ${kindName(what).toLowerCase()}`, h('button.link', { type: 'button', onclick: () => go('items', { item: what }) }, 'See all'),
        bars(r.items[what].rows.slice(0, 6).map((i) => ({ label: itemName(what, i.value), icon: pic(what, i.value), n: i.viewed, more: [[num(i.viewed), 'views'], [num(i.users), 'users'], [time(i.ms), 'spent on it']] }))))),
    card('The way most users go', h('button.link', { type: 'button', onclick: () => go('flow') }, 'User flow'), pathList(r, 5)),
    card('Where users tap, all together', h('button.link', { type: 'button', onclick: () => go('heatmap') }, 'Touch heatmap'),
      h('div.minis', null, top.map((p, i) => heats[i].tree && h('button', { type: 'button', onclick: () => go('heatmap', { page: p.name }), 'aria-label': `Heatmap of ${p.name}` }, miniHeat(heats[i], r), h('b', null, p.name), h('small', null, plural(p.taps, 'tap')))))),
  ];
}
const shownItems = (r) => Object.keys(r.items).filter((k) => !r.items[k].hidden && (r.items[k].total > 1 || r.items[k].label)).sort((a, b) => Object.keys(about.catalog).includes(b) - Object.keys(about.catalog).includes(a) || r.items[b].rows.reduce((n, i) => n + i.viewed, 0) - r.items[a].rows.reduce((n, i) => n + i.viewed, 0));
const mainItem = (r) => shownItems(r).find((k) => r.items[k].rows.some((i) => i.viewed));
/** All products share one page, so it is drawn with the one viewed most. */
const usualItems = (r) => Object.fromEntries(Object.entries(r.items).map(([k, i]) => [k, i.rows[0]?.value]));
function pathList(r, max) {
  const visits = r.totals.visits;
  return h('div', null, r.paths.slice(0, max).map((p) => h('div.path', null, pathSteps(p.pages), h('b', null, num(p.n), h('small', null, `${percent(p.n, visits)} of visits`)))));
}
const spots = (page, points) => points.map(([i, x, y, n]) => { const b = page.boxes[i]; return { x: b.x + (x / 1000) * b.w, y: b.y + (y / 1000) * b.h, n } });
function miniHeat(d, r) {
  const p = drawPage(d.tree, { width: 190, full: true, photo: photos(usualItems(r)), label: partName });
  p.page.append(paintHeat(spots(p, d.points), 190, p.height, 8));
  p.frame.classList.add('mini');
  return p.frame;
}

// ── pages ──
async function pages() {
  const r = await report();
  const all = card('All pages', null, table(['Page', 'Users', 'Views', 'Time per view', 'Started here', 'Ended here', 'Taps'],
    r.pages.map((p) => [p.name, num(p.users), num(p.views), time(p.ms / Math.max(1, p.views)), num(p.first), `${num(p.left)} (${percent(p.left, p.opened)})`, num(p.taps)]), { onrow: (i) => go('pages', { page: r.pages[i].name }) }),
    h('p.muted', { style: { margin: '14px 0 0' } }, 'The share in “Ended here” is how often the visit stopped after opening this page. A visit still going on counts for the page it is on now.'));
  const p = r.pages.find((x) => x.name === at.page);
  return [daysRow(h('span.gap'), !p && download('pages'), p && h('button', { type: 'button', onclick: () => go('pages', { page: null }) }, 'All pages'), p && pagePicker(r, (page) => go('pages', { page }))), ...(p ? onePage(r, p) : [all])];
}
function beforeAfter(r, page) {
  const from = new Map(), to = new Map(), add = (m, k, n) => m.set(k, (m.get(k) ?? 0) + n), opened = r.pages.find((p) => p.name === page)?.opened ?? 0;
  let left = 0;
  for (const m of r.moves) {
    if (m.to === page) add(from, m.from ?? '', m.n);
    if (m.from === page) add(to, m.to, m.n);
  }
  for (const l of r.left) if (l.page === page) left += l.n;
  const rows = (m, first) => [...m].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, n]) => ({ label: k || first, n, text: percent(n, opened), more: [[num(n), 'times']], onclick: k ? () => go(at.view, { page: k }) : null }));
  return [
    card(`Before ${page}`, null, bars(rows(from, 'Start of the visit'))),
    card(`After ${page}`, null, bars([...rows(to), ...(left > 0 ? [{ label: 'Ended the visit', n: left, kind: 'end', text: percent(left, opened), more: [[num(left), 'times']] }] : [])])),
  ];
}
function onePage(r, p) {
  const taps = r.taps.filter((t) => t.page === p.name), total = p.taps;
  return [
    h('section.card.stats', null, ...[[num(p.views), 'Views'], [num(p.users), 'Users'], [time(p.ms / Math.max(1, p.views)), 'Time per view'], [num(p.first), 'Visits started here'], [num(p.left), 'Visits ended here']].map(([v, l], i) => h(i ? 'div.stat' : 'div.stat.hero', null, h('b', null, v), h('span', null, l)))),
    h('div.grid', null, ...beforeAfter(r, p.name)),
    card('Tapped here', h('div.row', { style: { margin: 0 } }, download('buttons'), h('button.link', { type: 'button', onclick: () => go('heatmap', { page: p.name }) }, 'Touch heatmap')), bars(taps.slice(0, 12).map((t) => ({ label: partName(t.target), n: t.n, more: [[num(t.n), 'taps'], [percent(t.n, total), 'of taps on this page']] })), 'No taps in this time.')),
    h('p.muted', null, `Counted from these screens of the app: `, p.screens.slice(0, 12).flatMap((s) => [h('code', null, s), ' ']), p.screens.length > 12 && `and ${p.screens.length - 12} more`, '. ', h('button.link', { type: 'button', style: { textDecoration: 'underline' }, onclick: () => go('names') }, 'Change page names')),
  ];
}

// ── items ──
async function items() {
  const r = await report(), kinds = shownItems(r), what = kinds.includes(at.item) ? at.item : kinds[0];
  if (!what) return [daysRow(), card('No items yet', null, h('p.muted', null, 'Items appear by themselves when a screen name contains an id, like ', h('code', null, '/product/42'), ', or when the app tracks an event like ', h('code', null, "track('product_viewed', { product_id: '42' })"), '.'))];
  const d = r.items[what], extra = [...new Set(d.rows.flatMap((i) => Object.keys(i.events)))].slice(0, 4), viewed = d.rows.some((i) => i.viewed);
  return [
    daysRow(h('span.gap'), seg(kinds.slice(0, 8).map((k) => [k, kindName(k)]), what, (item) => go('items', { item })), download('items')),
    card(`${kindName(what)}: who looked at what`, null,
      table([kindName(what), ...(viewed ? ['Users', 'Views', 'Time spent', 'Time per view'] : []), ...extra.map(sentence)],
        d.rows.slice(0, 100).map((i) => [h('div.item', null, pic(what, i.value), h('span', null, itemName(what, i.value))), ...(viewed ? [num(i.users), num(i.viewed), time(i.ms), time(i.ms / Math.max(1, i.viewed))] : []), ...extra.map((e) => num(i.events[e] ?? 0))])),
      d.total > 100 && h('p.muted', { style: { margin: '14px 0 0' } }, `The 100 most viewed of ${num(d.total)}.`)),
  ];
}

// ── flow ──
async function flow() {
  const r = await report(), page = r.pages.some((p) => p.name === at.page) ? at.page : r.pages[0]?.name;
  const exits = r.pages.filter((p) => p.left > 0).sort((a, b) => b.left - a.left).slice(0, 8);
  at.page = page ?? null;
  return [
    daysRow(),
    card('Pages opened, step by step', null,
      h('div.legend', null, h('span', null, h('i.box', { style: { background: 'var(--blue)' } }), 'Went on to another page'), h('span', null, h('i.box', { style: { background: 'var(--orange)' } }), 'Visit ended here')),
      flowChart(r, width() - 40, { onpage: (p) => go('flow', { page: p }) })),
    h('div.grid', null,
      card(`The way most users go, first ${r.pathLength} pages`, null, pathList(r, 10)),
      card('Where visits end', null, bars(exits.map((p) => ({ label: p.name, n: p.left, kind: 'end', onclick: () => go('flow', { page: p.name }), more: [[num(p.left), 'visits ended here'], [percent(p.left, p.opened), 'of the times it was opened']] }))))),
    page && h('div.row', { style: { marginTop: '26px' } }, h('h2', { style: { margin: 0 } }, 'Around one page'), pagePicker(r, (p) => go('flow', { page: p }))),
    page && h('div.grid', null, ...beforeAfter(r, page)),
  ];
}

// ── funnel ──
const stepName = (s) => (s.kind === 'event' ? sentence(s.name) : s.name);
function readSteps() {
  try {
    const steps = JSON.parse(at.steps);
    if (Array.isArray(steps) && steps.length >= 2 && steps.length <= 8 && steps.every((s) => ['page', 'event'].includes(s?.kind) && s.name && typeof s.name === 'string')) return steps;
  } catch { /* an address typed by hand */ }
  return null;
}
async function funnel() {
  const r = await report();
  // To begin with: the way most users go, each page once.
  const ways = r.paths.map((p) => [...new Set(p.pages)].slice(0, 4)), usual = ways.find((w) => w.length > 2) ?? ways.find((w) => w.length > 1);
  const steps = readSteps() ?? usual?.map((name) => ({ kind: 'page', name }));
  if (!steps) return [daysRow(), card('Nothing to show yet', null, h('p.muted', null, 'A funnel needs visits that opened at least two pages.'))];
  const f = await api(`funnel?${new URLSearchParams([['days', at.days], ...steps.map((s) => ['step', `${s.kind}:${s.name}`])])}`);
  const set = (next) => go('funnel', { steps: JSON.stringify(next) });
  const option = (kind, name, now) => h('option', { value: `${kind}:${name}`, selected: now.kind === kind && now.name === name }, kind === 'event' ? sentence(name) : name);
  const pagesSeen = r.pages.map((p) => p.name), events = r.events.map(([name]) => name);
  const picker = (s, i) => {
    const names = (kind, list) => [...new Set(s.kind === kind ? [...list, s.name] : list)].map((n) => option(kind, n, s));
    return h('div.step', null, h('b', null, i + 1),
      h('select', { 'aria-label': `Step ${i + 1}`, onchange: (e) => { const at = e.target.value.indexOf(':'); set(steps.map((x, j) => (j === i ? { kind: e.target.value.slice(0, at), name: e.target.value.slice(at + 1) } : x))) } },
        h('optgroup', { label: 'Pages' }, names('page', pagesSeen)), (events.length > 0 || s.kind === 'event') && h('optgroup', { label: 'Events' }, names('event', events))),
      h('button', { type: 'button', disabled: steps.length <= 2, 'aria-label': `Remove step ${i + 1}`, onclick: () => set(steps.filter((_, j) => j !== i)) }, 'Remove'));
  };
  const [first] = f.steps, last = f.steps.at(-1);
  const lost = f.steps.slice(0, -1).map((s, i) => [`${stepName(s)} → ${stepName(f.steps[i + 1])}`, num(s.visits - f.steps[i + 1].visits), percent(s.visits - f.steps[i + 1].visits, s.visits), s.ended.map((e) => `${e.page} (${num(e.n)})`).join(', ') || '–']);
  return [
    daysRow(),
    card('Steps', null, steps.map(picker), h('div.row', { style: { margin: '12px 0 0' } },
      h('button', { type: 'button', disabled: steps.length >= 8, onclick: () => set([...steps, { kind: 'page', name: pagesSeen.find((p) => !steps.some((s) => s.kind === 'page' && s.name === p)) ?? pagesSeen[0] ?? steps[0].name }]) }, 'Add a step'))),
    card(first.users ? `${percent(last.users, first.users)} of users got from ${stepName(first)} to ${stepName(last)}` : `Nobody reached ${stepName(first)} in this time`, null,
      bars(f.steps.map((s, i) => ({ label: `${i + 1}. ${stepName(s)}`, n: s.users, text: `${num(s.users)} (${percent(s.users, first.users)})`, more: [[num(s.users), 'users'], [num(s.visits), 'visits'], ...(i ? [[percent(s.users, f.steps[i - 1].users), 'of the step before']] : [])] })))),
    card('Where they are lost', null, table(['Between', 'Visits lost', 'Share', 'Last page of those visits'], lost)),
    h('p.muted', null, `The steps count when they happen in this order within one visit, with anything in between. `, f.cut ? `From the latest ${num(f.visits)} visits.` : `From ${plural(f.visits, 'visit')}.`, f.days < at.days && ` Single visits are kept for ${about.keepDays} days, so this covers ${plural(f.days, 'day')}.`),
  ];
}

// ── performance ──
const quick = (ms) => (ms === null ? '–' : ms < 1000 ? `${num(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
const share = (n, of) => (!n ? '0%' : n / of < 0.001 ? '<0.1%' : `${((n / of) * 100).toFixed(1)}%`);
async function speed() {
  const p = await api(`performance?days=${at.days}`), { cold, warm } = p.starts, failed = p.requests.reduce((n, r) => n + r.failed, 0), asked = p.requests.reduce((n, r) => n + r.n, 0);
  if (!cold.n && !warm.n && !asked && !p.frames.length && !p.errors.length) return [daysRow(), card('Nothing here yet', null, h('p.muted', null, 'Speed and errors are only sent by users who agreed to share diagnostics. Network calls also need the hosts to be listed in the app, as ', h('code', null, 'networkHosts'), '.'))];
  const stat = (value, label, extra) => h('div.stat', null, h('b', null, value), h('span', null, label), extra && h('small', null, extra));
  return [
    daysRow(),
    h('section.card.stats.even', null,
      stat(quick(cold.half), 'Usual app start', cold.n > 0 && `Slowest 5%: over ${quick(cold.slowest)}`),
      stat(quick(warm.half), 'Usual return to the app', warm.n > 0 && `Slowest 5%: over ${quick(warm.slowest)}`),
      stat(asked ? share(failed, asked) : '–', 'Network calls that failed', asked > 0 && `${num(failed)} of ${num(asked)}`),
      stat(num(p.errors.reduce((n, e) => n + e.n, 0)), 'Errors in the app')),
    card('Network calls', null, table(['Call', 'Times', 'Usual time', 'Slowest 5%', 'Failed', 'Refused'],
      p.requests.map((r) => [h('span', null, `${r.method} ${r.route} `, h('small', null, r.host)), num(r.n), quick(r.half), quick(r.slowest), share(r.failed, r.n), share(r.refused, r.n)]), { empty: 'No network calls in this time. The app lists the hosts to measure as networkHosts.' }),
      p.requests.length > 0 && h('p.muted', { style: { margin: '14px 0 0' } }, 'Failed: no answer, or the server had an error (5xx). Refused: the server said no (4xx), for example not signed in.')),
    h('div.grid', null,
      card('Pages that do not move smoothly', null, table(['Page', 'Slow frames', 'Frozen frames'], p.frames.slice(0, 12).map((f) => [f.page, share(f.slow, f.all), num(f.frozen)]), { empty: 'No frames measured. React Native apps do not send them.' })),
      card('Errors', null, bars(p.errors.slice(0, 12).map((e) => ({ label: e.type, n: e.n, kind: 'end' })), 'No errors in this time.'))),
    h('p.muted', null, 'Times are rounded to about 5%. Only users who agreed to share diagnostics are counted.'),
  ];
}

// ── heatmap ──
async function heatmap() {
  const r = await api('report?days=90');
  if (!r.pages.some((p) => p.name === at.page)) at.page = r.pages[0]?.name ?? null;
  if (!at.page) return card('Nothing here yet', null, h('p.muted', null, 'Taps appear here once someone has used the app.'));
  let d = await api(`heat?${q({ page: at.page, device: at.device })}`);
  if (!d.tree && d.devices.length) d = await api(`heat?${q({ page: at.page, device: (at.device = d.devices[0]) })}`);
  const controls = h('div.row', null, pagePicker(r, (page) => go('heatmap', { page })),
    seg([['all', 'All taps'], ['outside', 'Outside buttons'], ['exact', 'Exact taps'], ['depth', 'Scroll depth']], at.layer, (layer) => go('heatmap', { layer })),
    d.devices.length > 1 && seg([['phone', 'Phone'], ['wide', 'Computer']], at.device, (device) => go('heatmap', { device })));
  if (!d.tree) return [controls, card('No layout of this page yet', null, h('p.muted', null, 'Layouts are only sent by users who agreed to share them.'))];

  const total = d.points.reduce((n, p) => n + p[3], 0) + d.unplaced, outside = d.points.reduce((n, p) => n + (p[4] ? p[3] : 0), 0), usual = usualItems(r);
  const w = d.tree.viewport.w < 600 ? 350 : Math.min(680, width() - 20), p = drawPage(d.tree, { width: w, full: true, photo: photos(usual), label: partName });
  const side = [], started = performance.now();
  const targets = new Map(); // taps per named part, from the counts themselves
  for (const [i, , , n, out] of d.points) {
    let b = p.boxes[i].node;
    while (!out && b.id.startsWith('a:') && b.p >= 0) b = p.boxes[b.p].node;
    const k = out || b.id.startsWith('a:') ? 'auto:' : b.id;
    targets.set(k, (targets.get(k) ?? 0) + n);
  }
  const ranked = [...targets].sort((a, b) => b[1] - a[1]);

  if (at.layer === 'depth') side.push(...depth(p, d));
  else if (at.layer === 'exact') {
    const e = await api(`exact?${q({ page: at.page, device: at.device })}`);
    p.page.append(paintDots(e.points.map(([i, x, y]) => ({ x: p.boxes[i].x + x * p.boxes[i].w, y: p.boxes[i].y + y * p.boxes[i].h })), w, p.height));
    side.push(h('h2', null, `${plural(e.points.length, 'single tap')}`), h('p.muted', null, `Each dot is one tap, exactly where the finger was. From the latest ${plural(e.visits, 'visit')} to this page, read from cold storage.`));
  } else {
    const points = spots(p, at.layer === 'outside' ? d.points.filter((x) => x[4]) : d.points);
    p.page.append(paintHeat(points, w, p.height));
    const took = performance.now() - started;
    side.push(h('h2', null, at.layer === 'outside' ? `${plural(outside, 'tap')} outside buttons, ${percent(outside, total)} of all` : `${plural(total, 'tap')} by all users together`),
      h('div.row', null, h('small', null, 'Fewer taps'), h('div.ramp'), h('small', null, 'More taps')));
    if (at.layer === 'outside') side.push(h('p.muted', null, 'People tap here although nothing happens. Many taps on one spot often mean it looks like a button.'));
    else for (const [id, n] of ranked.filter(([id]) => p.byId.has(id)).slice(0, 6)) {
      const b = p.byId.get(id);
      p.page.append(h('span.badge', { style: { left: `${Math.min(w - 4, b.x + b.w + 4)}px`, top: `${Math.max(0, b.y - 7)}px` } }, num(n)));
    }
    if (took > 100) console.info(`Drew ${num(total)} taps in ${took.toFixed(0)} ms`);
  }
  if (at.layer === 'all' || at.layer === 'exact') {
    // From the counts, not the drawing: a product card may not be on the version that is drawn.
    const taps = r.taps.filter((t) => t.page === at.page), counted = r.pages.find((x) => x.name === at.page).taps;
    side.push(h('h3', { style: { marginTop: '16px' } }, 'Most tapped, last 90 days'), bars(taps.slice(0, 12).map((t) => ({ label: partName(t.target), n: t.n, more: [[num(t.n), 'taps'], [percent(t.n, counted), 'of this page']] }))));
    if (d.unplaced) side.push(h('p.muted', { style: { marginTop: '12px' } }, `${plural(d.unplaced, 'tap')} on things that are not in this version of the page: counted, but not drawn.`));
  }
  const mixed = Object.keys(usual).find((k) => k.replace(/_id$/, '').toLowerCase() === at.page.toLowerCase());
  if (mixed && known(mixed, usual[mixed])) side.push(h('p.muted', { style: { marginTop: '12px' } }, `Every ${kindName(mixed).toLowerCase()} uses this page, so it is drawn with the one viewed most: ${itemName(mixed, usual[mixed])}.`));
  if (at.layer !== 'depth') side.push(h('p.muted', { style: { marginTop: '12px' } }, 'Every phone size is combined: a tap is kept by the button it hit and where on that button. The heatmap covers all time.'));
  return [controls, h('div.split', null, p.frame, h('section.card', null, side))];
}
function depth(p, d) {
  const views = d.reach.reduce((n, r) => n + r[1], 0), past = (y) => d.reach.reduce((n, r) => (r[0] >= y ? n + r[1] : n), 0) / (views || 1), title = h('h2', null, 'How far people scroll');
  if (!views || !p.main) return [title, h('p.muted', null, views ? 'This page fits on one screen, so there is nothing to scroll.' : 'No views of this page yet.')];
  const bottom = p.main.y + p.main.h, start = p.main.y + p.seen, step = 40 * p.k;
  let shown = 1, last = -99;
  for (let y = start, i = 0; y < bottom - 1; y += step, i++) {
    const f = past(i * 40 + 1);
    p.page.append(h('div.shade', { style: { top: `${Math.round(y)}px`, height: `${Math.round(Math.min(y + step, bottom)) - Math.round(y)}px`, opacity: (1 - f) * 0.62 } }));
    if ([0.9, 0.75, 0.5, 0.25, 0.1].some((m) => shown >= m && f < m) && y - last > 30 && y < bottom - 60) {
      p.page.append(h('div.depth', { style: { top: `${y}px` } }, h('span', null, `${percent(f, 1)} scrolled past here`)));
      last = y;
    }
    shown = f;
  }
  const marks = [0, 0.25, 0.5, 0.75, 1].map((m) => [m, m ? past(Math.max(1, Math.floor(((bottom - start) * m) / p.k / 40) * 40)) : 1]);
  return [title, bars(marks.map(([m, f]) => ({ label: m === 0 ? 'Opened the page' : m === 1 ? 'Reached the end' : `Scrolled ${m * 100}% of the way`, n: f * views, text: percent(f, 1), more: [[num(f * views), 'views']] }))), h('p.muted', { style: { marginTop: '12px' } }, `From ${plural(views, 'view')}. The darker a part, the fewer people saw it.`)];
}

// ── visits ──
async function visits() {
  if (at.visit) return oneVisit(await api(`visit?id=${at.visit}`));
  const person = at.user && (await api(`user?id=${at.user}`)), list = person ? person.list : await api('visits');
  const rows = h('div', null, list.map((v) => visitRow(v, !person)));
  const more = !person && list.length === 60 && h('button', { type: 'button', style: { marginTop: '12px' }, onclick: async (e) => {
    const next = await api(`visits?before=${list.at(-1).start}`);
    list.push(...next);
    rows.append(...next.map((v) => visitRow(v, true)));
    if (next.length < 60) e.target.remove();
  } }, 'Show older visits');
  return [
    person && h('div.row', null, h('button', { type: 'button', onclick: () => go('visits', { user: null }) }, 'All visits'), h('button.danger', { type: 'button', onclick: async (e) => {
      if (!confirm(`Delete everything about ${userName(person.id)}? This removes ${plural(person.visits, 'visit')} and every tap in them, and cannot be undone. Daily totals stay.`)) return;
      e.target.disabled = true;
      try {
        await api('erase', { id: person.id });
        go('visits', { user: null, visit: null });
      } catch (problem) {
        e.target.disabled = false;
        alert(`Could not delete this user: ${problem.message}`);
      }
    } }, 'Delete this user’s data')),
    person && h('section.card.stats', null, ...[[num(person.visits), 'Visits by this user'], [time(person.ms), 'Time in the app'], [new Date(person.first).toLocaleDateString('en', { dateStyle: 'medium' }), 'First visit'], [PLATFORM[person.platform] ?? person.platform, 'Device']].map(([v, l], i) => h(i ? 'div.stat' : 'div.stat.hero', null, h('b', null, v), h('span', null, l)))),
    card(person ? 'Visits' : 'Latest visits', null, list.length ? rows : h('p.muted', null, 'No visits yet.'), more),
    h('p.muted', null, `Users are anonymous: the app makes up a random number, so there is no name, email or phone id here. Single visits are kept for ${about.keepDays} days.`),
  ];
}
const userName = (id) => `User ${id.slice(0, 6)}`;
const visitRow = (v, withUser) => h('div.visit', null,
  h('div', null, h('b', null, new Date(v.start).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' })),
    withUser && h('button.link', { type: 'button', style: { textDecoration: 'underline' }, onclick: () => go('visits', { user: v.user }) }, userName(v.user)),
    h('small', null, `${PLATFORM[v.platform] ?? v.platform}, ${time(v.ms)}, ${plural(v.taps, 'tap')}`), h('button', { type: 'button', onclick: () => go('visits', { visit: v.id }) }, 'Steps')),
  h('div.steps', null, pathSteps(v.path.slice(0, 14)), v.path.length + v.more > 14 && h('small', null, `and ${v.path.length + v.more - 14} more`)));

function oneVisit(v) {
  const all = v.list, steps = all.filter((e) => !['screen_tree', 'layout_keyframe', 'scroll_summary', 'request_summary', 'startup_summary', 'frame_summary'].includes(e.type));
  const say = (e) => {
    if (e.type === 'tap') return `Tapped ${e.target_id.startsWith('auto:') ? 'outside a button' : partName(e.target_id)}`;
    if (e.type === 'custom') {
      const about = Object.entries(e.props ?? {}).filter(([, x]) => typeof x === 'string').map(([k, x]) => itemName(k, x));
      return `${sentence(e.name)}${about.length ? `: ${about.join(', ')}` : ''}`;
    }
    return { session_start: 'Opened the app', app_background: 'Left the app', app_foreground: 'Came back', screen_view: `Opened ${e.page}`, scroll_sample: 'Scrolled', error_summary: `Error: ${e.error_type}` }[e.type] ?? sentence(e.type);
  };
  const stage = h('div'), list = h('div.events'), seek = h('input', { type: 'range', min: 0, max: Math.max(0, steps.length - 1), value: 0, 'aria-label': 'Step of the visit', oninput: (e) => { stop(); to(Number(e.target.value)) } });
  const playButton = h('button.primary', { type: 'button', onclick: () => (timer ? stop() : (now >= steps.length - 1 && to(0), play())) }, 'Play');
  let now = 0, timer = null, rolling = null;

  /** How the page looked at this step: its layout, scroll position, and the items on it. */
  function sceneAt(e) {
    const pos = all.indexOf(e);
    let open = pos;
    while (open > 0 && all[open].type !== 'screen_view') open--;
    let end = all.findIndex((x, i) => i > pos && x.type === 'screen_view');
    if (end < 0) end = all.length;
    const screen = all[open].screen_id ?? e.screen_id ?? all.slice(pos).find((x) => x.screen_id)?.screen_id;
    const looks = (a, b) => all.slice(a, b).filter((x) => x.type === 'screen_tree' && x.screen_id === screen);
    const shot = looks(open, pos).at(-1) ?? looks(pos, end)[0] ?? looks(0, open).at(-1) ?? looks(end, all.length)[0];
    const scroll = { ...shot?.scroll }, on = {};
    for (const x of all.slice(open, pos)) if (x.type === 'scroll_sample') scroll[x.node] = [x.samples.at(-1)[2], x.samples.at(-1)[1]];
    // An item may be announced just before or just after its page opens.
    for (const x of all.slice(Math.max(0, open - 2), end)) if (x.type === 'custom' && /(viewed|opened|shown)$/.test(x.name) && (x.ts >= all[open].ts - 1000)) Object.assign(on, x.props);
    return { tree: v.trees[e.look] ?? v.trees[shot?.look], scroll, on };
  }
  function to(i) {
    clearInterval(rolling);
    now = Math.max(0, Math.min(steps.length - 1, i));
    const e = steps[now];
    if (!e) return;
    const { tree, scroll, on } = sceneAt(e);
    if (!tree) stage.replaceChildren(h('p.muted', null, 'This user did not share page layouts, so there is nothing to draw.'));
    else {
      const w = tree.viewport.w < 600 ? 330 : Math.min(640, width() - 20), p = drawPage(tree, { width: w, photo: photos(on), label: partName });
      stage.replaceChildren(p.frame);
      const hit = e.type === 'tap' && p.byId.get(e.node);
      if (hit) {
        // If the scroll position is out of date, bring the tapped spot on screen.
        let up = hit.node;
        while (up.p >= 0 && up.cw === undefined) up = tree.nodes[up.p];
        const y = hit.y + e.ny * hit.h;
        if (up.cw !== undefined) {
          const box = p.byId.get(up.id), was = scroll[up.id] ?? [0, 0], shownAt = y - was[1] * p.k;
          if (shownAt < box.y + 6 || shownAt > box.y + box.h - 6) scroll[up.id] = [was[0], Math.max(0, (y - box.y - box.h / 2) / p.k)];
        }
        (p.byId.get(e.target_id) ?? hit).el.classList.add('hit');
        hit.el.append(h('div.dot', { style: { left: `${e.nx * 100}%`, top: `${e.ny * 100}%` } }));
      }
      for (const id in scroll) p.scrollTo(id, ...scroll[id]);
      if (e.type === 'scroll_sample') {
        const start = Date.now(), s = e.samples;
        p.scrollTo(e.node, s[0][2], s[0][1]);
        rolling = setInterval(() => {
          const ms = Date.now() - start, x = s.filter((y) => y[0] <= ms).at(-1) ?? s[0];
          p.scrollTo(e.node, x[2], x[1]);
          if (ms > s.at(-1)[0]) clearInterval(rolling);
        }, 40);
      }
    }
    seek.value = now;
    [...list.children].forEach((b, n) => b.setAttribute('aria-current', String(n === now)));
    const b = list.children[now];
    if (b && (b.offsetTop < list.scrollTop || b.offsetTop + b.offsetHeight > list.scrollTop + list.clientHeight)) list.scrollTop = b.offsetTop - 80;
  }
  function stop() {
    clearTimeout(timer);
    timer = null;
    playButton.textContent = 'Play';
  }
  function play() {
    if (now >= steps.length - 1) return stop();
    playButton.textContent = 'Pause';
    timer = setTimeout(() => { to(now + 1); play() }, Math.max(500, Math.min(1500, steps[now + 1].ts - steps[now].ts)));
  }
  stopPlaying = () => { stop(); clearInterval(rolling); stopPlaying = () => {} };
  list.append(...steps.map((e, i) => h('button', { type: 'button', onclick: () => { stop(); to(i) } }, h('time', null, `${((e.ts - steps[0].ts) / 1000).toFixed(1)}s`), h('span', null, say(e)))));
  to(0);
  return [
    h('div.row', null, h('button', { type: 'button', onclick: () => go('visits', { visit: null }) }, 'All visits'), h('b', null, new Date(v.start).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' })), h('small', null, `${userName(v.user)}, ${PLATFORM[v.platform] ?? v.platform}, ${time(v.ms)}`)),
    h('div.split', null, h('div', null, stage, h('div.row', { style: { margin: '14px 0 6px' } }, h('button', { type: 'button', onclick: () => { stop(); to(now - 1) } }, 'Back'), playButton, h('button', { type: 'button', onclick: () => { stop(); to(now + 1) } }, 'Next')), seek), card('What the user did', null, list)),
    h('p.muted', { style: { marginTop: '14px' } }, 'Redrawn from events: boxes, colours, taps and scrolling. Photos come from your own catalog, and text is shown as bars.'),
  ];
}

// ── page names ──
async function names() {
  const r = await api('report?days=90'), rules = structuredClone(about.settings.rules), problem = h('p.error', { role: 'alert', hidden: true });
  const save = async (change) => {
    try {
      about.settings = await api('settings', change);
      await show();
    } catch (e) {
      problem.textContent = e.message;
      problem.hidden = false;
    }
  };
  const rowsBox = h('div');
  const row = (rule = { name: '', match: [] }) => {
    const line = h('div.rule', null, h('input', { type: 'text', 'aria-label': 'Name shown', placeholder: 'Product', value: rule.name }), h('input', { type: 'text', 'aria-label': 'Screens of the app', placeholder: 'ItemDetailActivity, shop/:category/:product_id', value: rule.match.join(', ') }), h('button', { type: 'button', onclick: () => line.remove() }, 'Remove'));
    return line;
  };
  rowsBox.append(...(rules.length ? rules : [undefined]).map((x) => row(x)));
  const read = () => [...rowsBox.children].map((l) => ({ name: l.children[0].value.trim(), match: l.children[1].value.split(',').map((s) => s.trim()).filter(Boolean) })).filter((x) => x.name || x.match.length);
  const kinds = Object.keys(r.items), size = about.size, bytes = (b) => (b < 1e6 ? `${num(b / 1e3)} KB` : `${(b / 1e6).toFixed(1)} MB`), DB = { sqlite: 'SQLite', file: 'SQLite', postgres: 'Postgres', postgresql: 'Postgres', mysql: 'MySQL', mariadb: 'MariaDB', mongodb: 'MongoDB', 'mongodb+srv': 'MongoDB' };
  return [
    card('Your own page names', null,
      h('p.muted', null, 'Similar names are joined by themselves: ', h('code', null, 'ProductActivity'), ', ', h('code', null, '/product/42'), ' and ', h('code', null, 'product/:id'), ' are all “Product”. Add a line where your app names things differently. Use ', h('code', null, '*'), ' for anything, and ', h('code', null, ':product_id'), ' for a part that says which product it is. Changes apply to everything counted so far.'),
      h('div.rule.muted', null, h('small', null, 'Name shown'), h('small', null, 'Screens of the app, separated by commas'), h('small')), rowsBox, problem,
      h('div.row', { style: { margin: '14px 0 0' } }, h('button', { type: 'button', onclick: () => { rowsBox.append(row()); rowsBox.lastChild.querySelector('input').focus() } }, 'Add a page'), h('button.primary', { type: 'button', onclick: () => save({ rules: read() }) }, 'Save names'))),
    card('Screens the apps reported', null, table(['Screen', 'Shown as', 'Views of the page'], r.pages.flatMap((p) => p.screens.map((s) => [h('code', null, s), p.name, num(p.views)])))),
    kinds.length > 0 && card('Items', null, h('p.muted', null, 'Found in screen names and in the events your app tracks. Hide what you do not need.'),
      table(['Sent as', 'Name shown', 'Different values', ''], kinds.map((k) => {
        const s = about.settings.items[k] ?? {}, name = h('input', { type: 'text', value: s.name ?? '', placeholder: kindName(k), 'aria-label': `Name for ${k}`, onchange: () => save({ items: { [k]: { ...s, name: name.value } } }) });
        return [h('code', null, k), name, num(r.items[k].total), h('button', { type: 'button', onclick: () => save({ items: { [k]: { ...s, hidden: !s.hidden } } }) }, s.hidden ? 'Show' : 'Hide')];
      }))),
    card('Storage', null, h('p', { style: { margin: 0 } }, size.coldBytes === null ? `${DB[size.kind]}: ${bytes(size.bytes)}, counts and single visits together.` : `Counts: ${bytes(size.bytes)} in ${DB[size.kind]}. Cold storage with every exact tap: ${bytes(size.coldBytes)} in ${DB[size.coldKind]}.`), h('p.muted', { style: { margin: '8px 0 0' } }, `Single visits are removed after ${about.keepDays} days; counts and heatmaps stay.`)),
  ];
}

// ── start ──
about = await api('about');
document.title = about.title;
$('title').textContent = about.title;
$('demo').hidden = !about.demo;
readAddress();
addEventListener('popstate', () => { readAddress(); void show() });
let resized;
addEventListener('resize', () => { clearTimeout(resized); resized = setTimeout(() => at.view !== 'names' && !at.visit && show(true), 250) });
await show();
// Follow what comes in, except while someone is reading one visit, typing, or pointing at something.
setInterval(async () => {
  if (document.hidden || at.visit || at.view === 'names' || at.view === 'funnel' || !$('tip').hidden || scrollY > 200) return;
  about = await api('about').catch(() => about);
  void show(true);
}, 15_000);
