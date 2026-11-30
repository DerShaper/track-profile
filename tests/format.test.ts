import { describe, expect, it } from 'vitest';
import { dimensionText, formatHeight, formatMetres, num, roundToStep } from '../src/chart';

describe('German number format', () => {
  it('uses a decimal comma and avoids negative zero', () => {
    expect(num(4.623)).toBe('4,62');
    expect(num(-0.001)).toBe('0,00');
    expect(num(12.5, 1)).toBe('12,5');
    expect(formatMetres(82.333)).toBe('82,33 m');
    expect(formatHeight(1.4)).toBe('+1,40 m');
  });

  it('shows dimension values in 5 cm steps', () => {
    expect(roundToStep(4.62)).toBeCloseTo(4.6);
    expect(roundToStep(1.475)).toBeCloseTo(1.5);
    expect(dimensionText({ id: 'a', kind: 'horizontal', a: { d: 0, h: 0 }, b: { d: 5.07, h: 0 }, at: { d: 0, h: 1 } }, 0)).toBe('5,05 m');
    expect(dimensionText({ id: 'b', kind: 'vertical', a: { d: 0, h: 0 }, b: { d: 0, h: 1.41 }, at: { d: 1, h: 0 } }, 0)).toBe('1,40 m');
    expect(dimensionText({ id: 'c', kind: 'height', a: { d: 0, h: 3.33 }, b: { d: 0, h: 3.33 }, at: { d: 1, h: 4 } }, 1)).toBe('+2,35 m');
  });
});
