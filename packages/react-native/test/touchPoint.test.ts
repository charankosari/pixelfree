import { describe, expect, it } from 'vitest';
import { touchPoint } from '../src/touchPoint';

describe('touchPoint', () => {
  it('reads native events directly', () => {
    expect(touchPoint({ pageX: 10, pageY: 20, changedTouches: [{ pageX: 1, pageY: 2 }] })).toEqual({ pageX: 10, pageY: 20 });
  });
  it('falls back to changedTouches on web', () => {
    expect(touchPoint({ changedTouches: [{ pageX: 50, pageY: 300 }] })).toEqual({ pageX: 50, pageY: 300 });
  });
});
