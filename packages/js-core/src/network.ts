/**
 * URL → (host, route template) as specified in protocol §4d. Pure string handling (no
 * URL class: React Native's polyfill lacks `hostname` on some versions), identical in
 * every SDK and verified by the conformance scenarios.
 */

const URL_RE = /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:)?\/\/([^/?#]*)([^?#]*)/;
const SAFE_SEGMENT = /^[A-Za-z0-9_.-]+$/;
const UUID_SEG = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const HEX8 = /^[0-9a-fA-F]{8,}$/;
const MAX_SEGMENTS = 8;
const MAX_ROUTE = 128;

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;

export function normalizeMethod(method: string): string {
  const m = String(method ?? '').toUpperCase();
  return (HTTP_METHODS as readonly string[]).includes(m) ? m : 'OTHER';
}

/** Lower-cased hostname without credentials or port; null if `url` is not absolute. */
export function hostOf(url: string): string | null {
  const m = URL_RE.exec(String(url ?? ''));
  if (!m) return null;
  let authority = m[1]!;
  const at = authority.lastIndexOf('@');
  if (at >= 0) authority = authority.slice(at + 1);
  if (authority.startsWith('[')) return null; // IPv6 literals are not supported as hosts
  const host = authority.replace(/:\d*$/, '').toLowerCase();
  return /^[a-z0-9.-]{1,253}$/.test(host) ? host : null;
}

/** `exact.host` or `*.suffix` (subdomains only, not the apex). */
export function hostAllowed(host: string, allow: readonly string[]): boolean {
  for (const rule of allow) {
    const r = rule.toLowerCase();
    if (r.startsWith('*.')) {
      if (host.endsWith(r.slice(1)) && host.length > r.length - 1) return true;
    } else if (host === r) return true;
  }
  return false;
}

function templateSegment(seg: string): string {
  if (/^\d+$/.test(seg) || UUID_SEG.test(seg) || HEX8.test(seg) || seg.length > 32 || !SAFE_SEGMENT.test(seg)) {
    return ':id';
  }
  return seg;
}

export function templateRoute(url: string): string {
  const m = URL_RE.exec(String(url ?? ''));
  const path = m ? m[2]! : String(url ?? '').split(/[?#]/)[0]!;
  let segs = path.split('/').filter((s) => s.length > 0).map(templateSegment);
  let rest = false;
  if (segs.length > MAX_SEGMENTS) {
    segs = segs.slice(0, MAX_SEGMENTS);
    rest = true;
  }
  const build = () => '/' + [...segs, ...(rest ? [':rest'] : [])].join('/');
  let route = build();
  while (route.length > MAX_ROUTE && segs.length > 0) {
    segs.pop();
    rest = true;
    route = build();
  }
  return route;
}
