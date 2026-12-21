import { describe, expect, it } from 'vitest';
import { buildBlueprint, contours, detectBerms, detectFeatures, featureTemplate, mergeFeatures, RoutePath, simplify, toDxf, toSvg, type BlueprintOptions, type BlueprintRoute, type RouteSample } from '../src/blueprint';
import { curveLength, insertionIndex, sampleRoute } from '../src/profile';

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
  features: true, centerline: true, throughStart: 'dashed', featureLabels: true, berms: true, dimensions: true, stations: 10, flank: 1, featureTable: true,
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
  const route: BlueprintRoute = {
    id: 'r', name: 'Line A', width: 2, closed: false, role: 'track',
    points: straight(60, () => 0).map((s) => ({ x: s.x, y: 0, distance: s.distance })),
    features: [{ kind: 'table', start: 20, end: 32, height: 1.5, count: 0, no: 1, name: 'Table' }, { kind: 'whoops', start: 40, end: 50, height: 0.5, count: 4, no: 2, name: 'Whoops' }],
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

describe('route settings and features set by hand', () => {
  it('replaces a recognised feature with the one set by hand at the same place', () => {
    const detected = [{ kind: 'wave' as const, start: 10, end: 16, height: 0.8, count: 0 }, { kind: 'kicker' as const, start: 30, end: 34, height: 1, count: 0 }];
    const merged = mergeFeatures(detected, [{ id: 'a', kind: 'table', start: 9, end: 17, height: 1.2, name: 'Big Table' }]);
    expect(merged.map((m) => m.feature.kind)).toEqual(['table', 'kicker']);
    expect(merged[0].edit?.id).toBe('a');
    const hidden = mergeFeatures(detected, [{ id: 'b', kind: 'kicker', start: 30, end: 34, height: 1, hidden: true }]);
    expect(hidden.find((m) => m.feature.start === 30)?.hidden).toBe(true);
    // A jump set by hand in a curve keeps the recognised berm there.
    const berm = { kind: 'berm' as const, start: 40, end: 60, height: 1, count: 0 };
    expect(mergeFeatures([berm], [{ id: 'c', kind: 'table', start: 45, end: 55, height: 1 }]).map((m) => m.feature.kind)).toEqual(['berm', 'table']);
    // Turning the berm itself into something else replaces it.
    expect(mergeFeatures([berm], [{ id: 'd', kind: 'wave', start: 40, end: 60, height: 1, from: 'berm' }]).map((m) => m.feature.kind)).toEqual(['wave']);
  });

  it('draws each feature type with its own outline', () => {
    expect(featureTemplate('kicker', 4)).toHaveLength(1);
    expect(featureTemplate('gap', 10)).toHaveLength(2);
    // Double: two crests with heavy lip lines.
    expect(featureTemplate('double', 10)[0].filter((e) => e.heavy)).toHaveLength(2);
    // Whoops: one crest per bump.
    expect(featureTemplate('whoops', 10, 5)[0].filter((e) => e.e === 1)).toHaveLength(5);
    expect(featureTemplate('berm', 10)).toHaveLength(0);
  });

  it('samples a loop back to its first point', () => {
    const square = [{ x: 0, z: 0 }, { x: 10, z: 0 }, { x: 10, z: 10 }, { x: 0, z: 10 }];
    const open = sampleRoute(square, 0.1, () => 0).samples;
    const loop = sampleRoute(square, 0.1, () => 0, 20000, true).samples;
    expect(loop[loop.length - 1].x).toBeCloseTo(0, 3);
    expect(loop[loop.length - 1].z).toBeCloseTo(0, 3);
    expect(loop[loop.length - 1].distance).toBeGreaterThan(open[open.length - 1].distance + 8);
    expect(curveLength(square, true)).toBeCloseTo(loop[loop.length - 1].distance, 0);
    // Clicking the closing part of a loop appends a point.
    expect(insertionIndex([0, 10, 20, 30], 35, true)).toBe(4);
    expect(insertionIndex([0, 10, 20, 30], 35)).toBe(3);
  });

  it('draws a loop with a chequered finish line and a start straight with a gate', () => {
    const ring = Array.from({ length: 361 }, (_, i) => {
      const a = (i / 360) * Math.PI * 2;
      return { x: 20 * Math.cos(a), y: 20 * Math.sin(a), distance: 20 * a };
    });
    const loop: BlueprintRoute = { id: 'l', name: 'Loop', width: 3, closed: true, role: 'track', finishAt: 30, points: ring, features: [{ kind: 'berm', start: 10, end: 25, height: 1, count: 0, no: 0, name: 'Anlieger' }] };
    const start: BlueprintRoute = { id: 's', name: 'Startgerade', width: 6, closed: false, role: 'start', points: straight(15, () => 0).map((p) => ({ x: 20 + p.x, y: -15, distance: p.distance })), features: [] };
    const bp = buildBlueprint({ routes: [loop, start], areas: [], contours: [], zeroNote: '' }, OPTIONS);
    const svg = toSvg(bp);
    expect(svg).toContain('>ZIEL<');
    expect(svg).toContain('>START<');
    expect(svg).not.toContain('START / ZIEL');
    expect(bp.plan.filter((p) => p.t === 'fill' && p.layer === 'START_ZIEL').length).toBeGreaterThan(2);
    // Berm: a closed half-moon outline on the BOESCHUNG layer.
    expect(bp.plan.some((p) => p.t === 'line' && p.layer === 'BOESCHUNG' && p.closed)).toBe(true);
  });
});

describe('start straight with edges drawn by hand', () => {
  it('uses the drawn edges and dashes the track inside the start straight', () => {
    // Track along y = 0 from x = 0 to 60; start straight funnel from x = -10 (12 m wide) to x = 20 (4 m wide).
    const track: BlueprintRoute = { id: 't', name: 'Strecke', width: 3, closed: false, role: 'track', points: straight(60, () => 0).map((p) => ({ x: p.x, y: 0, distance: p.distance })), features: [] };
    const start: BlueprintRoute = {
      id: 's', name: 'Startgerade', width: 6, closed: false, role: 'start',
      points: straight(30, () => 0).map((p) => ({ x: p.x - 10, y: 0, distance: p.distance })),
      edges: { left: [{ x: -10, y: 6 }, { x: 20, y: 2 }], right: [{ x: 20, y: -2 }, { x: -10, y: -6 }] },
      features: [],
    };
    const input = { routes: [track, start], areas: [], contours: [], zeroNote: '' };
    const dashed = buildBlueprint(input, OPTIONS);
    const hidden = dashed.plan.filter((p) => p.t === 'line' && p.layer === 'KONTUR_VERDECKT');
    expect(hidden.length).toBe(2);
    // The dashed part ends where the track leaves the start straight (about x = 20 for a 3 m track in a 4 m end).
    for (const h of hidden) if (h.t === 'line') expect(Math.max(...h.pts.map((p) => p.x))).toBeLessThan(21);
    // Drawn edges are used (12 m wide at the gate), the right one turned to run in the direction of travel.
    const gate = dashed.plan.find((p) => p.t === 'line' && p.layer === 'START_ZIEL' && !p.width);
    expect(gate && gate.t === 'line' && Math.hypot(gate.pts[0].x - gate.pts[1].x, gate.pts[0].y - gate.pts[1].y)).toBeCloseTo(12);
    const none = buildBlueprint(input, { ...OPTIONS, throughStart: 'none' });
    expect(none.plan.some((p) => p.t === 'line' && p.layer === 'KONTUR_VERDECKT')).toBe(false);
    // No centre line or stations when switched off.
    const plain = buildBlueprint(input, { ...OPTIONS, centerline: false });
    expect(plain.plan.some((p) => p.layer === 'MITTELLINIE' || p.layer === 'STATIONEN')).toBe(false);
  });
});

describe('loop profile from the finish line', () => {
  it('begins the samples at the start offset and comes back to it', () => {
    const square = [{ x: 0, z: 0 }, { x: 10, z: 0 }, { x: 10, z: 10 }, { x: 0, z: 10 }];
    const plain = sampleRoute(square, 0.1, () => 0, 20000, true).samples;
    const length = plain[plain.length - 1].distance;
    const shifted = sampleRoute(square, 0.1, () => 0, 20000, true, 5).samples;
    // 5 m along the spline from the first point: about the middle of the first side.
    const at5 = plain.find((s) => s.distance >= 5)!;
    expect(Math.hypot(shifted[0].x - at5.x, shifted[0].z - at5.z)).toBeLessThan(0.2);
    expect(shifted[shifted.length - 1].x).toBeCloseTo(shifted[0].x, 3);
    expect(shifted[shifted.length - 1].distance).toBeCloseTo(length, 1);
  });
});
