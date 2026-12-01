/** Converts arbitrary route names into protocol identifiers (`^[A-Za-z0-9_.:/-]{1,128}$`). */
export function toScreenId(name: string): string | null {
  if (typeof name !== 'string') return null;
  const id = name.trim().replace(/[^A-Za-z0-9_.:/-]+/g, '_').slice(0, 128);
  return id.length > 0 ? id : null;
}

/**
 * Stable screen id for Expo Router from `useSegments()`:
 * `["(tabs)", "product", "[id]"]` → `"product/:id"`. Route groups are dropped and
 * dynamic segments become `:param`, so ids never contain user data from the URL.
 */
export function expoRouterScreenId(segments: readonly string[]): string {
  const parts = segments
    .filter((s) => !/^\(.*\)$/.test(s))
    .map((s) => s.replace(/^\[\.\.\.(.+)\]$/, ':...$1').replace(/^\[(.+)\]$/, ':$1'));
  return toScreenId(parts.join('/') || 'index') ?? 'index';
}
