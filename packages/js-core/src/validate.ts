/**
 * Local validation mirroring protocol/schema/batch.v1.schema.json.
 * Invalid events are dropped entirely, never truncated (protocol §5b).
 */
import { MAX_TREE_NODES } from './tree';
import type { AnalyticsEvent, LayoutNode, Props, TreeNode, Viewport } from './types';

export const LAYOUT_KINDS = new Set(['button', 'text', 'image', 'input', 'list', 'card', 'container', 'other']);
export const MAX_LAYOUT_NODES = 200;

export const IDENT_RE = /^[A-Za-z0-9_.:/-]{1,128}$/;
export const EVENT_NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;
export const PROP_KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;
export const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
export const MAX_PROPS = 20;
export const MAX_PROP_STRING = 128;
const MIN_TS = 1500000000000;
const MAX_TS = 4102444800000;

export const isIdent = (v: unknown): v is string => typeof v === 'string' && IDENT_RE.test(v);
export const isEventName = (v: unknown): v is string => typeof v === 'string' && EVENT_NAME_RE.test(v);
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isUnit = (v: unknown): v is number => isFiniteNumber(v) && v >= 0 && v <= 1;
const isNonNegInt = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;

export function validateProps(props: unknown): props is Props {
  if (typeof props !== 'object' || props === null || Array.isArray(props)) return false;
  const proto = Object.getPrototypeOf(props);
  if (proto !== Object.prototype && proto !== null) return false;
  const keys = Object.keys(props);
  if (keys.length > MAX_PROPS) return false;
  for (const k of keys) {
    if (!PROP_KEY_RE.test(k)) return false;
    const v = (props as Record<string, unknown>)[k];
    if (v === null || typeof v === 'boolean') continue;
    if (typeof v === 'string') {
      if (v.length > MAX_PROP_STRING) return false;
      continue;
    }
    if (isFiniteNumber(v)) continue;
    return false;
  }
  return true;
}

const inRange = (v: unknown, lo: number, hi: number): boolean => isFiniteNumber(v) && v >= lo && v <= hi;

export function validateViewport(v: unknown): v is Viewport {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  if (Object.keys(o).some((k) => k !== 'w' && k !== 'h')) return false;
  return isFiniteNumber(o.w) && o.w > 0 && o.w <= 10000 && isFiniteNumber(o.h) && o.h > 0 && o.h <= 10000;
}

export function validateNodes(nodes: unknown): nodes is LayoutNode[] {
  if (!Array.isArray(nodes) || nodes.length < 1 || nodes.length > MAX_LAYOUT_NODES) return false;
  for (const n of nodes) {
    if (typeof n !== 'object' || n === null) return false;
    const o = n as Record<string, unknown>;
    if (Object.keys(o).some((k) => !['id', 'kind', 'x', 'y', 'w', 'h'].includes(k))) return false;
    if (!isIdent(o.id) || typeof o.kind !== 'string' || !LAYOUT_KINDS.has(o.kind)) return false;
    if (!inRange(o.x, -10, 10) || !inRange(o.y, -10, 10) || !inRange(o.w, 0, 10) || !inRange(o.h, 0, 10)) return false;
  }
  return true;
}

const TREE_KINDS = new Set(['view', 'text', 'image', 'icon', 'input', 'button', 'switch', 'scroll', 'list', 'other']);
const COLOR_RE = /^#[0-9a-f]{8}$/;
const HASH_RE = /^[0-9a-f]{16}$/;
const isColor = (v: unknown) => typeof v === 'string' && COLOR_RE.test(v);
const isInt = (v: unknown, lo: number, hi: number) => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
const TREE_FIELDS: Record<string, (v: unknown) => boolean> = {
  id: isIdent,
  p: (v) => isInt(v, -1, MAX_TREE_NODES - 1),
  k: (v) => typeof v === 'string' && TREE_KINDS.has(v),
  x: (v) => inRange(v, -100000, 100000),
  y: (v) => inRange(v, -100000, 100000),
  w: (v) => inRange(v, 0, 100000),
  h: (v) => inRange(v, 0, 100000),
  bg: isColor,
  fg: isColor,
  bc: isColor,
  r: (v) => inRange(v, 0, 10000),
  bw: (v) => inRange(v, 0, 1000),
  fs: (v) => inRange(v, 0, 1000),
  fw: (v) => isInt(v, 100, 900),
  ta: (v) => v === 'l' || v === 'c' || v === 'r',
  ln: (v) => isInt(v, 0, 10000),
  lw: isUnit,
  o: isUnit,
  cw: (v) => inRange(v, 0, 1000000),
  ch: (v) => inRange(v, 0, 1000000),
  sx: (v) => inRange(v, -1000000, 1000000),
  sy: (v) => inRange(v, -1000000, 1000000),
  m: (v) => typeof v === 'boolean',
};

/** Protocol §4e: exactly one root, parents before children, known fields only. */
export function validateTreeNodes(nodes: unknown): nodes is TreeNode[] {
  if (!Array.isArray(nodes) || nodes.length < 1 || nodes.length > MAX_TREE_NODES) return false;
  return nodes.every((n: unknown, i) => {
    if (typeof n !== 'object' || n === null) return false;
    const o = n as Record<string, unknown>;
    for (const k of ['id', 'p', 'k', 'x', 'y', 'w', 'h']) if (o[k] === undefined) return false;
    for (const [k, v] of Object.entries(o)) if (!TREE_FIELDS[k]?.(v)) return false;
    return i === 0 ? o.p === -1 : (o.p as number) >= 0 && (o.p as number) < i;
  });
}

