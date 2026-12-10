/**
 * React Native (new architecture): walks React's committed host components and asks Fabric
 * for their boxes. Everything is synchronous and read-only. If any internal is missing in a
 * future React Native, this returns null and the SDK simply sends no screen trees.
 */
import type { Box, SourceNode, TreeKind } from '@pixelfree/core';
import { processColor, StyleSheet } from 'react-native';
import { isButtonRole, kindOf } from './captureShared';
import { nodeInfo } from './registry';

interface HostState {
  node: unknown;
  canonical?: { publicInstance?: unknown };
}
interface Fiber {
  tag: number;
  type: unknown;
  stateNode: unknown;
  memoizedProps: Record<string, unknown> | null;
  memoizedState: unknown;
  child: Fiber | null;
  sibling: Fiber | null;
  return: Fiber | null;
}
interface FabricUIManager {
  getBoundingClientRect(node: unknown, includeTransform: boolean): readonly number[] | null | undefined;
}
/** Host view plus, for scroll containers, its content view (whose position gives the offset). */
interface Handle {
  host: HostState;
  content?: HostState;
}

const HOST_ROOT = 3;
const HOST_COMPONENT = 5;
const OFFSCREEN = 22;

const fabric = () => (globalThis as { nativeFabricUIManager?: FabricUIManager }).nativeFabricUIManager;

function rect(host: HostState): Box | null {
  const r = fabric()?.getBoundingClientRect(host.node, true);
  if (!r || r.length < 4 || !r.every((v) => Number.isFinite(v))) return null;
  return { x: r[0]!, y: r[1]!, w: r[2]!, h: r[3]! };
}

export const fabricBox = (h: unknown): Box | null => (h ? rect((h as Handle).host) : null);

export function fabricScroll(h: unknown): { x: number; y: number } | null {
  const { host, content } = (h ?? {}) as Partial<Handle>;
  if (!host || !content) return null;
  const a = rect(host);
  const b = rect(content);
  return a && b ? { x: a.x - b.x, y: a.y - b.y } : null;
}

/** The committed fiber of the provider's root view (React keeps two copies of each fiber). */
function currentFiber(rootView: unknown): Fiber | null {
  const start = (rootView as { __internalInstanceHandle?: Fiber } | null)?.__internalInstanceHandle;
  const canonical = (start?.stateNode as HostState | null | undefined)?.canonical;
  if (!start || !canonical) return null;
  let top: Fiber = start;
  while (top.return) top = top.return;
  if (top.tag !== HOST_ROOT) return null;
  const root = (top.stateNode as { current?: Fiber } | null)?.current;
  const stack: Fiber[] = root ? [root] : [];
  while (stack.length) {
    const f = stack.pop()!;
    if (f.tag === HOST_COMPONENT && (f.stateNode as HostState | null)?.canonical === canonical) return f;
    if (f.sibling) stack.push(f.sibling);
    if (f.child) stack.push(f.child);
  }
  return null;
}

/** Nearest host components below `f`, skipping hidden subtrees. */
function hostChildren(f: Fiber): Fiber[] {
  const out: Fiber[] = [];
  const walk = (c: Fiber | null) => {
    for (; c; c = c.sibling) {
      if (c.tag === OFFSCREEN && c.memoizedState !== null) continue; // <Activity hidden> / Suspense
      if (c.tag === HOST_COMPONENT) out.push(c);
      else walk(c.child);
    }
  };
  walk(f.child);
  return out;
}

function color(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  const n = processColor(v as never);
  if (typeof n !== 'number') return undefined; // PlatformColor: not known here
  const argb = (n >>> 0).toString(16).padStart(8, '0');
  return `#${argb.slice(2)}${argb.slice(0, 2)}`;
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const WEIGHTS: Record<string, number> = { normal: 400, bold: 700 };

function baseKind(type: string): TreeKind {
  if (/TextInput/.test(type)) return 'input';
  if (/ScrollView$/.test(type)) return 'scroll';
  if (/^(RCT|NativeText|Android)?.*(Text|Paragraph)$/.test(type)) return 'text';
  if (/Image/.test(type)) return 'image';
  if (/Switch/.test(type)) return 'switch';
  if (/Svg|Icon/i.test(type)) return 'icon';
  return 'view';
}

export function captureFabric(rootView: unknown): SourceNode | null {
  if (typeof fabric()?.getBoundingClientRect !== 'function') return null;
  const start = currentFiber(rootView);
  return start ? read(start) : null;
}

function read(f: Fiber): SourceNode | null {
  const host = f.stateNode as HostState | null;
  const props = f.memoizedProps ?? {};
  if (!host || props.activityState === 0) return null; // react-native-screens: inactive screen
  const box = rect(host);
  if (!box) return null;
  const style = (StyleSheet.flatten(props.style as never) ?? {}) as Record<string, unknown>;
  if (style.display === 'none') return null;
  const info = nodeInfo(host.canonical?.publicInstance);
  const handle: Handle = { host };
  const n: SourceNode = { k: 'view', ...box, id: info?.id, handle };
  n.o = num(style.opacity) ?? 1;
  n.bg = color(style.backgroundColor ?? props.backgroundColor);
  n.r = num(style.borderRadius) ?? num(style.borderTopLeftRadius);
  n.bw = num(style.borderWidth);
  if (n.bw) n.bc = color(style.borderColor ?? '#000000');

  const base = baseKind(String(f.type));
  if (info?.private || info?.kind === 'input' || base === 'input') {
    n.k = base === 'input' || info?.kind === 'input' ? 'input' : 'other';
    n.m = true;
    return n;
  }
  n.k = base;
  if (base === 'view') {
    const registered = kindOf(info?.kind);
    if (registered && registered !== 'text') n.k = registered;
    else if (isButtonRole(props.accessibilityRole ?? props.role) || (typeof props.onClick === 'function' && props.accessible !== false)) n.k = 'button';
  }
  if (base === 'text') {
    n.fg = color(style.color ?? props.color ?? '#000000');
    n.fs = num(style.fontSize) ?? num(props.fontSize) ?? 14;
    const w = style.fontWeight ?? props.fontWeight;
    n.fw = num(w) ?? WEIGHTS[String(w)] ?? (Number(w) || 400);
    const a = style.textAlign ?? props.textAlign;
    n.ta = a === 'center' ? 'c' : a === 'right' ? 'r' : 'l';
    // Line count from the laid-out height; the last line's width is not available here.
    n.ln = Math.max(1, Math.round(box.h / (num(style.lineHeight) ?? n.fs * 1.2)));
    return n;
  }
  if (n.k === 'image' || n.k === 'icon') return n;
  const kids = hostChildren(f);
  if (base === 'scroll') {
    const content = kids.find((c) => /ScrollContent/.test(String(c.type))) ?? kids.find((c) => !/RefreshControl|RefreshLayout/.test(String(c.type)));
    const inner = content?.stateNode as HostState | undefined;
    const b = inner && rect(inner);
    if (content && b) {
      handle.content = inner;
      n.scroll = { cw: Math.max(b.w, box.w), ch: Math.max(b.h, box.h), sx: box.x - b.x, sy: box.y - b.y };
    } else n.k = 'view';
  }
  n.children = kids.map(read).filter((c): c is SourceNode => c !== null);
  return n;
}
