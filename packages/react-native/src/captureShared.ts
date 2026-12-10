import type { TreeKind } from '@pixelfree/core';

const BUTTON_ROLES = new Set(['button', 'link', 'tab', 'menuitem', 'imagebutton', 'togglebutton', 'checkbox', 'radio']);
export const isButtonRole = (role: unknown) => typeof role === 'string' && BUTTON_ROLES.has(role);

/** What a registered component is drawn as; `undefined` keeps what the toolkit says. */
export function kindOf(kind: string | undefined): TreeKind | undefined {
  return kind === 'button' || kind === 'text' || kind === 'image' || kind === 'input' || kind === 'list' ? kind : undefined;
}
