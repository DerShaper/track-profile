import { describe, expect, it } from 'vitest';
import { angleGeometry, anchorDimension, anchorPoint, reanchorDimension, resolveAnchor, controlPointDistances, dimensionGeometry, fitScale, gridSteps, insertionIndex, measure, sampleRoute } from '../src/profile';

describe('dimensions', () => {
  const a = { d: 0, h: 0 };
  const b = { d: 3, h: 4 };
  it('measures aligned, horizontal and vertical distances', () => {
    expect(dimensionGeometry({ id: '1', kind: 'aligned', a, b, at: a }).value).toBeCloseTo(5);
    expect(dimensionGeometry({ id: '2', kind: 'horizontal', a, b, at: { d: 1, h: 9 } }).value).toBeCloseTo(3);
    expect(dimensionGeometry({ id: '3', kind: 'vertical', a, b, at: { d: -2, h: 1 } }).value).toBeCloseTo(4);
  });
  it('measures the angle of a line against the horizontal', () => {
    // Ramp rising 1 m over 1.732 m: 30°, arc at the lip (the end nearer to `at`).
    const lip = { d: 1.732, h: 1 };
    const g = angleGeometry({ id: '5', kind: 'angle', a, b: lip, at: { d: 2.5, h: 1.2 } });
    expect(g.value).toBeCloseTo(30, 1);
    expect(g.vertex).toEqual(lip);
    expect(g.horizontal).toBe(1);
    expect(g.line.d).toBeGreaterThan(0);
    expect(g.line.h).toBeGreaterThan(0);
    expect(dimensionGeometry({ id: '5', kind: 'angle', a, b: lip, at: { d: 2.5, h: 1.2 } }).value).toBeCloseTo(30, 1);
    // Downhill lines report the same unsigned angle; the arc follows the side of `at`.
    const down = angleGeometry({ id: '6', kind: 'angle', a: { d: 0, h: 1 }, b: { d: 1, h: 0 }, at: { d: -0.5, h: 1.1 } });
    expect(down.value).toBeCloseTo(45);
    expect(down.horizontal).toBe(-1);
  });
  it('reports the absolute height for height markers', () => {
    const g = dimensionGeometry({ id: '4', kind: 'height', a: { d: 2, h: 7.5 }, b: { d: 2, h: 7.5 }, at: { d: 4, h: 9 } });
    expect(g.value).toBeCloseTo(7.5);
    expect(g.end).toEqual({ d: 4, h: 9 });
  });
  it('places the dimension line through the offset point', () => {
    const horizontal = dimensionGeometry({ id: '2', kind: 'horizontal', a, b, at: { d: 1, h: 9 } });
    expect(horizontal.start).toEqual({ d: 0, h: 9 });
    expect(horizontal.end).toEqual({ d: 3, h: 9 });
    const aligned = dimensionGeometry({ id: '1', kind: 'aligned', a: { d: 0, h: 0 }, b: { d: 10, h: 0 }, at: { d: 4, h: 2 } });
    expect(aligned.start.h).toBeCloseTo(2);
    expect(aligned.end.d).toBeCloseTo(10);
    expect(aligned.end.h).toBeCloseTo(2);
  });
});

describe('profile grid', () => {
  it('reaches a 10 cm minor grid when zoomed in and never goes finer', () => {
    expect(gridSteps(200).minor).toBeCloseTo(0.1);
    expect(gridSteps(5000).minor).toBeCloseTo(0.1);
    expect(gridSteps(5000).major).toBeCloseTo(0.1);
  });
  it('always uses a minor step that divides the major step', () => {
    for (const scale of [0.5, 1, 3, 7, 16, 25, 40, 60, 120, 333, 800]) {
      const { major, minor } = gridSteps(scale);
      expect(Math.abs(major / minor - Math.round(major / minor))).toBeLessThan(1e-6);
      expect(minor).toBeLessThanOrEqual(major);
    }
  });
});

