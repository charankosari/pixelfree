import { afterEach, describe, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ OS: 'ios' }));
vi.mock('react-native', () => ({
  Platform: platform,
  StyleSheet: { flatten: (s: unknown): unknown => s },
  processColor: () => null,
}));
const { captureSource, liveBox } = await import('../src/capture');

describe('choosing the screen reader', () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).HTMLElement;
    delete (globalThis as Record<string, unknown>).nativeFabricUIManager;
  });

  it('uses the native reader on phones, where views are also `HTMLElement`s (RN 0.88)', () => {
    class NativeElement {
      __internalInstanceHandle: unknown;
    }
    (globalThis as Record<string, unknown>).HTMLElement = NativeElement;
    (globalThis as Record<string, unknown>).nativeFabricUIManager = { getBoundingClientRect: () => [0, 0, 400, 800] };
    const view = new NativeElement();
    const fiber: Record<string, unknown> = {
      tag: 5, type: 'RCTView', stateNode: { node: {}, canonical: { publicInstance: view } },
      memoizedProps: {}, memoizedState: null, child: null, sibling: null, return: null,
    };
    const fiberRoot: Record<string, unknown> = {};
    fiberRoot.current = { tag: 3, type: null, stateNode: fiberRoot, memoizedProps: null, memoizedState: null, child: fiber, sibling: null, return: null };
    fiber.return = fiberRoot.current;
    view.__internalInstanceHandle = fiber;

    const source = captureSource(view);
    expect(source).toMatchObject({ k: 'view', w: 400, h: 800 });
    expect(liveBox(source!.handle)).toEqual({ x: 0, y: 0, w: 400, h: 800 });
  });
});
