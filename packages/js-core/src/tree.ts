/**
 * Screen trees (protocol §4e). Bindings read their UI toolkit into {@link SourceNode}s;
 * everything here is platform independent: which nodes are kept, ids, coordinates, hash.
 */
import type { TreeKind, TreeNode, Viewport } from './types';

export const MAX_TREE_NODES = 3000;

/** One node as read from the UI toolkit. `x`/`y` are absolute page coordinates (logical px). */
export interface SourceNode {
  k: TreeKind;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Developer id, if this component is registered. */
  id?: string;
  bg?: string;
  fg?: string;
  bc?: string;
  r?: number;
  bw?: number;
  fs?: number;
  fw?: number;
  ta?: 'l' | 'c' | 'r';
  ln?: number;
  lw?: number;
  o?: number;
  /** Scroll containers: content size and current offset. */
  scroll?: { cw: number; ch: number; sx: number; sy: number };
  /** Private: drawn as a hatched block, nothing below it is read. */
  m?: boolean;
  children?: SourceNode[];
  /** The toolkit's own object, so a tap can be measured against the live view later. */
  handle?: unknown;
}

export interface BuiltTree {
  viewport: Viewport;
  nodes: TreeNode[];
  /** Same order as `nodes`; never sent. */
  handles: unknown[];
}

const round = (v: number, digits: number) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f + 0; // + 0: never -0
};
const opaque = (c: string | undefined) => c !== undefined && c.endsWith('ff');
const visible = (c: string | undefined) => c !== undefined && !c.endsWith('00');
const covers = (a: SourceNode, b: SourceNode) =>
  a.x <= b.x + 0.5 && a.y <= b.y + 0.5 && a.x + a.w >= b.x + b.w - 0.5 && a.y + a.h >= b.y + b.h - 0.5;

/** Does `n` (or a descendant) paint an opaque background over all of `area`? */
function hides(n: SourceNode, area: SourceNode, depth = 0): boolean {
  if ((n.o ?? 1) < 1 || !covers(n, area)) return false;
  if (opaque(n.bg) && !(n.r && n.r > 0)) return true;
  return depth < 12 && !n.scroll && (n.children ?? []).some((c) => hides(c, area, depth + 1));
}