function validateSamples(v: unknown): boolean {
  return Array.isArray(v) && v.length >= 1 && v.length <= 50 && v.every((s: unknown) => Array.isArray(s) && s.length === 3 && s.every((n) => inRange(n, -1000000, 1000000)));
}

/** Returns null when valid, otherwise a short reason. */
export function validateEvent(e: AnalyticsEvent): string | null {
  if (!UUID_RE.test(e.id)) return 'id';
  if (!UUID_RE.test(e.session_id)) return 'session_id';
  if (!Number.isInteger(e.seq) || e.seq < 1) return 'seq';
  if (!Number.isInteger(e.ts) || e.ts < MIN_TS || e.ts > MAX_TS) return 'ts';
  for (const f of ['screen_id', 'prev_screen_id', 'layout_id', 'target_id'] as const) {
    if (e[f] !== undefined && !isIdent(e[f])) return f;
  }
  if ((e.x === undefined) !== (e.y === undefined)) return 'x_y_pair';
  if (e.x !== undefined && (!isUnit(e.x) || !isUnit(e.y))) return 'x_y_range';
  if (e.max_offset_y !== undefined && !(isFiniteNumber(e.max_offset_y) && e.max_offset_y >= 0)) return 'max_offset_y';
  if (e.duration_ms !== undefined && !isNonNegInt(e.duration_ms)) return 'duration_ms';
  if (e.foreground_ms !== undefined && !isNonNegInt(e.foreground_ms)) return 'foreground_ms';
  if (e.name !== undefined && !isEventName(e.name)) return 'name';
  if (e.props !== undefined && !validateProps(e.props)) return 'props';
  if (e.sensitive !== undefined && typeof e.sensitive !== 'boolean') return 'sensitive';
  if (e.viewport !== undefined && !validateViewport(e.viewport)) return 'viewport';
  if (e.nodes !== undefined && !(e.type === 'screen_tree' ? validateTreeNodes(e.nodes) : validateNodes(e.nodes))) return 'nodes';
  if (e.tree_hash !== undefined && !(typeof e.tree_hash === 'string' && HASH_RE.test(e.tree_hash))) return 'tree_hash';
  if (e.node !== undefined && !isIdent(e.node)) return 'node';
  if (e.nx !== undefined && !isUnit(e.nx)) return 'nx';
  if (e.ny !== undefined && !isUnit(e.ny)) return 'ny';
  if (e.samples !== undefined && !validateSamples(e.samples)) return 'samples';
  if (e.method !== undefined && !['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'OTHER'].includes(e.method)) return 'method';
  if (e.host !== undefined && !(typeof e.host === 'string' && /^[a-z0-9.-]{1,253}$/.test(e.host))) return 'host';
  if (e.route !== undefined && !(typeof e.route === 'string' && /^\/[A-Za-z0-9_.:/-]{0,127}$/.test(e.route))) return 'route';
  if (e.status_class !== undefined && !(Number.isInteger(e.status_class) && e.status_class >= 0 && e.status_class <= 5)) return 'status_class';
  if (e.start_kind !== undefined && e.start_kind !== 'cold' && e.start_kind !== 'warm') return 'start_kind';
  for (const f of ['frames', 'slow_frames', 'frozen_frames'] as const) {
    if (e[f] !== undefined && !isNonNegInt(e[f])) return f;
  }

  switch (e.type) {
    case 'screen_view':
      if (e.screen_id === undefined) return 'screen_id_required';
      break;
    case 'tap':
    case 'scroll_summary':
      if (e.target_id === undefined) return 'target_id_required';
      break;
    case 'custom':
      if (e.name === undefined) return 'name_required';
      break;
    case 'error_summary':
      if (typeof e.error_type !== 'string' || e.error_type.length < 1 || e.error_type.length > 128) return 'error_type';
      if (typeof e.handled !== 'boolean') return 'handled';
      if (e.purpose !== 'diagnostics') return 'purpose';
      break;
    case 'app_background':
      if (e.foreground_ms === undefined) return 'foreground_ms_required';
      break;
    case 'layout_keyframe':
      if (e.screen_id === undefined || e.viewport === undefined || e.nodes === undefined) return 'layout_fields_required';
      if (e.purpose !== 'replay') return 'purpose';
      break;
    case 'screen_tree':
      if (e.screen_id === undefined || e.tree_hash === undefined || e.viewport === undefined || e.nodes === undefined) return 'tree_fields_required';
      if (e.purpose !== 'replay') return 'purpose';
      break;
    case 'scroll_sample':
      if (e.screen_id === undefined || e.node === undefined || e.samples === undefined) return 'scroll_sample_fields_required';
      if (e.purpose !== 'replay') return 'purpose';
      break;
    case 'request_summary':
      if (e.method === undefined || e.host === undefined || e.route === undefined || e.status_class === undefined || e.duration_ms === undefined) return 'request_fields_required';
      if (e.purpose !== 'diagnostics') return 'purpose';
      break;
    case 'startup_summary':
      if (e.duration_ms === undefined || e.start_kind === undefined) return 'startup_fields_required';
      if (e.purpose !== 'diagnostics') return 'purpose';
      break;
    case 'frame_summary':
      if (e.screen_id === undefined || e.frames === undefined || e.slow_frames === undefined || e.frozen_frames === undefined || e.duration_ms === undefined) return 'frame_fields_required';
      if (e.purpose !== 'diagnostics') return 'purpose';
      break;
    case 'session_start':
    case 'app_foreground':
      break;
    default:
      return 'type';
  }
  return null;
}
