/**
 * Reads the live screen into protocol §4e source nodes: boxes, colours, radii, font metrics.
 * Never reads characters, image sources, labels or input values.
 */
import type { Box, SourceNode } from '@pixelfree/core';
import { Platform } from 'react-native';
import { captureFabric, fabricBox, fabricScroll } from './captureFabric';
import { captureWeb, isDomElement, webBox, webScroll } from './captureWeb';

/**
 * React Native defines its own global `HTMLElement` on phones, and native views are instances
 * of it. So `instanceof` alone does not mean "this is a browser".
 */
const isWeb = (v: unknown): v is HTMLElement => Platform.OS === 'web' && isDomElement(v);

/** null when this runtime cannot be read (then only registered components are tracked). */
export function captureSource(rootView: unknown): SourceNode | null {
  return isWeb(rootView) ? captureWeb(rootView) : captureFabric(rootView);
}

export function liveBox(handle: unknown): Box | null {
  return isWeb(handle) ? webBox(handle) : fabricBox(handle);
}

export function liveScroll(handle: unknown): { x: number; y: number } | null {
  return isWeb(handle) ? webScroll(handle) : fabricScroll(handle);
}
