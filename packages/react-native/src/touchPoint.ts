interface Point {
  pageX: number;
  pageY: number;
}

/**
 * Where a touch happened. Native puts `pageX/pageY` on the event itself; on web
 * (react-native-web) the DOM TouchEvent only has them on `changedTouches`.
 */
export function touchPoint(ne: Partial<Point> & { changedTouches?: ArrayLike<Point> }): Point {
  const src = typeof ne.pageX === 'number' ? ne : ne.changedTouches?.[0];
  return { pageX: src?.pageX ?? NaN, pageY: src?.pageY ?? NaN };
}
