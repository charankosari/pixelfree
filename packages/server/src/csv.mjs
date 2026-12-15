// The numbers of the dashboard as CSV, for Excel, Google Sheets or a script.

/** Names come from apps, so one could be written as a formula. A leading ' makes a spreadsheet show it as text. */
function cell(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return String(v);
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : String(v);
  return /[",;\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}
/** The mark in front tells Excel that this is UTF-8. */
const csv = (rows) => `﻿${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
const seconds = (ms) => Math.round(ms / 1000);
const each = (ms, n) => Math.round(ms / 100 / Math.max(1, n)) / 10;

/** what → (report, catalog) → text */
export const EXPORTS = {
  days: (r) => csv([
    ['day', 'visits', 'users', 'new_users', 'taps', 'seconds_total', 'seconds_per_visit'],
    ...r.series.map((d) => [d.day.replace(/(....)(..)(..)/, '$1-$2-$3'), d.visits, d.users, d.fresh, d.taps, seconds(d.ms), each(d.ms, d.visits)]),
  ]),
  pages: (r) => csv([
    ['page', 'users', 'views', 'seconds_total', 'seconds_per_view', 'visits_started_here', 'visits_ended_here', 'taps'],
    ...r.pages.map((p) => [p.name, p.users, p.views, seconds(p.ms), each(p.ms, p.views), p.first, p.left, p.taps]),
  ]),
  items: (r, catalog) => {
    const rows = Object.entries(r.items).filter(([, i]) => !i.hidden).flatMap(([what, i]) => i.rows.map((x) => [what, x]));
    const events = [...new Set(rows.flatMap(([, x]) => Object.keys(x.events)))].sort();
    return csv([
      ['item', 'id', 'name', 'users', 'views', 'seconds_total', ...events],
      ...rows.map(([what, x]) => [what, x.value, catalog[what]?.[x.value]?.name, x.users, x.viewed, seconds(x.ms), ...events.map((e) => x.events[e] ?? 0)]),
    ]);
  },
  buttons: (r) => csv([['page', 'button', 'taps'], ...r.taps.map((t) => [t.page, t.target === 'auto:' ? '(outside buttons)' : t.target, t.n])]),
};
