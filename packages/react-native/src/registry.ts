import type { LayoutKind } from '@pixelfree/core';

export interface NodeInfo {
  id?: string;
  kind?: LayoutKind;
  /** Never look inside: drawn as a hatched block. */
  private?: boolean;
}

/** Host view (public instance / DOM element) → what the developer told us about it. */
const registry = new WeakMap<object, NodeInfo>();

export function describeNode(view: unknown, info: NodeInfo): void {
  if (typeof view === 'object' && view !== null) registry.set(view, info);
}

export function nodeInfo(view: unknown): NodeInfo | undefined {
  return typeof view === 'object' && view !== null ? registry.get(view) : undefined;
}
