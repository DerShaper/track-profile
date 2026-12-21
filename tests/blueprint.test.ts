import { describe, expect, it } from 'vitest';
import { buildBlueprint, contours, detectBerms, detectFeatures, RoutePath, simplify, toDxf, toSvg, type BlueprintOptions, type RouteSample } from '../src/blueprint';

/** Straight route along x with the given height function. */
function straight(length: number, height: (d: number) => number, step = 0.05): RouteSample[] {
  const out: RouteSample[] = [];
  for (let d = 0; d <= length + 1e-9; d += step) out.push({ x: d, z: 0, distance: d, height: height(d) });
  return out;
}

/** Trapezoid bump: rises over `up` m, flat for `top` m, falls over `down` m, starting at `at`. */
function bump(at: number, up: number, top: number, down: number, h: number) {
  return (d: number) => {
    const s = d - at;
    if (s <= 0 || s >= up + top + down) return 0;
    if (s < up) return (s / up) * h;
    if (s < up + top) return h;
    return h * (1 - (s - up - top) / down);
  };
}

const OPTIONS: BlueprintOptions = {
  paper: 'A3', orientation: 'landscape', scale: 0, rotation: 0, north: 0,
  features: true, featureLabels: true, berms: true, dimensions: true, stations: 10, flank: 1, featureTable: true,
  title: 'Testplan', siteName: 'Pumptrack', address: '', date: '21.12.2026', scanDate: '',
};

describe('feature detection', () => {
  it('finds a table on a sloping trail with its edges', () => {
    // 5 % downhill with a 1.5 m table: 3 m take-off, 4 m deck, 5 m landing, starting at 20 m.
    const table = bump(20, 3, 4, 5, 1.5);
    const features = detectFeatures(straight(60, (d) => -0.05 * d + table(d)));
    expect(features).toHaveLength(1);
    const f = features[0];
    expect(f.kind).toBe('table');
    expect(f.height).toBeGreaterThan(1.2);
    expect(f.height).toBeLessThan(1.7);
    expect(f.start).toBeGreaterThan(18);
    expect(f.start).toBeLessThan(21);
    expect(f.end).toBeGreaterThan(31);
    expect(f.end).toBeLessThan(34);
    // Base, lip, deck end, landing base.
    expect(f.breaks.length).toBeGreaterThanOrEqual(4);
    const lip = f.breaks.find((b) => Math.abs(b.d - 23) < 0.6);
    expect(lip).toBeTruthy();
    expect(lip!.e).toBeGreaterThan(1);
  });

  it('groups closely spaced bumps into whoops and ignores a plain slope', () => {
    const whoops = (d: number) => (d > 10 && d < 25 ? 0.5 * Math.abs(Math.sin(((d - 10) / 3) * Math.PI)) : 0);
    const features = detectFeatures(straight(40, (d) => -0.1 * d + whoops(d)));
    expect(features).toHaveLength(1);
    expect(features[0].kind).toBe('whoops');
    expect(features[0].crests).toBeGreaterThanOrEqual(3);
    expect(detectFeatures(straight(40, (d) => -0.12 * d))).toHaveLength(0);
  });

  it('recognises a steep kicker', () => {
    const features = detectFeatures(straight(30, bump(10, 2, 0.2, 3, 1.2)));
    expect(features).toHaveLength(1);
    expect(features[0].kind).toBe('kicker');
  });
});

describe('berms', () => {
  it('finds a banked left turn with its outer side on the right', () => {
    // Quarter circle radius 8 m turning left (counter-clockwise), banked: outside (larger radius) higher.
    const R = 8;
    const pts: { x: number; y: number; distance: number }[] = [];
    for (let i = 0; i <= 200; i++) {
      const a = (i / 200) * Math.PI;
      pts.push({ x: R * Math.sin(a), y: R - R * Math.cos(a), distance: R * a });
    }
    const path = new RoutePath(pts);
    const heightAt = (p: { x: number; y: number }) => (Math.hypot(p.x, p.y - R) - R) * 0.6;
    const berms = detectBerms(path, 2, heightAt);
    expect(berms).toHaveLength(1);
    expect(berms[0].side).toBe(-1);
    expect(berms[0].angle).toBeGreaterThan(25);
    expect(berms[0].end - berms[0].start).toBeGreaterThan(15);
    // Flat: no berm.
    expect(detectBerms(path, 2, () => 0)).toHaveLength(0);
  });
});