describe('dimension anchoring', () => {
  const terrain = (x: number) => (x > 20 && x < 24 ? 1 : 0); // a 1 m "jump" between x = 20 and 24
  it('keeps dimensions on the same terrain feature when the route start moves', () => {
    const before = sampleRoute([{ x: 10, z: 0 }, { x: 40, z: 0 }], 0.1, terrain).samples;
    const dim = anchorDimension(before, { id: 'd', kind: 'horizontal', a: { d: 10, h: 1 }, b: { d: 14, h: 1 }, at: { d: 10, h: 3 } });
    const after = sampleRoute([{ x: 0, z: 0 }, { x: 40, z: 0 }], 0.1, terrain).samples; // route extended 10 m at the start
    const moved = reanchorDimension(after, dim);
    expect(moved.a.d).toBeCloseTo(20, 1);
    expect(moved.b.d).toBeCloseTo(24, 1);
    expect(moved.a.h).toBeCloseTo(1, 5);
    expect(moved.at.d).toBeCloseTo(20, 1);
    expect(moved.at.h).toBeCloseTo(3, 5);
  });
  it('keeps points above the terrain at the same height above it', () => {
    const samples = sampleRoute([{ x: 0, z: 0 }, { x: 10, z: 0 }], 0.1, () => 2).samples;
    const anchor = anchorPoint(samples, { d: 5, h: 3.5 });
    expect(anchor.dh).toBeCloseTo(1.5);
    expect(resolveAnchor(samples, anchor, 5).h).toBeCloseTo(3.5);
  });
});

describe('route editing', () => {
  it('finds the segment to insert a point into', () => {
    const distances = controlPointDistances([{ x: 0, z: 0 }, { x: 10, z: 0 }, { x: 20, z: 0 }]);
    expect(distances[1]).toBeCloseTo(10, 1);
    expect(insertionIndex(distances, 5)).toBe(1);
    expect(insertionIndex(distances, 15)).toBe(2);
  });
});

describe('terrain profiles', () => {
  it('samples a route in horizontal metres, independent of elevation', () => {
    const result = sampleRoute([{ x: 0, z: 0 }, { x: 10, z: 0 }], 1, (x) => 2 * x + 3);
    expect(result.samples).toHaveLength(11);
    expect(result.samples[10].distance).toBeCloseTo(10, 5);
    expect(result.samples[10].height).toBeCloseTo(23, 5);
    const measurement = measure(result.samples, 0, 10);
    expect(measurement?.horizontal).toBeCloseTo(10, 5);
    expect(measurement?.height).toBeCloseTo(20, 5);
    expect(measurement?.surface).toBeCloseTo(Math.sqrt(500), 5);
    expect(measurement?.gradient).toBeCloseTo(200, 5);
    expect(measure(result.samples, 10, 0)?.height).toBeCloseTo(-20, 5);
    expect(measure(result.samples, 10, 0)?.gradient).toBeCloseTo(-200, 5);
  });

  it('retains holes and refuses measurements across them', () => {
    const { samples } = sampleRoute([{ x: 0, z: 0 }, { x: 10, z: 0 }], 1, (x) => x > 4 && x < 6 ? null : x);
    expect(samples.some((sample) => sample.height === null)).toBe(true);
    expect(measure(samples, 0, samples.length - 1)).toBeNull();
    expect(measure(samples, 0, 2)?.height).toBeCloseTo(2, 5);
    expect(measure(samples, 0, 0)?.gradient).toBeNull();
  });

  it('reports the effective spacing when the sample cap is reached', () => {
    const result = sampleRoute([{ x: 0, z: 0 }, { x: 100, z: 0 }], 0.1, () => 1, 11);
    expect(result.limited).toBe(true);
    expect(result.samples).toHaveLength(11);
    expect(result.spacing).toBeCloseTo(10);
  });

  it('fits a shared horizontal and vertical scale to the available area', () => {
    expect(fitScale(800, 200, 100, -10, 40)).toBe(4);
    expect(fitScale(800, 200, 200, 0, 10)).toBe(4);
  });
});
