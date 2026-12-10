import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildTree } from '@pixelfree/core';

vi.mock('react-native', () => ({
  StyleSheet: { flatten: (s: unknown): unknown => (Array.isArray(s) ? Object.assign({}, ...s.flat(9).filter(Boolean)) : s) },
  processColor: (c: string) => (({ white: 0xffffffff, red: 0xffff0000, '#000000': 0xff000000 }) as Record<string, number>)[c] ?? null,
}));
const { captureFabric, fabricScroll } = await import('../src/captureFabric');
const { describeNode } = await import('../src/registry');

type Rect = [number, number, number, number];
interface F { tag: number; type: unknown; stateNode: unknown; memoizedProps: unknown; memoizedState: unknown; child: F | null; sibling: F | null; return: F | null }
const fiber = (tag: number, type: unknown, stateNode: unknown, props: unknown, kids: F[], state: unknown = null): F => {
  const f: F = { tag, type, stateNode, memoizedProps: props, memoizedState: state, child: kids[0] ?? null, sibling: null, return: null };
  kids.forEach((k, i) => {
    k.return = f;
    k.sibling = kids[i + 1] ?? null;
  });
  return f;
};
const host = (type: string, rect: Rect, props: object = {}, kids: F[] = []) => fiber(5, type, { node: { rect }, canonical: { publicInstance: {} } }, props, kids);
const instance = (f: F) => (f.stateNode as { canonical: { publicInstance: object } }).canonical.publicInstance;

function mount(root: F): unknown {
  const fiberRoot: { current?: F } = {};
  fiberRoot.current = fiber(3, null, fiberRoot, null, [root]);
  return { __internalInstanceHandle: root };
}

describe('Fabric screen reader', () => {
  afterEach(() => void delete (globalThis as Record<string, unknown>).nativeFabricUIManager);
  const install = () => ((globalThis as Record<string, unknown>).nativeFabricUIManager = { getBoundingClientRect: (n: { rect: Rect }) => n.rect });

  it('returns null when Fabric is not available', () => {
    expect(captureFabric(mount(host('RCTView', [0, 0, 400, 800])))).toBeNull();
  });

  it('reads boxes, styles and scroll content, and leaves out hidden screens, typed text and characters', () => {
    install();
    const buy = host('RCTView', [20, 900, 360, 48], { style: [{ backgroundColor: 'red' }, { borderRadius: 12 }] }, [
      host('RCTText', [30, 910, 100, 38], { style: { fontSize: 16, fontWeight: 'bold', color: 'white' }, children: 'SECRET label' }),
    ]);
    describeNode(instance(buy), { id: 'buy', kind: 'button' });
    const list = host('RCTScrollView', [0, 50, 400, 750], {}, [
      host('RCTScrollContentView', [0, -250, 400, 2000], {}, [
        buy,
        host('AndroidTextInput', [20, 1000, 360, 48], { text: 'SECRET typed', value: 'SECRET typed' }),
        host('RCTImageView', [20, 100, 360, 200], { source: [{ uri: 'https://x/SECRET.png' }] }),
      ]),
    ]);
    const root = host('RCTView', [0, 0, 400, 800], { style: { backgroundColor: 'white' } }, [
      fiber(0, () => null, null, {}, [
        fiber(22, null, null, {}, [host('RCTView', [0, 0, 400, 800], { style: { backgroundColor: 'red' } })], {}), // hidden <Activity>
        host('RNSScreen', [0, 0, 400, 800], { activityState: 0, style: { backgroundColor: 'red' } }),
        list,
      ]),
    ]);
    const src = captureFabric(mount(root))!;
    const t = buildTree(src, { w: 400, h: 800 });
    expect(t.nodes.map((n) => n.k)).toEqual(['view', 'scroll', 'button', 'text', 'input', 'image']);
    expect(t.nodes[1]).toMatchObject({ ch: 2000, sy: 300 });
    expect(t.nodes[2]).toMatchObject({ id: 'buy', y: 1150, bg: '#ff0000ff', r: 12 });
    expect(t.nodes[3]).toMatchObject({ fs: 16, fw: 700, fg: '#ffffffff', ln: 2 });
    expect(t.nodes[4]).toMatchObject({ m: true });
    expect(JSON.stringify(t.nodes)).not.toContain('SECRET');
    expect(fabricScroll(t.handles[1])).toEqual({ x: 0, y: 300 });
  });
});
