import { describe, expect, it } from 'vitest';
import { expoRouterScreenId, toScreenId } from '../src/screenId';

describe('screen ids', () => {
  it('sanitizes route names', () => {
    expect(toScreenId('Product Details')).toBe('Product_Details');
    expect(toScreenId('  ')).toBeNull();
    expect(toScreenId('x'.repeat(200))).toHaveLength(128);
  });
  it('maps expo-router segments without leaking params', () => {
    expect(expoRouterScreenId(['(tabs)', 'product', '[id]'])).toBe('product/:id');
    expect(expoRouterScreenId(['docs', '[...slug]'])).toBe('docs/:...slug');
    expect(expoRouterScreenId(['(tabs)'])).toBe('index');
    expect(expoRouterScreenId([])).toBe('index');
  });
});
