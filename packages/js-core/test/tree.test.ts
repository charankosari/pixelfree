import { describe, expect, it } from 'vitest';
import { buildTree, fnv1a32, fnv1a64, hitTree, treeHash, validateTreeNodes, type SourceNode } from '../src';

const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });
const vp = { w: 400, h: 800 };
const white = '#ffffffff';

const page = (over: Partial<SourceNode> = {}): SourceNode => ({
  k: 'view', ...box(0, 0, 400, 800), bg: white,
  children: [
    { k: 'scroll', ...box(0, 50, 400, 700), scroll: { cw: 400, ch: 2000, sx: 0, sy: 300 },
      children: [{ k: 'button', id: 'buy', ...box(20, 1250, 360, 48), bg: '#ff0000ff', r: 99, handle: 'buy', children: [{ k: 'text', ...box(30, 1260, 100, 20), fg: '#000000ff', fs: 16, handle: 'label' }] }] },
  ],
  ...over,
});

describe('screen trees (protocol §4e)', () => {
  it('implements FNV-1a (published test vectors)', () => {
    expect(fnv1a32('foobar')).toBe('bf9cf968');
    expect(fnv1a64('')).toBe('cbf29ce484222325');
    expect(fnv1a64('a')).toBe('af63dc4c8601ec8c');
    expect(fnv1a64('foobar')).toBe('85944171f73967e8');
  });

  it('stores positions relative to the scroll content, so the full page can be rebuilt', () => {
    const t = buildTree(page(), vp);
    expect(validateTreeNodes(t.nodes)).toBe(true);
    const buy = t.nodes.find((n) => n.id === 'buy')!;
    expect(buy).toMatchObject({ p: 1, x: 20, y: 1500, r: 24 }); // 1250 - (50 - 300); radius capped
    expect(t.nodes[1]).toMatchObject({ k: 'scroll', cw: 400, ch: 2000, sy: 300 });
  });

  it('ignores the scroll offset in the hash, and nothing else', () => {
    const a = buildTree(page(), vp);
    const moved = page();
    moved.children![0]!.scroll!.sy = 0;
    moved.children![0]!.children![0]!.y += 300;
    moved.children![0]!.children![0]!.children![0]!.y += 300;
    const b = buildTree(moved, vp);
    expect(treeHash(b.viewport, b.nodes)).toBe(treeHash(a.viewport, a.nodes));
    const c = buildTree(page({ bg: '#000000ff' }), vp);
    expect(treeHash(c.viewport, c.nodes)).not.toBe(treeHash(a.viewport, a.nodes));
  });

  it('skips a screen that is fully covered by a later one', () => {
    const t = buildTree({ k: 'view', ...box(0, 0, 400, 800), children: [{ ...page(), id: 'below' }, { k: 'view', ...box(0, 0, 400, 800), children: [{ ...page(), id: 'top' }] }] }, vp);
    expect(t.nodes.map((n) => n.id)).toContain('top');
    expect(t.nodes.map((n) => n.id)).not.toContain('below');
  });

  it('reads nothing inside private views and drops invisible nodes', () => {
    const t = buildTree({ k: 'view', ...box(0, 0, 400, 800), children: [
      { k: 'input', m: true, ...box(0, 0, 100, 40), fg: white, children: [{ k: 'text', ...box(0, 0, 50, 20) }] },
      { k: 'view', ...box(0, 100, 100, 40), bg: white, o: 0 },
      { k: 'view', ...box(0, 900, 100, 40), bg: white },
    ] }, vp);
    expect(t.nodes).toHaveLength(2);
    expect(t.nodes[1]).toMatchObject({ k: 'input', m: true });
    expect(t.nodes[1]).not.toHaveProperty('fg');
  });

  it('keeps ids unique and the node count within the limit', () => {
    const many = Array.from({ length: 4000 }, (_, i) => ({ k: 'view' as const, id: 'row', ...box(0, i * 10, 400, 10), bg: white }));
    const t = buildTree({ k: 'view', ...box(0, 0, 400, 800), children: [{ k: 'scroll', ...box(0, 0, 400, 800), scroll: { cw: 400, ch: 40000, sx: 0, sy: 0 }, children: many }] }, vp);
    expect(t.nodes).toHaveLength(3000);
    expect(new Set(t.nodes.map((n) => n.id)).size).toBe(3000);
    expect(validateTreeNodes(t.nodes)).toBe(true);
  });

  it('finds the deepest node under a tap from live positions', () => {
    const t = buildTree(page(), vp);
    const live: Record<string, ReturnType<typeof box>> = { buy: box(20, 500, 360, 48), label: box(30, 510, 100, 20) };
    const measure = (h: unknown) => (h ? live[h as string] ?? null : box(0, 0, 400, 800));
    expect(hitTree(t, 200, 524, measure)).toEqual({ node: 'buy', nx: 0.5, ny: 0.5 });
    expect(hitTree(t, 500, 10, measure)).toBeNull();
  });
});
