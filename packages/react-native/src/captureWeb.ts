import type { Box, SourceNode, TreeKind } from '@pixelfree/core';
import { isButtonRole, kindOf } from './captureShared';
import { nodeInfo } from './registry';

export const isDomElement = (v: unknown): v is HTMLElement => typeof HTMLElement !== 'undefined' && v instanceof HTMLElement;

export function webBox(el: Element): Box | null {
  if (!el.isConnected) return null;
  const r = el.getBoundingClientRect();
  return { x: r.left + window.scrollX, y: r.top + window.scrollY, w: r.width, h: r.height };
}

export const webScroll = (el: Element) => (el.isConnected ? { x: el.scrollLeft, y: el.scrollTop } : null);

/** `rgb(1, 2, 3)` / `rgba(1, 2, 3, 0.5)` → `#rrggbbaa`. */
export function cssColor(v: string): string | undefined {
  const m = /^rgba?\(([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:[,/ ]+([\d.]+))?\)$/.exec(v);
  if (!m) return undefined;
  const hex = (n: number) => Math.min(255, Math.max(0, Math.round(n))).toString(16).padStart(2, '0');
  return `#${hex(Number(m[1]))}${hex(Number(m[2]))}${hex(Number(m[3]))}${hex(m[4] === undefined ? 255 : Number(m[4]) * 255)}`;
}

/** Does the element itself hold text? Only whether, never what. */
function hasOwnText(el: Element): boolean {
  for (const c of el.childNodes) if (c.nodeType === 3 && /\S/.test((c as Text).data)) return true;
  return false;
}

/** Number of rendered lines and the width of the last one, from layout boxes. */
function lines(el: Element, width: number): { ln: number; lw: number } {
  const range = document.createRange();
  range.selectNodeContents(el);
  const rows: { top: number; bottom: number; left: number; right: number }[] = [];
  for (const r of range.getClientRects()) {
    if (r.width <= 0) continue;
    const row = rows.find((o) => r.top < o.bottom - 2 && r.bottom > o.top + 2);
    if (row) {
      row.left = Math.min(row.left, r.left);
      row.right = Math.max(row.right, r.right);
    } else rows.push({ top: r.top, bottom: r.bottom, left: r.left, right: r.right });
  }
  const last = rows[rows.length - 1];
  return { ln: Math.max(1, rows.length), lw: last && width > 0 ? (last.right - last.left) / width : 1 };
}

export function captureWeb(root: HTMLElement): SourceNode | null {
  const read = (el: Element): SourceNode | null => {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return null;
    const box = webBox(el);
    if (!box) return null;
    const info = nodeInfo(el);
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role');
    const px = (v: string) => Number.parseFloat(v) || 0;
    const n: SourceNode = { k: 'view', ...box, id: info?.id, handle: el, o: px(cs.opacity === '' ? '1' : cs.opacity), bg: cssColor(cs.backgroundColor) };
    n.r = cs.borderTopLeftRadius.endsWith('%') ? (px(cs.borderTopLeftRadius) / 100) * Math.min(box.w, box.h) : px(cs.borderTopLeftRadius);
    const sides = [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth].map(px);
    if (cs.borderTopStyle !== 'none' && sides.every((v) => v > 0)) {
      n.bw = sides[0];
      n.bc = cssColor(cs.borderTopColor);
    }
    if (info?.private || info?.kind === 'input' || tag === 'textarea' || tag === 'select' || (tag === 'input' && !['checkbox', 'radio'].includes((el as HTMLInputElement).type))) {
      n.k = info?.private && info.kind !== 'input' ? 'other' : 'input';
      n.m = true;
      return n;
    }
    const scrolls = /(auto|scroll)/.test(`${cs.overflowX} ${cs.overflowY}`);
    const kind: TreeKind | undefined =
      kindOf(info?.kind) ??
      (tag === 'img' || cs.backgroundImage.startsWith('url(')
        ? 'image'
        : tag === 'svg'
          ? 'icon'
          : role === 'switch' || tag === 'input'
            ? 'switch'
            : isButtonRole(role) || tag === 'button' || tag === 'a'
              ? 'button'
              : undefined);
    if (scrolls) {
      n.k = kind === 'list' ? 'list' : 'scroll';
      n.scroll = { cw: el.scrollWidth, ch: el.scrollHeight, sx: el.scrollLeft, sy: el.scrollTop };
    } else if (kind) n.k = kind;
    // Registered "text"/"image" wrappers can hold several styled children: keep those visible.
    if (n.k === 'text' && !hasOwnText(el)) n.k = 'view';
    if (n.k === 'view' && hasOwnText(el)) n.k = /icon|awesome|feather|glyph/i.test(cs.fontFamily) ? 'icon' : 'text';
    if (n.k === 'text') {
      n.fg = cssColor(cs.color);
      n.fs = px(cs.fontSize);
      n.fw = Number(cs.fontWeight) || 400;
      n.ta = cs.textAlign === 'center' ? 'c' : cs.textAlign === 'right' || cs.textAlign === 'end' ? 'r' : 'l';
      Object.assign(n, lines(el, box.w));
      return n;
    }
    if (n.k !== 'image' && n.k !== 'icon') n.children = [...el.children].map(read).filter((c): c is SourceNode => c !== null);
    return n;
  };
  return read(root);
}