describe('contours', () => {
  it('traces a cone as closed rings', () => {
    const n = 41;
    const h = new Float32Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) h[j * n + i] = 10 - Math.hypot(i - 20, j - 20) * 0.5;
    const lines = contours({ x0: 0, z0: 0, cell: 1, nx: n, nz: n, h }, 1, 0);
    const ring = lines.find((c) => c.level === 8);
    expect(ring).toBeTruthy();
    const first = ring!.points[0];
    const last = ring!.points[ring!.points.length - 1];
    expect(Math.hypot(first.x - last.x, first.z - last.z)).toBeLessThan(1e-3);
    for (const p of ring!.points) expect(Math.hypot(p.x - 20, p.z - 20)).toBeCloseTo(4, 0);
  });
});

describe('sheet', () => {
  const route = {
    id: 'r', name: 'Line A', width: 2,
    points: straight(60, () => 0).map((s) => ({ x: s.x, y: 0, distance: s.distance })),
    features: [{ ...detectFeatures(straight(60, bump(20, 3, 4, 5, 1.5)))[0], no: 1, name: 'Table' }],
    berms: [],
  };
  const input = { routes: [route], areas: [], contours: [], zeroNote: 'Höhen relativ zur lokalen Null' };

  it('picks the smallest standard scale that fits and maps metres to millimetres', () => {
    const bp = buildBlueprint(input, OPTIONS);
    // 60 m on A3 landscape (about 390 mm of drawing width): 1:200 fits (300 mm), 1:100 does not.
    expect(bp.scale).toBe(200);
    const a = bp.toPaper({ x: 0, y: 0 });
    const b = bp.toPaper({ x: 10, y: 0 });
    expect(b.x - a.x).toBeCloseTo(50);
    const up = bp.toPaper({ x: 0, y: 1 });
    expect(up.y).toBeLessThan(a.y);
  });

  it('writes SVG in millimetres and DXF in metres with layers', () => {
    const bp = buildBlueprint(input, OPTIONS);
    const svg = toSvg(bp);
    expect(svg).toContain('width="420mm" height="297mm"');
    expect(svg).toContain('inkscape:label="Kontur"');
    expect(svg).toContain('1 Table');
    expect(svg).toContain('1:200');
    const dxf = new TextDecoder('latin1').decode(toDxf(bp, 'Testplan'));
    expect(dxf).toContain('AC1009');
    for (const layer of ['KONTUR', 'MITTELLINIE', 'FEATURES', 'BEMASSUNG']) expect(dxf).toContain(`\r\n${layer}\r\n`);
    expect(dxf.trim().endsWith('EOF')).toBe(true);
    // Track edges at ±1 m (width 2 m) in metres.
    expect(dxf).toMatch(/\r\n20\r\n1\r\n/);
    // Umlauts survive as Windows-1252.
    expect(toDxf(bp, 'Übung').includes(0xdc)).toBe(true);
  });

  it('turns the drawing', () => {
    const bp = buildBlueprint(input, { ...OPTIONS, rotation: 90 });
    // Turned clockwise by 90°: the route now runs downwards on the sheet.
    const a = bp.toPaper(bp.rotate({ x: 0, y: 0 }));
    const b = bp.toPaper(bp.rotate({ x: 10, y: 0 }));
    expect(b.y - a.y).toBeCloseTo(10 * 1000 / bp.scale);
    expect(Math.abs(b.x - a.x)).toBeLessThan(1e-6);
  });

  it('simplifies straight polylines to their ends', () => {
    const pts = Array.from({ length: 50 }, (_, i) => ({ x: i, y: 0 }));
    expect(simplify(pts, 0.01)).toHaveLength(2);
  });
});

describe('features in berms', () => {
  it('drops bumps that lie inside a berm', async () => {
    const { withoutBerms } = await import('../src/blueprint');
    const f = { start: 10, end: 20, breaks: [], height: 0.8, crests: 1, kind: 'wave' as const };
    expect(withoutBerms([f], [{ start: 9, end: 22, side: 1, angle: 25 }])).toHaveLength(0);
    expect(withoutBerms([f], [{ start: 30, end: 40, side: 1, angle: 25 }])).toHaveLength(1);
  });
});