export function fnv1a32(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** FNV-1a 64 of an ASCII string, without BigInt (slow on Hermes). */
export function fnv1a64(s: string): string {
  let hi = 0xcbf29ce4;
  let lo = 0x84222325;
  for (let i = 0; i < s.length; i++) {
    lo = (lo ^ s.charCodeAt(i)) >>> 0;
    // × 0x100000001b3 = × 0x1b3 + (× 2^40)
    const l = lo * 0x1b3;
    hi = (Math.imul(hi, 0x1b3) + Math.floor(l / 0x100000000) + (lo << 8)) >>> 0;
    lo = l >>> 0;
  }
  return hi.toString(16).padStart(8, '0') + lo.toString(16).padStart(8, '0');
}

const KEYS = ['id', 'p', 'k', 'x', 'y', 'w', 'h', 'bg', 'fg', 'bc', 'r', 'bw', 'fs', 'fw', 'ta', 'ln', 'lw', 'o', 'cw', 'ch', 'm'] as const;

/** Protocol §4e rule 3: hash of viewport + nodes in a fixed key order, without scroll offsets. */
export function treeHash(viewport: Viewport, nodes: TreeNode[]): string {
  const rows = nodes.map((n) => {
    const o: Record<string, unknown> = {};
    for (const k of KEYS) if (n[k] !== undefined) o[k] = n[k];
    return o;
  });
  return fnv1a64(JSON.stringify({ viewport: { w: viewport.w, h: viewport.h }, nodes: rows }));
}

export function buildTree(root: SourceNode, viewport: Viewport): BuiltTree {
  const nodes: TreeNode[] = [];
  const handles: unknown[] = [];
  const used = new Map<string, number>();

  const unique = (id: string) => {
    const n = (used.get(id) ?? 0) + 1;
    used.set(id, n);
    return n === 1 ? id : `${id.slice(0, 120)}:${n}`;
  };

  function visitAll(list: SourceNode[], parent: number, ox: number, oy: number, path: string, scrolls: boolean): void {
    const count: Record<string, number> = {};
    const paths = list.map((c) => {
      const n = count[c.k] ?? 0;
      count[c.k] = n + 1;
      return `${path}/${c.k}#${n}`;
    });
    list.forEach((c, i) => {
      // A screen under another one (navigation stack, inactive tab) is still mounted: skip it.
      for (let j = i + 1; j < list.length; j++) if (c.w > 0 && c.h > 0 && hides(list[j]!, c)) return;
      visit(c, parent, ox, oy, paths[i]!, scrolls);
    });
  }

  function visit(s: SourceNode, parent: number, ox: number, oy: number, path: string, scrolls: boolean): void {
    if (nodes.length >= MAX_TREE_NODES || s.o === 0) return;
    const kids = s.m || s.k === 'text' || s.k === 'image' || s.k === 'icon' ? [] : (s.children ?? []);
    const isRoot = parent < 0;
    if (!isRoot) {
      if (!(s.w > 0 && s.h > 0)) return visitAll(kids, parent, ox, oy, path, scrolls);
      // Outside the window and not reachable by scrolling.
      if (!scrolls && (s.x >= root.x + root.w || s.y >= root.y + root.h || s.x + s.w <= root.x || s.y + s.h <= root.y)) return;
      const plain = s.k === 'view' && !s.id && !s.scroll && !s.m && !visible(s.bg) && !(s.bw && s.bw > 0 && visible(s.bc)) && (s.o ?? 1) === 1;
      if (plain && kids.length === 0) return;
      // The invisible wrapper every scroll container puts around its content.
      const content = nodes[parent]?.cw;
      if (plain && content !== undefined && Math.abs(s.w - content) < 1) return visitAll(kids, parent, ox, oy, path, scrolls);
      if (plain && kids.length === 1 && covers(kids[0]!, s) && covers(s, kids[0]!)) return visitAll(kids, parent, ox, oy, path, scrolls);
    }
    const index = nodes.length;
    const n: TreeNode = {
      id: unique(s.id ?? `a:${fnv1a32(path)}`),
      p: parent,
      k: s.k,
      x: round(s.x - ox, 1),
      y: round(s.y - oy, 1),
      w: round(s.w, 1),
      h: round(s.h, 1),
    };
    if (visible(s.bg)) n.bg = s.bg;
    if (s.bw && s.bw > 0 && visible(s.bc)) {
      n.bc = s.bc;
      n.bw = round(s.bw, 1);
    }
    if (s.r && s.r > 0) n.r = round(Math.min(s.r, s.w / 2, s.h / 2), 1);
    if (s.o !== undefined && s.o < 1) n.o = round(Math.max(0, s.o), 2);
    if (s.m) n.m = true;
    else if (s.k === 'text') {
      if (visible(s.fg)) n.fg = s.fg;
      if (s.fs) n.fs = round(s.fs, 1);
      if (s.fw) n.fw = Math.min(900, Math.max(100, Math.round(s.fw)));
      if (s.ta) n.ta = s.ta;
      if (s.ln !== undefined) n.ln = Math.max(0, Math.round(s.ln));
      if (s.lw !== undefined) n.lw = round(Math.min(1, Math.max(0, s.lw)), 2);
    }
    if (s.scroll && !s.m) {
      n.cw = round(Math.max(s.scroll.cw, 0), 1);
      n.ch = round(Math.max(s.scroll.ch, 0), 1);
      n.sx = round(s.scroll.sx, 1);
      n.sy = round(s.scroll.sy, 1);
    }
    nodes.push(n);
    handles.push(s.handle);
    const cx = s.scroll ? s.x - s.scroll.sx : s.x;
    const cy = s.scroll ? s.y - s.scroll.sy : s.y;
    visitAll(kids, index, cx, cy, path, scrolls || !!s.scroll);
  }

  visit(root, -1, root.x, root.y, `${root.k}#0`, false);
  return { viewport: { w: round(viewport.w, 1), h: round(viewport.h, 1) }, nodes, handles };
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The deepest node containing a page point, measured against the live views (so it is right
 * at any scroll position). `measure` returns null for views that no longer exist.
 */
export function hitTree(tree: BuiltTree, x: number, y: number, measure: (handle: unknown) => Box | null): { node: string; nx: number; ny: number } | null {
  const inside = (b: Box | null): b is Box => !!b && b.w > 0 && b.h > 0 && x >= b.x && y >= b.y && x <= b.x + b.w && y <= b.y + b.h;
  const children = new Map<number, number[]>();
  tree.nodes.forEach((n, i) => {
    if (n.p < 0) return;
    const list = children.get(n.p);
    if (list) list.push(i);
    else children.set(n.p, [i]);
  });
  let at = 0;
  let box = measure(tree.handles[0]);
  if (!inside(box)) return null;
  for (;;) {
    let next = -1;
    let nextBox: Box | null = null;
    const list = children.get(at) ?? [];
    for (let i = list.length - 1; i >= 0; i--) {
      const b = measure(tree.handles[list[i]!]);
      if (inside(b)) {
        next = list[i]!;
        nextBox = b;
        break;
      }
    }
    if (next < 0 || !nextBox) break;
    at = next;
    box = nextBox;
  }
  return { node: tree.nodes[at]!.id, nx: round((x - box.x) / box.w, 4), ny: round((y - box.y) / box.h, 4) };
}
