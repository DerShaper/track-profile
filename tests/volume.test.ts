import { describe, expect, it } from 'vitest';
import { computeVolume, fitPlane, pointInPolygon } from '../src/volume';

const square = (a: number, b: number) => [{ x: a, z: a }, { x: b, z: a }, { x: b, z: b }, { x: a, z: b }];

describe('volume', () => {
  it('finds points inside a polygon', () => {
    expect(pointInPolygon(5, 5, square(0, 10))).toBe(true);
    expect(pointInPolygon(11, 5, square(0, 10))).toBe(false);
  });

  it('fits a plane exactly', () => {
    const plane = fitPlane([{ x: 0, z: 0, h: 1 }, { x: 10, z: 0, h: 2 }, { x: 0, z: 10, h: 3 }, { x: 10, z: 10, h: 4 }]);
    expect(plane(5, 5)).toBeCloseTo(2.5);
    expect(plane(10, 0)).toBeCloseTo(2);
  });

  it('measures a box-shaped hill on flat ground', () => {
    const heightAt = (x: number, z: number) => (x >= 0 && x <= 10 && z >= 0 && z <= 10 ? 2 : 0);
    const result = computeVolume(square(-5, 15), heightAt, { kind: 'plane' });
    expect(result.area).toBeCloseTo(400, 0);
    expect(result.fill).toBeGreaterThan(195);
    expect(result.fill).toBeLessThan(205);
    expect(result.cut).toBeCloseTo(0);
    expect(result.maxAbove).toBeCloseTo(2);
  });

  it('measures a hill on a slope against the plane through the edge', () => {
    const slope = (x: number) => 0.2 * x;
    const cone = (x: number, z: number) => Math.max(0, 3 - Math.hypot(x - 10, z - 10) * 0.6);
    const heightAt = (x: number, z: number) => slope(x) + cone(x, z);
    const result = computeVolume(square(0, 20), heightAt, { kind: 'plane' });
    // Cone: radius 5 m, height 3 m → π·r²·h/3 ≈ 78.5 m³
    expect(result.fill).toBeGreaterThan(76);
    expect(result.fill).toBeLessThan(81);
    expect(result.cut).toBeLessThan(0.5);
  });

  it('uses a fixed level and reports terrain below it separately', () => {
    const result = computeVolume(square(0, 10), () => 1, { kind: 'level', height: 1.5 });
    expect(result.fill).toBeCloseTo(0);
    expect(result.cut).toBeCloseTo(50, 0);
  });

  it('reports holes in the scan', () => {
    const result = computeVolume(square(0, 10), (x) => (x < 5 ? 1 : null), { kind: 'level', height: 0 });
    expect(result.missing).toBeCloseTo(0.5, 1);
    expect(result.fill).toBeCloseTo(50, 0);
  });
});

describe('earthworks', () => {
  it('treats the measured volume as compacted by default', async () => {
    const { earthworks } = await import('../src/volume');
    const result = earthworks(90);
    expect(result.compacted).toBeCloseTo(90);
    expect(result.loose).toBeCloseTo(99.9);
    expect(result.bank).toBeCloseTo(79.92);
    expect(result.trips[0]).toMatchObject({ name: '3-Achs-Kipper', min: 15, max: 20 });
    expect(result.trips[3]).toMatchObject({ min: 5, max: 7 });
  });

  it('handles grown ground and a loose heap', async () => {
    const { earthworks } = await import('../src/volume');
    expect(earthworks(80, 'bank').loose).toBeCloseTo(100);
    const heap = earthworks(100, 'loose');
    expect(heap.loose).toBeCloseTo(100);
    expect(heap.bank).toBeCloseTo(80);
    expect(heap.compacted).toBeCloseTo(100 / 1.11);
  });
});

describe('excluded parts', () => {
  it('leaves out a building inside the area', () => {
    const heightAt = (x: number, z: number) => (x >= 4 && x <= 6 && z >= 4 && z <= 6 ? 5 : x >= 0 && x <= 10 && z >= 0 && z <= 10 ? 1 : 0);
    const square = (a: number, b: number) => [{ x: a, z: a }, { x: b, z: a }, { x: b, z: b }, { x: a, z: b }];
    const all = computeVolume(square(-2, 12), heightAt, { kind: 'plane' });
    const without = computeVolume(square(-2, 12), heightAt, { kind: 'plane' }, 100000, [square(3.5, 6.5)]);
    // 10×10×1 = 100 m³ hill; the 2×2 building adds 4×4 = 16 m³; the 3×3 cut-out removes 9 m³ of hill and the building.
    expect(all.fill).toBeCloseTo(116, 0);
    expect(without.fill).toBeCloseTo(91, 0);
    expect(without.excluded).toBeCloseTo(9, 0);
    expect(without.area).toBeCloseTo(196 - 9, 0);
  });
});
