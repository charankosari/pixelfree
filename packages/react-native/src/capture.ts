/**
 * Reads the live screen into protocol §4e source nodes: boxes, colours, radii, font metrics.
 * Never reads characters, image sources, labels or input values.
 */
import type { Box, SourceNode } from '@pixelfree/core';
import { captureFabric, fabricBox, fabricScroll } from './captureFabric';
import { captureWeb, isDomElement, webBox, webScroll } from './captureWeb';

/** null when this runtime cannot be read (then only registered components are tracked). */
export function captureSource(rootView: unknown): SourceNode | null {
  return isDomElement(rootView) ? captureWeb(rootView) : captureFabric(rootView);
}

export function liveBox(handle: unknown): Box | null {
  return isDomElement(handle) ? webBox(handle) : fabricBox(handle);
}

export function liveScroll(handle: unknown): { x: number; y: number } | null {
  return isDomElement(handle) ? webScroll(handle) : fabricScroll(handle);
}
