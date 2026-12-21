/**
 * Track map ("Blueprint") from the drawn routes: a true-to-scale top view in the style of a hand-drawn
 * track plan. Routes become a double line with the track width and a dash-dot centre line; jumps, waves
 * and berms are recognised from the scan and drawn with their edges; dimensions, stations, a scale bar,
 * a north arrow and a title block complete the sheet. Output as SVG (millimetres on paper, prints to
 * scale) and as DXF (metres, one layer per kind of line).
 *
 * Coordinates: the scan's x/z plane is drawn with x to the right and -z up ("plan" coordinates in metres,
 * y up). The whole drawing can be turned clockwise by `rotation`.
 */

export interface PlanPoint { x: number; y: number }

/** A route sample as the app produces it: model x/z, horizontal distance along the route and height. */
export interface RouteSample { x: number; z: number; distance: number; height: number | null }

// ---------------------------------------------------------------- profile analysis

export type FeatureKind = 'kicker' | 'table' | 'double' | 'triple' | 'gap' | 'stepup' | 'stepdown' | 'wave' | 'rhythm' | 'whoops' | 'drop' | 'berm' | 'other';

/** Feature types in the order offered in the dialog, with their German names. */
export const FEATURE_NAMES: Record<FeatureKind, string> = {
  kicker: 'Sprung',
  table: 'Table',
  double: 'Double',
  triple: 'Triple',
  gap: 'Gap',
  stepup: 'Step-up',
  stepdown: 'Step-down',
  wave: 'Welle',
  rhythm: 'Wellen',
  whoops: 'Whoops',
  drop: 'Drop',
  berm: 'Anlieger',
  other: 'Sonstiges',
};
export const FEATURE_KINDS = Object.keys(FEATURE_NAMES) as FeatureKind[];

/** An edge across the track: distance along the route and height above the surrounding ground there. */
export interface BreakLine { d: number; e: number }

export interface ProfileFeature {
  start: number;
  end: number;
  /** Edges across the track (start and end included), where the slope changes. */
  breaks: BreakLine[];
  /** Highest point above the surrounding ground (m). */
  height: number;
  crests: number;
  kind: FeatureKind;
}

export interface Berm {
  start: number;
  end: number;
  /** Outer (raised) side of the track: 1 = left, -1 = right in the direction of travel. */
  side: 1 | -1;
  /** Mean bank angle (degrees). */
  angle: number;
}

const STEP = 0.25;

/** Heights resampled every STEP metres; null where the route has no scan. */
function resample(samples: RouteSample[]): { d: number[]; h: (number | null)[] } {
  const d: number[] = [];
  const h: (number | null)[] = [];
  if (samples.length < 2) return { d, h };
  const length = samples[samples.length - 1].distance;
  let j = 0;
  for (let s = 0; s <= length + 1e-9; s += STEP) {
    while (j < samples.length - 2 && samples[j + 1].distance < s) j++;
    const a = samples[j];
    const b = samples[j + 1];
    d.push(s);
    if (a.height === null || b.height === null) { h.push(null); continue; }
    const t = b.distance > a.distance ? Math.min(Math.max((s - a.distance) / (b.distance - a.distance), 0), 1) : 0;
    h.push(a.height + (b.height - a.height) * t);
  }
  return { d, h };
}

/** Moving average over ±`half` entries; the window is cut at the ends. */
function movingAverage(values: number[], half: number): number[] {
  const prefix = [0];
  for (const v of values) prefix.push(prefix[prefix.length - 1] + v);
  return values.map((_, i) => {
    const lo = Math.max(0, i - half);
    const hi = Math.min(values.length - 1, i + half);
    return (prefix[hi + 1] - prefix[lo]) / (hi - lo + 1);
  });
}

/**
 * Ground under the features: a lower envelope of the profile. Smoothing the profile clipped to the
 * previous estimate repeatedly lets the estimate sink below bumps while it follows the general slope.
 */
export function groundLine(h: number[], window = 12): number[] {
  const half = Math.max(1, Math.round(window / 2 / STEP));
  // Each pass mirrors its input through the end points, so a slope continues straight past the ends.
  const smooth = (v: number[]) => {
    const n = v.length;
    const pad = Math.min(half, n - 1);
    const padded = [
      ...Array.from({ length: pad }, (_, i) => 2 * v[0] - v[pad - i]),
      ...v,
      ...Array.from({ length: pad }, (_, i) => 2 * v[n - 1] - v[n - 2 - i]),
    ];
    return movingAverage(padded, half).slice(pad, pad + n);
  };
  let base = smooth(h);
  for (let k = 0; k < 8; k++) base = smooth(h.map((v, i) => Math.min(v, base[i])));
  return base;
}

/** Douglas–Peucker on a profile (d, h); returns the indices kept. */
function simplifyProfile(d: number[], h: number[], from: number, to: number, tolerance: number): number[] {
  const keep = new Set<number>([from, to]);
  const stack: [number, number][] = [[from, to]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let worst = -1;
    let index = -1;
    for (let i = a + 1; i < b; i++) {
      const t = (d[i] - d[a]) / (d[b] - d[a] || 1);
      const dev = Math.abs(h[i] - (h[a] + (h[b] - h[a]) * t));
      if (dev > worst) { worst = dev; index = i; }
    }
    if (worst > tolerance && index > 0) { keep.add(index); stack.push([a, index], [index, b]); }
  }
  return [...keep].sort((x, y) => x - y);
}

/** Number of distinct peaks (each rising at least `prominence` above the lower of its two side minima). */
function countCrests(e: number[], prominence: number): number {
  const peaks: number[] = [];
  for (let i = 1; i < e.length - 1; i++) {
    if (e[i] >= e[i - 1] && e[i] > e[i + 1]) peaks.push(i);
  }
  let count = 0;
  for (const p of peaks) {
    let left = e[p];
    for (let i = p - 1; i >= 0 && e[i] <= e[p]; i--) left = Math.min(left, e[i]);
    let right = e[p];
    for (let i = p + 1; i < e.length && e[i] <= e[p]; i++) right = Math.min(right, e[i]);
    if (e[p] - Math.max(left, right) >= prominence) count++;
  }
  return Math.max(count, 1);
}

export interface FeatureOptions {
  /** Smallest height above the surrounding ground that counts as a feature (m). */
  minHeight: number;
}

/**
 * Jumps, tables, waves and whoops along a route, from its height profile: regions standing above the
 * surrounding ground, with an edge wherever the slope changes noticeably.
 */
export function detectFeatures(samples: RouteSample[], options: FeatureOptions = { minHeight: 0.3 }): ProfileFeature[] {
  const { d, h } = resample(samples);
  const features: ProfileFeature[] = [];
  let i = 0;
  while (i < h.length) {
    if (h[i] === null) { i++; continue; }
    let j = i;
    while (j + 1 < h.length && h[j + 1] !== null) j++;
    if (d[j] - d[i] >= 4) features.push(...featuresInRun(d.slice(i, j + 1), h.slice(i, j + 1) as number[], options));
    i = j + 1;
  }
  return features;
}

function featuresInRun(d: number[], raw: number[], options: FeatureOptions): ProfileFeature[] {
  const h = movingAverage(raw, 1);
  const base = groundLine(h);
  const e = h.map((v, i) => v - base[i]);
  const n = e.length;
  // Regions above the ground, widened to where they meet it.
  const regions: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    if (e[i] <= 0.12) continue;
    let a = i;
    while (a > 0 && e[a - 1] > 0.04 && e[a - 1] <= e[a] + 0.02) a--;
    while (a > 0 && e[a - 1] > 0.04) a--;
    let b = i;
    while (b < n - 1 && e[b + 1] > 0.04) b++;
    regions.push([a, b]);
    i = b;
  }
  // Bumps close together (rhythm sections, whoops) form one feature.
  const merged: [number, number][] = [];
  for (const r of regions) {
    const last = merged[merged.length - 1];
    if (last && d[r[0]] - d[last[1]] < 2.5) last[1] = r[1];
    else merged.push([...r]);
  }
  const result: ProfileFeature[] = [];
  for (const [a0, b0] of merged) {
    const a = Math.max(0, a0 - 1);
    const b = Math.min(n - 1, b0 + 1);
    const slice = e.slice(a, b + 1);
    const height = Math.max(...slice);
    if (height < options.minHeight) continue;
    const kept = simplifyProfile(d, h, a, b, 0.06);
    const breaks: BreakLine[] = [];
    kept.forEach((k, index) => {
      if (index > 0 && index < kept.length - 1) {
        const before = (h[k] - h[kept[index - 1]]) / (d[k] - d[kept[index - 1]]);
        const after = (h[kept[index + 1]] - h[k]) / (d[kept[index + 1]] - d[k]);
        if (Math.abs(after - before) < 0.08) return;
      }
      const edge = index === 0 || index === kept.length - 1;
      breaks.push({ d: d[k], e: edge ? 0 : Math.max(0, e[k]) });
    });
    const crests = countCrests(slice, Math.max(0.15, height * 0.3));
    const length = d[b] - d[a];
    let kind: FeatureKind;
    if (crests >= 3) kind = length / crests < 4.5 ? 'whoops' : 'rhythm';
    else if (crests === 2) kind = 'double';
    else {
      // Flat deck at the top: table. Otherwise a jump when the take-off is steep, else a wave.
      const top = slice.indexOf(height);
      let lo = top;
      let hi = top;
      while (lo > 0 && slice[lo - 1] >= height * 0.85) lo--;
      while (hi < slice.length - 1 && slice[hi + 1] >= height * 0.85) hi++;
      let steepest = 0;
      for (let k = a + 1; k <= a + top; k++) steepest = Math.max(steepest, (h[k] - h[k - 1]) / (d[k] - d[k - 1]));
      if ((hi - lo) * STEP >= 2 && height >= 0.5) kind = 'table';
      else if (steepest > 0.45 && height >= 0.6) kind = 'kicker';
      else kind = 'wave';
    }
    result.push({ start: d[a], end: d[b], breaks, height, crests, kind });
  }
  return result;
}

/** Plan position and unit direction of a route at distance `d`. */
export class RoutePath {
  readonly d: number[] = [];
  readonly p: PlanPoint[] = [];

  constructor(points: { x: number; y: number; distance: number }[]) {
    for (const q of points) {
      if (this.d.length && q.distance - this.d[this.d.length - 1] < 1e-6) continue;
      this.d.push(q.distance);
      this.p.push({ x: q.x, y: q.y });
    }
  }

  get length(): number { return this.d.length ? this.d[this.d.length - 1] : 0; }

  at(s: number): PlanPoint {
    const { d, p } = this;
    if (s <= d[0]) return p[0];
    if (s >= d[d.length - 1]) return p[p.length - 1];
    let lo = 0;
    let hi = d.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (d[mid] <= s) lo = mid; else hi = mid; }
    const t = (s - d[lo]) / (d[hi] - d[lo]);
    return { x: p[lo].x + (p[hi].x - p[lo].x) * t, y: p[lo].y + (p[hi].y - p[lo].y) * t };
  }

  /** Unit direction of travel, averaged over ±`span` metres. */
  dir(s: number, span = 0.75): PlanPoint {
    const a = this.at(Math.max(0, s - span));
    const b = this.at(Math.min(this.length, s + span));
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
  }

  /** Unit normal to the left of the direction of travel. */
  left(s: number, span = 0.75): PlanPoint {
    const t = this.dir(s, span);
    return { x: -t.y, y: t.x };
  }

  offset(s: number, by: number): PlanPoint {
    const p = this.at(s);
    const n = this.left(s);
    return { x: p.x + n.x * by, y: p.y + n.y * by };
  }
}

/**
 * Berms: curves where the outer edge of the track lies clearly higher than the inner edge.
 * `heightAt` takes plan coordinates.
 */
export function detectBerms(path: RoutePath, width: number, heightAt: (p: PlanPoint) => number | null, minAngle = 12): Berm[] {
  const step = 0.5;
  const half = width / 2;
  const minBank = Math.tan((minAngle * Math.PI) / 180);
  const flags: { s: number; side: 1 | -1; bank: number }[] = [];
  for (let s = 0; s <= path.length; s += step) {
    const before = path.dir(Math.max(0, s - 2), 1);
    const after = path.dir(Math.min(path.length, s + 2), 1);
    const turn = before.x * after.y - before.y * after.x;
    const span = Math.min(s + 2, path.length) - Math.max(0, s - 2);
    const curvature = span > 0 ? Math.asin(Math.max(-1, Math.min(1, turn))) / span : 0;
    if (Math.abs(curvature) < 1 / 40) continue;
    const hl = heightAt(path.offset(s, half));
    const hr = heightAt(path.offset(s, -half));
    if (hl === null || hr === null) continue;
    // Turning left: the outer side is on the right.
    const side: 1 | -1 = curvature > 0 ? -1 : 1;
    const bank = ((side === 1 ? hl - hr : hr - hl)) / width;
    if (bank >= minBank) flags.push({ s, side, bank });
  }
  const berms: Berm[] = [];
  let current: { start: number; end: number; side: 1 | -1; banks: number[] } | null = null;
  const close = () => {
    if (current && current.end - current.start >= 3) {
      const mean = current.banks.reduce((x, y) => x + y, 0) / current.banks.length;
      berms.push({ start: current.start, end: current.end, side: current.side, angle: (Math.atan(mean) * 180) / Math.PI });
    }
    current = null;
  };
  for (const f of flags) {
    if (current && current.side === f.side && f.s - current.end <= 1.5) { current.end = f.s; current.banks.push(f.bank); continue; }
    close();
    current = { start: f.s, end: f.s, side: f.side, banks: [f.bank] };
  }
  close();
  return berms;
}

/**
 * Leaves out "features" that lie mostly inside a berm: there the centre line runs up the banked curve,
 * which looks like a bump in the profile but is not a jump.
 */
export function withoutBerms(features: ProfileFeature[], berms: Berm[]): ProfileFeature[] {
  return features.filter((f) => {
    const overlap = berms.reduce((sum, b) => sum + Math.max(0, Math.min(f.end, b.end + 1) - Math.max(f.start, b.start - 1)), 0);
    return overlap < 0.5 * (f.end - f.start);
  });
}

/** A feature set or changed by hand in the track-map dialog (saved with the route). */
export interface PlanFeature {
  id: string;
  kind: FeatureKind;
  start: number;
  end: number;
  height: number;
  name?: string;
  /** Left out of the plan (also hides a recognised feature at the same place). */
  hidden?: boolean;
  count?: number;
  /** Type of the recognised feature this one was made from (it replaces that one). */
  from?: FeatureKind;
}

/** Track-map settings of a route, saved with the project. */
export interface RoutePlan {
  role?: 'track' | 'start';
  /** Finish line, metres along the route. */
  finishAt?: number;
  features?: PlanFeature[];
  /** Edges drawn by hand in model x/z (start straights): left and right in the direction of travel. */
  edges?: { left?: { x: number; z: number }[]; right?: { x: number; z: number }[] };
}

export type DetectedFeature = Omit<BlueprintFeature, 'no' | 'name'>;
export interface MergedFeature { feature: DetectedFeature & { name?: string }; hidden: boolean; edit: PlanFeature | null }

/** Share of the shorter of two stretches that the other one covers. */
function overlapShare(a: { start: number; end: number }, b: { start: number; end: number }): number {
  const overlap = Math.min(a.end, b.end) - Math.max(a.start, b.start);
  return overlap / Math.max(Math.min(a.end - a.start, b.end - b.start), 1e-6);
}

/**
 * Recognised features plus the ones set by hand. A feature set by hand replaces a recognised one at the
 * same place (overlapping by more than half), so changing the type of a recognised feature sticks.
 */
export function mergeFeatures(detected: DetectedFeature[], edits: PlanFeature[]): MergedFeature[] {
  // Berms and jumps can share a stretch of track; an edit replaces only its own kind (or the one it came from).
  const isBerm = (k?: FeatureKind) => k === 'berm';
  const replaces = (d: DetectedFeature, e: PlanFeature) => overlapShare(d, e) > 0.5 && (isBerm(d.kind) === isBerm(e.kind) || (e.from !== undefined && isBerm(d.kind) === isBerm(e.from)));
  const result: MergedFeature[] = detected
    .filter((d) => !edits.some((e) => replaces(d, e)))
    .map((feature) => ({ feature, hidden: false, edit: null }));
  for (const e of edits) {
    result.push({ feature: { kind: e.kind, start: Math.min(e.start, e.end), end: Math.max(e.start, e.end), height: e.height, count: e.count ?? 0, name: e.name }, hidden: !!e.hidden, edit: e });
  }
  return result.sort((a, b) => a.feature.start - b.feature.start);
}

// ---------------------------------------------------------------- contour lines

export interface HeightGrid {
  /** Model x of the first column and model z of the first row (m). */
  x0: number;
  z0: number;
  cell: number;
  nx: number;
  nz: number;
  /** Row-major heights (row = z), NaN where there is no scan. */
  h: Float32Array;
}

export interface Contour { level: number; points: { x: number; z: number }[] }

/** Softens scan noise before contouring: a 3×3 box blur that leaves holes alone. */
export function smoothGrid(grid: HeightGrid, passes = 2): HeightGrid {
  let h = grid.h;
  for (let pass = 0; pass < passes; pass++) {
    const out = new Float32Array(h.length);
    for (let j = 0; j < grid.nz; j++) {
      for (let i = 0; i < grid.nx; i++) {
        const c = h[j * grid.nx + i];
        if (Number.isNaN(c)) { out[j * grid.nx + i] = NaN; continue; }
        let sum = 0;
        let count = 0;
        for (let dj = -1; dj <= 1; dj++) {
          for (let di = -1; di <= 1; di++) {
            const ii = i + di;
            const jj = j + dj;
            if (ii < 0 || jj < 0 || ii >= grid.nx || jj >= grid.nz) continue;
            const v = h[jj * grid.nx + ii];
            if (!Number.isNaN(v)) { sum += v; count++; }
          }
        }
        out[j * grid.nx + i] = sum / count;
      }
    }
    h = out;
  }
  return { ...grid, h };
}

/** Contour lines (marching squares) every `interval` metres, levels counted from `zero`. */
export function contours(grid: HeightGrid, interval: number, zero: number): Contour[] {
  const { nx, nz, h, x0, z0, cell } = grid;
  let min = Infinity;
  let max = -Infinity;
  for (const v of h) if (!Number.isNaN(v)) { min = Math.min(min, v); max = Math.max(max, v); }
  if (!(max > min) || !(interval > 0)) return [];
  const result: Contour[] = [];
  const first = Math.ceil((min - zero) / interval);
  const last = Math.floor((max - zero) / interval);
  if (last - first > 400) return [];
  for (let k = first; k <= last; k++) {
    const level = zero + k * interval;
    const segments: [number, number, number, number][] = [];
    for (let j = 0; j < nz - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const a = h[j * nx + i];
        const b = h[j * nx + i + 1];
        const c = h[(j + 1) * nx + i + 1];
        const dd = h[(j + 1) * nx + i];
        if (Number.isNaN(a) || Number.isNaN(b) || Number.isNaN(c) || Number.isNaN(dd)) continue;
        // Corner order a (i,j) b (i+1,j) c (i+1,j+1) d (i,j+1); a tiny offset avoids exact hits.
        const va = a - level + 1e-7;
        const vb = b - level + 1e-7;
        const vc = c - level + 1e-7;
        const vd = dd - level + 1e-7;
        const code = (va > 0 ? 1 : 0) | (vb > 0 ? 2 : 0) | (vc > 0 ? 4 : 0) | (vd > 0 ? 8 : 0);
        if (code === 0 || code === 15) continue;
        const edge = (e: number): [number, number] => {
          if (e === 0) return [i + va / (va - vb), j];
          if (e === 1) return [i + 1, j + vb / (vb - vc)];
          if (e === 2) return [i + vd / (vd - vc), j + 1];
          return [i, j + va / (va - vd)];
        };
        const pairs: Record<number, number[][]> = {
          1: [[3, 0]], 2: [[0, 1]], 3: [[3, 1]], 4: [[1, 2]], 5: [[3, 0], [1, 2]], 6: [[0, 2]], 7: [[3, 2]],
          8: [[2, 3]], 9: [[2, 0]], 10: [[0, 1], [2, 3]], 11: [[2, 1]], 12: [[1, 3]], 13: [[1, 0]], 14: [[0, 3]],
        };
        for (const [e1, e2] of pairs[code]) {
          const p = edge(e1);
          const q = edge(e2);
          segments.push([p[0], p[1], q[0], q[1]]);
        }
      }
    }
    for (const line of joinSegments(segments)) {
      if (line.length < 3) continue;
      result.push({ level, points: line.map(([gx, gz]) => ({ x: x0 + gx * cell, z: z0 + gz * cell })) });
    }
  }
  return result;
}

function joinSegments(segments: [number, number, number, number][]): [number, number][][] {
  const key = (x: number, y: number) => `${Math.round(x * 1000)},${Math.round(y * 1000)}`;
  const ends = new Map<string, number[]>();
  segments.forEach((s, index) => {
    for (const k of [key(s[0], s[1]), key(s[2], s[3])]) {
      const list = ends.get(k);
      if (list) list.push(index); else ends.set(k, [index]);
    }
  });
  const used = new Uint8Array(segments.length);
  const lines: [number, number][][] = [];
  const extend = (line: [number, number][], forward: boolean) => {
    for (;;) {
      const tip = forward ? line[line.length - 1] : line[0];
      const next = (ends.get(key(tip[0], tip[1])) ?? []).find((index) => !used[index]);
      if (next === undefined) return;
      used[next] = 1;
      const s = segments[next];
      const startsHere = key(s[0], s[1]) === key(tip[0], tip[1]);
      const other: [number, number] = startsHere ? [s[2], s[3]] : [s[0], s[1]];
      if (forward) line.push(other); else line.unshift(other);
    }
  };
  segments.forEach((s, index) => {
    if (used[index]) return;
    used[index] = 1;
    const line: [number, number][] = [[s[0], s[1]], [s[2], s[3]]];
    extend(line, true);
    extend(line, false);
    lines.push(line);
  });
  return lines;
}

// ---------------------------------------------------------------- drawing model

export type Layer = 'KONTUR' | 'KONTUR_VERDECKT' | 'MITTELLINIE' | 'FEATURES' | 'BOESCHUNG' | 'BEMASSUNG' | 'TEXT' | 'STATIONEN' | 'START_ZIEL' | 'HOEHENLINIEN' | 'HOEHENLINIEN_HAUPT' | 'FLAECHEN' | 'RAHMEN';

export const LAYERS: { name: Layer; label: string; color: number; ltype: 'CONTINUOUS' | 'CENTER' | 'DASHED'; stroke: number; css: string }[] = [
  { name: 'HOEHENLINIEN', label: 'Höhenlinien', color: 8, ltype: 'CONTINUOUS', stroke: 0.13, css: 'stroke:#9aa7ab' },
  { name: 'HOEHENLINIEN_HAUPT', label: 'Höhenlinien (Haupt)', color: 8, ltype: 'CONTINUOUS', stroke: 0.25, css: 'stroke:#7d8b90' },
  { name: 'FLAECHEN', label: 'Flächen', color: 30, ltype: 'DASHED', stroke: 0.25, css: 'stroke:#b06a00;stroke-dasharray:2 1.2' },
  { name: 'MITTELLINIE', label: 'Mittellinie', color: 1, ltype: 'CENTER', stroke: 0.18, css: 'stroke:#111;stroke-dasharray:4 1 0.6 1' },
  { name: 'BOESCHUNG', label: 'Böschung', color: 3, ltype: 'CONTINUOUS', stroke: 0.18, css: 'stroke:#111' },
  { name: 'FEATURES', label: 'Features', color: 5, ltype: 'CONTINUOUS', stroke: 0.35, css: 'stroke:#111' },
  { name: 'KONTUR', label: 'Kontur', color: 7, ltype: 'CONTINUOUS', stroke: 0.5, css: 'stroke:#111' },
  { name: 'KONTUR_VERDECKT', label: 'Kontur in der Startgerade', color: 8, ltype: 'DASHED', stroke: 0.35, css: 'stroke:#111;stroke-dasharray:2 1.2' },
  { name: 'START_ZIEL', label: 'Start und Ziel', color: 1, ltype: 'CONTINUOUS', stroke: 0.7, css: 'stroke:#111' },
  { name: 'STATIONEN', label: 'Stationen', color: 8, ltype: 'CONTINUOUS', stroke: 0.18, css: 'stroke:#111' },
  { name: 'BEMASSUNG', label: 'Bemaßung', color: 4, ltype: 'CONTINUOUS', stroke: 0.18, css: 'stroke:#111' },
  { name: 'TEXT', label: 'Beschriftung', color: 7, ltype: 'CONTINUOUS', stroke: 0.25, css: 'stroke:#111' },
  { name: 'RAHMEN', label: 'Rahmen', color: 7, ltype: 'CONTINUOUS', stroke: 0.35, css: 'stroke:#111' },
];

export type Prim =
  | { t: 'line'; layer: Layer; pts: PlanPoint[]; closed?: boolean; width?: number }
  | { t: 'fill'; layer: Layer; pts: PlanPoint[]; color: string }
  | { t: 'text'; layer: Layer; at: PlanPoint; text: string; size: number; angle: number; align: 'left' | 'center' | 'right'; middle?: boolean; bold?: boolean };

export const PAPERS = { A4: [297, 210], A3: [420, 297], A2: [594, 420], A1: [841, 594], A0: [1189, 841] } as const;
export type Paper = keyof typeof PAPERS;
export const SCALES = [50, 100, 200, 250, 500, 750, 1000, 1500, 2000, 2500, 5000, 10000];

export interface BlueprintFeature {
  kind: FeatureKind;
  start: number;
  end: number;
  /** Height above the surrounding ground (m); for berms the height of the outer edge. */
  height: number;
  /** Number of bumps (whoops, waves), 0 = from the length. */
  count: number;
  /** Running number on the sheet (0 = no number, e.g. berms). */
  no: number;
  name: string;
}

export interface BlueprintRoute {
  id: string;
  name: string;
  /** Track width (m). */
  width: number;
  /** Route in plan coordinates (before rotation): x = model x, y = -model z. */
  points: { x: number; y: number; distance: number }[];
  /** Loop: the route ends where it starts. */
  closed: boolean;
  /** 'start': a start straight leading into the track (start gate, no finish). */
  role: 'track' | 'start';
  /** Finish line, metres along the route (default: the end, or the start of a loop). */
  finishAt?: number;
  /** Edges drawn by hand (plan coordinates before rotation), used instead of the track width (start straights). */
  edges?: { left?: PlanPoint[]; right?: PlanPoint[] };
  features: BlueprintFeature[];
}

export interface BlueprintOptions {
  paper: Paper;
  orientation: 'landscape' | 'portrait';
  /** 1:scale, 0 = smallest standard scale that fits. */
  scale: number;
  /** Turns the drawing clockwise (degrees). */
  rotation: number;
  /** Direction of north, clockwise from the scan's top (degrees). */
  north: number;
  features: boolean;
  /** Centre line with stations and direction arrow. */
  centerline: boolean;
  /** Edges of the track where it runs through a start straight: dashed or left out. */
  throughStart: 'dashed' | 'none';
  featureLabels: boolean;
  berms: boolean;
  dimensions: boolean;
  /** Station marks every n metres along the routes (0 = none). */
  stations: number;
  /** Feature outline widens by this much per metre of height (side slopes). */
  flank: number;
  featureTable: boolean;
  title: string;
  siteName: string;
  address: string;
  date: string;
  scanDate: string;
}

export interface BlueprintInput {
  routes: BlueprintRoute[];
  areas: { name: string; points: { x: number; y: number }[] }[];
  /** Contour lines in plan coordinates (before rotation). */
  contours: { level: number; index: boolean; points: { x: number; y: number }[] }[];
  /** Height reference for the title block (text only). */
  zeroNote: string;
}

export interface Blueprint {
  paper: { w: number; h: number; name: Paper };
  scale: number;
  /** Drawing (model space) in plan metres, after rotation. */
  plan: Prim[];
  /** Frame, title block, scale bar, north arrow, feature table: paper millimetres, y down. */
  sheet: Prim[];
  /** Plan metres (after rotation) → paper millimetres (y down). */
  toPaper(p: PlanPoint): PlanPoint;
  /** Paper millimetres → plan metres (after rotation). */
  fromPaper(p: PlanPoint): PlanPoint;
  /** Rotation applied to plan coordinates, and its inverse. */
  rotate(p: PlanPoint): PlanPoint;
  unrotate(p: PlanPoint): PlanPoint;
  /** Drawing area on the paper (mm). */
  area: { x: number; y: number; w: number; h: number };
  /** Model-space extents in plan metres (after rotation). */
  extents: { minX: number; minY: number; maxX: number; maxY: number };
}

export function formatNumber(value: number, digits = 1): string {
  return value.toFixed(digits).replace('.', ',').replace('-', '−');
}

/** Angle (degrees, counter-clockwise) for text running along `dir`, turned to read from left to right. */
function readable(dir: PlanPoint): number {
  let a = (Math.atan2(dir.y, dir.x) * 180) / Math.PI;
  if (a > 90.01) a -= 180;
  if (a <= -90.01) a += 180;
  return a;
}

/** Text width estimate in millimetres for a sans-serif font (for layout only). */
export function textWidth(text: string, size: number, bold = false): number {
  return text.length * size * (bold ? 0.62 : 0.56);
}

const MARGIN = 10;
const TITLE_W = 180;

/** Builds the sheet: lays the drawing out on the paper and adds frame, title block and legend. */
export function buildBlueprint(input: BlueprintInput, o: BlueprintOptions): Blueprint {
  const [long, short] = PAPERS[o.paper];
  const paper = { w: o.orientation === 'landscape' ? long : short, h: o.orientation === 'landscape' ? short : long, name: o.paper };
  const theta = (o.rotation * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const rotate = (p: PlanPoint): PlanPoint => ({ x: p.x * cos + p.y * sin, y: -p.x * sin + p.y * cos });
  const unrotate = (p: PlanPoint): PlanPoint => ({ x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos });

  const paths = input.routes.map((r) => new RoutePath(r.points.map((q) => ({ ...rotate(q), distance: q.distance }))));

  // Extents of the routes (with their width and features) decide the scale.
  const ext = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const grow = (p: PlanPoint, r = 0) => {
    ext.minX = Math.min(ext.minX, p.x - r); ext.maxX = Math.max(ext.maxX, p.x + r);
    ext.minY = Math.min(ext.minY, p.y - r); ext.maxY = Math.max(ext.maxY, p.y + r);
  };
  input.routes.forEach((route, k) => {
    const extra = Math.max(0, ...route.features.map((f) => (f.kind === 'berm' ? bermBulge(f, route.width) : f.height * o.flank)));
    for (const p of paths[k].p) grow(p, route.width / 2 + extra);
    for (const p of [...(route.edges?.left ?? []), ...(route.edges?.right ?? [])]) grow(rotate(p));
  });
  for (const area of input.areas) for (const p of area.points) grow(rotate(p));
  if (!Number.isFinite(ext.minX)) { ext.minX = ext.minY = -10; ext.maxX = ext.maxY = 10; }

  // Sheet layout: frame with a strip along the bottom for the title block and the feature table.
  const features = o.features ? input.routes.flatMap((r) => r.features.filter((f) => f.no > 0).map((f) => ({ route: r, f }))) : [];
  const tableRows = o.featureTable ? features.length : 0;
  const ROW = 4.2;
  const strip = 42;
  const frame = { x: MARGIN, y: MARGIN, w: paper.w - 2 * MARGIN, h: paper.h - 2 * MARGIN };
  // Scale bar and north arrow take the left 100 mm of the strip. The feature table goes beside them when
  // it fits, otherwise into a band of its own above the strip, across the whole width.
  const colW = [8, 26, 22, 18, 16, 14];
  const tableW = colW.reduce((a, b) => a + b, 0);
  const SCALE_BLOCK = 100;
  const inStrip = frame.w - TITLE_W - SCALE_BLOCK - 4 >= tableW;
  const tableX = inStrip ? frame.x + SCALE_BLOCK : frame.x + 4;
  const tableAvail = inStrip ? frame.w - TITLE_W - SCALE_BLOCK - 4 : frame.w - 8;
  const blocks = Math.max(1, Math.floor((tableAvail + 4) / (tableW + 4)));
  const rowsPerColumn = inStrip
    ? Math.floor((strip - 6.5) / ROW)
    : Math.min(12, Math.max(1, Math.ceil(tableRows / blocks)));
  const band = tableRows && !inStrip ? 6.5 + rowsPerColumn * ROW + 2 : 0;
  const area = { x: frame.x + 5, y: frame.y + 5, w: frame.w - 10, h: frame.h - strip - band - 10 };

  const spanX = ext.maxX - ext.minX;
  const spanY = ext.maxY - ext.minY;
  // Room for dimensions, labels and stations around the track: about 18 mm on each side.
  const fits = (scale: number) => spanX * 1000 / scale + 36 <= area.w && spanY * 1000 / scale + 36 <= area.h;
  const scale = o.scale > 0 ? o.scale : (SCALES.find(fits) ?? Math.ceil(Math.max(spanX * 1000 / Math.max(area.w - 36, 10), spanY * 1000 / Math.max(area.h - 36, 10)) / 1000) * 1000);
  const k = 1000 / scale;
  const mm = (v: number) => v / k; // paper millimetres → plan metres
  const cx = (ext.minX + ext.maxX) / 2;
  const cy = (ext.minY + ext.maxY) / 2;
  const ox = area.x + area.w / 2;
  const oy = area.y + area.h / 2;
  const toPaper = (p: PlanPoint): PlanPoint => ({ x: ox + (p.x - cx) * k, y: oy - (p.y - cy) * k });
  const fromPaper = (p: PlanPoint): PlanPoint => ({ x: cx + (p.x - ox) / k, y: cy - (p.y - oy) / k });

  const plan: Prim[] = [];
  const line = (layer: Layer, pts: PlanPoint[], closed = false, width?: number) => { if (pts.length > 1) plan.push({ t: 'line', layer, pts, closed, width }); };
  const text = (layer: Layer, at: PlanPoint, value: string, size: number, angle = 0, align: 'left' | 'center' | 'right' = 'center', middle = true, bold = false) =>
    plan.push({ t: 'text', layer, at, text: value, size, angle, align, middle, bold });

  // Contours and areas below everything else.
  for (const c of input.contours) line(c.index ? 'HOEHENLINIEN_HAUPT' : 'HOEHENLINIEN', c.points.map(rotate));
  for (const a of input.areas) {
    const pts = a.points.map(rotate);
    line('FLAECHEN', pts, true);
    if (a.name && pts.length) {
      const c = pts.reduce((s, p) => ({ x: s.x + p.x / pts.length, y: s.y + p.y / pts.length }), { x: 0, y: 0 });
      text('FLAECHEN', c, a.name, 2.5);
    }
  }

  // Simplification tolerance for edges: 0.05 mm on paper.
  const tol = mm(0.05);
  const hasStartStraight = input.routes.some((r) => r.role === 'start');
  /** Left and right edge of a route: drawn by hand, or at half the track width from the centre line. */
  const edgesOf = (route: BlueprintRoute, path: RoutePath) => {
    const half = route.width / 2;
    const L = path.length;
    const step = Math.max(Math.min(0.25, L / 400), mm(0.4), 0.05);
    const stations: number[] = [];
    for (let s = 0; s < L; s += step) stations.push(s);
    stations.push(L);
    const own = (pts: PlanPoint[] | undefined) => {
      if (!pts || pts.length < 2) return null;
      const out = pts.map(rotate);
      // Drawn from the end towards the start: turn round so both edges run in the direction of travel.
      const p0 = path.at(0);
      const first = Math.hypot(out[0].x - p0.x, out[0].y - p0.y);
      const last = Math.hypot(out[out.length - 1].x - p0.x, out[out.length - 1].y - p0.y);
      return last < first ? out.reverse() : out;
    };
    const left = own(route.edges?.left);
    const right = own(route.edges?.right);
    return {
      stations,
      left: left ?? stations.map((s) => path.offset(s, half)),
      right: right ?? stations.map((s) => path.offset(s, -half)),
    };
  };
  // Outlines of the start straights: the track's edges inside them are dashed or left out.
  const startAreas = input.routes.flatMap((route, r) => {
    if (route.role !== 'start' || paths[r].d.length < 2) return [];
    const { left, right } = edgesOf(route, paths[r]);
    return [[...left, ...[...right].reverse()]];
  });
  const insideStart = (p: PlanPoint) => startAreas.some((poly) => insidePolygon(p, poly));
  /** Draws an edge, dashed or left out where it runs inside a start straight. */
  const edgeLine = (pts: PlanPoint[], closed: boolean, clip: boolean) => {
    if (!clip || !startAreas.length) { line('KONTUR', simplify(pts, tol), closed); return; }
    let run: PlanPoint[] = [];
    let inside = insideStart(pts[0]);
    const flush = () => {
      if (run.length < 2) return;
      if (!inside) line('KONTUR', simplify(run, tol));
      else if (o.throughStart === 'dashed') line('KONTUR_VERDECKT', simplify(run, tol));
    };
    const all = closed ? [...pts, pts[0]] : pts;
    for (const p of all) {
      const now = insideStart(p);
      run.push(p);
      if (now !== inside) { flush(); run = [p]; inside = now; }
    }
    flush();
  };
  input.routes.forEach((route, r) => {
    const path = paths[r];
    if (path.d.length < 2) return;
    const half = route.width / 2;
    const L = path.length;
    const isStart = route.role === 'start';
    const { stations, left: leftEdge, right: rightEdge } = edgesOf(route, path);
    const centre = stations.map((s) => path.at(s));
    edgeLine(leftEdge, !!route.closed, !isStart);
    edgeLine(rightEdge, !!route.closed, !isStart);
    if (!isStart && o.centerline) line('MITTELLINIE', simplify(centre, tol), route.closed);
    // Open ends of the track (a start straight runs into the track at its end).
    if (!route.closed && !isStart) {
      if (!insideStart(path.at(0))) line('KONTUR', [leftEdge[0], rightEdge[0]]);
      if (!insideStart(path.at(L))) line('KONTUR', [leftEdge[leftEdge.length - 1], rightEdge[rightEdge.length - 1]]);
    }
    const behind = (p: PlanPoint, dir: PlanPoint, by: number) => ({ x: p.x - dir.x * by, y: p.y - dir.y * by });
    const acrossText = (dir: PlanPoint) => readable({ x: -dir.y, y: dir.x });

    if (isStart) {
      // Start gate across the first edge points, with the gate stalls behind it.
      const a = leftEdge[0];
      const b = rightEdge[0];
      line('START_ZIEL', [a, b]);
      const gate = Math.hypot(b.x - a.x, b.y - a.y);
      const d0 = path.dir(0, 1.5);
      const stalls = Math.max(2, Math.round(gate));
      const deep = Math.min(1.5, L / 4);
      for (let i = 1; i < stalls; i++) {
        const t = i / stalls;
        const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
        line('START_ZIEL', [p, { x: p.x + d0.x * deep, y: p.y + d0.y * deep }], false, 0.25);
      }
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      text('TEXT', behind(mid, d0, mm(3.5)), 'START', 3, acrossText(d0), 'center', true, true);
    } else {
      const finish = route.finishAt !== undefined ? Math.min(Math.max(route.finishAt, 0), L) : route.closed ? 0 : L;
      if (!route.closed && !insideStart(path.at(0))) {
        // Start line, unless the track begins inside a start straight.
        const d0 = path.dir(0, 1.5);
        line('START_ZIEL', [path.offset(Math.min(mm(1.2), L / 4), half + mm(1.5)), path.offset(Math.min(mm(1.2), L / 4), -half - mm(1.5))]);
        if (!hasStartStraight) text('TEXT', behind(path.at(0), d0, mm(3.5)), 'START', 3, acrossText(d0), 'center', true, true);
      }
      // Finish: a chequered line across the track.
      const fs = route.closed ? finish : Math.min(Math.max(finish, mm(1.5)), L - mm(1.5) > mm(1.5) ? L - mm(1.5) : L / 2);
      chequer(plan, path, fs, half, mm(1.1));
      const fd = path.dir(fs, 1.5);
      const label = route.closed && !hasStartStraight ? 'START / ZIEL' : 'ZIEL';
      const side = sideWithRoom(route, fs);
      const labelWidth = textWidth(label, 3, true);
      text('TEXT', path.offset(fs, side * (half + mm(2.5 + labelWidth / 2))), label, 3, acrossText(fd), 'center', true, true);
      // Direction of travel: an arrow on the centre line after the start (or the finish line of a loop).
      const from = route.closed ? fs : 0;
      const arrowAt = (from + Math.min(L * 0.5, Math.max(mm(10), 2))) % L;
      arrow(plan, path.at(arrowAt), path.dir(arrowAt), mm(5), mm(1.2));
    }

    // Route name, beside the track a little after the start.
    const nameAt = Math.min(L * 0.5, Math.max(mm(24), 4));
    const nameDir = path.dir(nameAt, 2);
    const nameSide = sideWithRoom(route, nameAt);
    text('TEXT', path.offset(nameAt, nameSide * (half + mm(4))), route.name, 3.5, readable(nameDir), 'center', true, true);

    // Stations: a short tick across the centre line with the distance.
    if (o.stations > 0 && o.centerline && !isStart) {
      for (let s = o.stations; s < L - mm(4); s += o.stations) {
        const n = path.left(s);
        const p = path.at(s);
        const tick = mm(1.5);
        line('STATIONEN', [{ x: p.x + n.x * tick, y: p.y + n.y * tick }, { x: p.x - n.x * tick, y: p.y - n.y * tick }]);
        // Opposite the feature labels, between the track edge and the distance dimensions.
        const side = -sideWithRoom(route, s);
        text('STATIONEN', path.offset(s, side * (half + mm(2.2))), `${formatNumber(s, 0)} m`, 1.8, readable(path.dir(s)), 'center');
      }
    }

    const shown = route.features.filter((f) => (f.kind === 'berm' ? o.berms : o.features));
    for (const f of shown) {
      const extent = drawFeature(plan, path, half, f, o.flank, mm);
      if (o.featureLabels && f.kind !== 'berm' && f.no > 0) {
        const mid = (f.start + f.end) / 2;
        const side = sideWithRoom(route, mid);
        const out = half + extent + mm(3.5);
        text('TEXT', path.offset(mid, side * out), `${f.no} ${f.name}`, 2.5, readable(path.dir(mid, Math.max(1, (f.end - f.start) / 2))), 'center', true, true);
      }
    }

    // Dimensions: length of each feature and the distance between features, where the track runs straight.
    if (o.dimensions) {
      const dimFeatures = o.features ? shown.filter((f) => f.kind !== 'berm').sort((a, b) => a.start - b.start) : [];
      const marks = [0, ...dimFeatures.flatMap((f) => [f.start, f.end]), L];
      for (let i = 0; i < marks.length - 1; i++) {
        const a = marks[i];
        const b = marks[i + 1];
        if (b - a < 0.5) continue;
        const pa = path.at(a);
        const pb = path.at(b);
        const chord = Math.hypot(pb.x - pa.x, pb.y - pa.y);
        // Arc / chord: only dimension (nearly) straight parts with a straight dimension line.
        let arc = 0;
        let prev = pa;
        for (let s = a; s <= b; s += Math.max((b - a) / 40, 0.05)) { const q = path.at(s); arc += Math.hypot(q.x - prev.x, q.y - prev.y); prev = q; }
        arc += Math.hypot(pb.x - prev.x, pb.y - prev.y);
        if (chord * k < 7 || chord / Math.max(arc, 1e-9) < 0.985) continue;
        const isFeature = i % 2 === 1 && i < marks.length - 2;
        const mid = (a + b) / 2;
        // Feature lengths on one side, distances on the other, outside the outline.
        const prefer = sideWithRoom(route, mid);
        const side = isFeature ? prefer : -prefer;
        const outline = isFeature ? Math.max(0, ...dimFeatures.filter((f) => f.start === a).map((f) => f.height * o.flank)) : 0;
        const off = half + outline + mm(isFeature ? 8 : 7);
        dimension(plan, path.offset(a, side * half), path.offset(b, side * half), path.left(mid, (b - a) / 2), side * (off - half), chord, k);
      }
    }
  });

  // ---- sheet (paper millimetres)
  const sheet: Prim[] = [];
  const sl = (pts: PlanPoint[], width = 0.35, closed = false) => sheet.push({ t: 'line', layer: 'RAHMEN', pts, closed, width });
  const st = (at: PlanPoint, value: string, size: number, align: 'left' | 'center' | 'right' = 'left', bold = false, angle = 0) =>
    sheet.push({ t: 'text', layer: 'RAHMEN', at, text: value, size, angle, align, middle: true, bold });
  const rect = (x: number, y: number, w: number, h: number, width = 0.35) => sl([{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }], width, true);
  rect(frame.x, frame.y, frame.w, frame.h, 0.7);
  const stripY = frame.y + frame.h - strip;
  sl([{ x: frame.x, y: stripY }, { x: frame.x + frame.w, y: stripY }], 0.5);

  // Title block, bottom right.
  const tx = frame.x + frame.w - TITLE_W;
  sl([{ x: tx, y: stripY }, { x: tx, y: frame.y + frame.h }], 0.5);
  const rowY = [stripY, stripY + 15, stripY + 24, stripY + 33, stripY + 42];
  for (const y of rowY.slice(1, -1)) sl([{ x: tx, y }, { x: tx + TITLE_W, y }], 0.25);
  st({ x: tx + 3, y: stripY + 5 }, (o.title || 'Streckenplan').slice(0, 60), 4.5, 'left', true);
  const sub = [o.siteName, o.address].filter(Boolean).join(' · ');
  if (sub) st({ x: tx + 3, y: stripY + 11 }, sub.slice(0, 90), 2.6);
  const cell = (x: number, y: number, label: string, value: string, w: number) => {
    st({ x: x + 2, y: y + 2.6 }, label, 1.8);
    st({ x: x + 2, y: y + 6.2 }, textWidth(value, 2.8) > w - 4 ? value.slice(0, Math.floor((w - 4) / (2.8 * 0.56))) : value, 2.8, 'left', true);
  };
  const cols = [0, 45, 90, 135, 180];
  for (const c of cols.slice(1, -1)) { sl([{ x: tx + c, y: rowY[1] }, { x: tx + c, y: rowY[3] }], 0.25); }
  cell(tx, rowY[1], 'Maßstab', `1:${scale}`, 45);
  cell(tx + 45, rowY[1], 'Papier', `${paper.name} ${o.orientation === 'landscape' ? 'quer' : 'hoch'}`, 45);
  cell(tx + 90, rowY[1], 'Datum', o.date, 45);
  cell(tx + 135, rowY[1], 'Scan-Stand', o.scanDate || '—', 45);
  const totalLength = input.routes.reduce((s, r) => s + (r.points.length ? r.points[r.points.length - 1].distance : 0), 0);
  cell(tx, rowY[2], 'Routen', String(input.routes.length), 45);
  cell(tx + 45, rowY[2], 'Gesamtlänge', `${formatNumber(totalLength, 1)} m`, 45);
  cell(tx + 90, rowY[2], 'Features', String(features.length), 45);
  cell(tx + 135, rowY[2], 'Einheit', 'Meter', 45);
  st({ x: tx + 2, y: rowY[3] + 2.6 }, `Routen: ${input.routes.map((r) => `${r.name} ${formatNumber(r.points.length ? r.points[r.points.length - 1].distance : 0, 1)} m, Breite ${formatNumber(r.width, 1)} m`).join(' · ')}`.slice(0, 140), 1.8);
  st({ x: tx + 2, y: rowY[3] + 6.2 }, `${input.zeroNote} · Gezeichnet mit Track Profile aus dem 3D-Scan · Grobplanung, kein Vermessungsplan`.slice(0, 140), 1.8);

  // Scale bar and north arrow, at the left of the strip.
  const barX = frame.x + 6;
  const barY = stripY + 24;
  const nice = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000];
  const unit = nice.find((u) => u * k >= 8) ?? 1000;
  // At most 60 mm long, so it always fits beside the north arrow.
  const parts = Math.max(2, Math.min(5, Math.floor(60 / (unit * k))));
  for (let i = 0; i < parts; i++) {
    const x = barX + i * unit * k;
    sheet.push({ t: 'fill', layer: 'RAHMEN', pts: [{ x, y: barY }, { x: x + unit * k, y: barY }, { x: x + unit * k, y: barY + 2 }, { x, y: barY + 2 }], color: i % 2 ? '#ffffff' : '#111111' });
    st({ x, y: barY + 4.5 }, `${unit * i}`, 2, 'center');
  }
  rect(barX, barY, parts * unit * k, 2, 0.25);
  st({ x: barX + parts * unit * k, y: barY + 4.5 }, `${unit * parts} m`, 2, 'center');
  st({ x: barX, y: barY - 4 }, `Maßstab 1:${scale}`, 2.6, 'left', true);
  // North arrow (paper angle: clockwise from up = north + rotation).
  const na = ((o.north + o.rotation) * Math.PI) / 180;
  const nx = barX + parts * unit * k + 22;
  const ny = stripY + strip / 2 + 1;
  const R = 9;
  const pt = (a: number, r: number) => ({ x: nx + Math.sin(na + a) * r, y: ny - Math.cos(na + a) * r });
  sheet.push({ t: 'fill', layer: 'RAHMEN', pts: [pt(0, R), pt(Math.PI * 0.82, R * 0.55), pt(Math.PI, R * 0.2)], color: '#111111' });
  sl([pt(0, R), pt(Math.PI * 0.82, R * 0.55), pt(Math.PI, R * 0.2), pt(-Math.PI * 0.82, R * 0.55)], 0.3, true);
  sheet.push({ t: 'text', layer: 'RAHMEN', at: pt(0, R + 3.2), text: 'N', size: 3.2, angle: 0, align: 'center', middle: true, bold: true });

  // Feature table: between the scale bar and the title block, or in its own band above the strip.
  if (tableRows) {
    const top = inStrip ? stripY : stripY - band;
    if (!inStrip) sl([{ x: frame.x, y: top }, { x: frame.x + frame.w, y: top }], 0.5);
    const shown = Math.min(tableRows, blocks * rowsPerColumn);
    const heads = ['Nr', 'Typ', 'Route', 'Station', 'Länge', 'Höhe'];
    for (let blk = 0; blk * rowsPerColumn < shown; blk++) {
      const bx = tableX + blk * (tableW + 4);
      const rows = features.slice(blk * rowsPerColumn, Math.min(shown, (blk + 1) * rowsPerColumn));
      let x = bx;
      heads.forEach((h, i) => { st({ x: x + 1, y: top + 3.4 }, h, 1.8, 'left', true); x += colW[i]; });
      sl([{ x: bx, y: top + 5.6 }, { x: bx + tableW, y: top + 5.6 }], 0.25);
      rows.forEach(({ route, f }, i) => {
        const y = top + 5.6 + ROW * i + ROW / 2 + 0.2;
        const values = [String(f.no), f.name, route.name, `${formatNumber(f.start, 1)} m`, `${formatNumber(f.end - f.start, 1)} m`, `${formatNumber(f.height, 2)} m`];
        let cx2 = bx;
        values.forEach((v, c) => {
          const maxChars = Math.floor((colW[c] - 1.5) / (2 * 0.56));
          st({ x: cx2 + 1, y }, v.length > maxChars ? `${v.slice(0, maxChars - 1)}…` : v, 2);
          cx2 += colW[c];
        });
      });
    }
    if (shown < tableRows) st({ x: tableX + 1, y: (inStrip ? frame.y + frame.h : stripY) - 1.8 }, `… ${tableRows - shown} weitere Features (größeres Papier wählen)`, 1.8);
  }

  return { paper, scale, plan, sheet, toPaper, fromPaper, rotate, unrotate, area, extents: ext };

  /** +1 when the left side of the route at `s` has more room (away from the other routes), else -1. */
  function sideWithRoom(route: BlueprintRoute, s: number): 1 | -1 {
    const r = input.routes.indexOf(route);
    const path = paths[r];
    const probe = (side: number) => {
      const p = path.offset(s, side * (route.width / 2 + mm(6)));
      let best = Infinity;
      paths.forEach((other, j) => {
        const pts = other.p;
        for (let i = 0; i < pts.length; i += 2) {
          if (j === r && Math.abs(other.d[i] - s) < route.width * 2 + mm(8)) continue;
          best = Math.min(best, Math.hypot(pts[i].x - p.x, pts[i].y - p.y) - input.routes[j].width / 2);
        }
      });
      return best;
    };
    return probe(1) >= probe(-1) ? 1 : -1;
  }
}

/** An edge across a feature: position (0–1 along it), height (0–1 of the feature height), drawn across or not, heavy. */
interface Edge { t: number; e: number; line?: boolean; heavy?: boolean }

/** Bumps one after the other: pointed (whoops, doubles) or rounded (waves). */
function bumps(n: number, rounded: boolean, heavy = false): Edge[] {
  const edges: Edge[] = [{ t: 0, e: 0 }];
  for (let i = 0; i < n; i++) {
    const a = i / n;
    const b = (i + 1) / n;
    if (rounded) {
      for (let j = 1; j <= 8; j++) edges.push({ t: a + ((b - a) * j) / 8, e: Math.sin((Math.PI * j) / 8), line: j === 8 });
    } else {
      edges.push({ t: (a + b) / 2, e: 1, heavy }, { t: b, e: 0 });
    }
  }
  return edges;
}

/** Outline of each feature type as chains of edges; every chain is drawn as one closed outline. */
export function featureTemplate(kind: FeatureKind, length: number, count = 0): Edge[][] {
  const n = (fallback: number) => Math.max(1, count || fallback);
  switch (kind) {
    case 'kicker': return [[{ t: 0, e: 0 }, { t: 1, e: 1, heavy: true }]];
    case 'table': return [[{ t: 0, e: 0 }, { t: 0.3, e: 1, heavy: true }, { t: 0.65, e: 1 }, { t: 1, e: 0 }]];
    case 'double': return [bumps(2, false, true)];
    case 'triple': return [bumps(3, false, true)];
    case 'gap': return [[{ t: 0, e: 0 }, { t: 0.35, e: 1, heavy: true }], [{ t: 0.65, e: 1, heavy: true }, { t: 1, e: 0 }]];
    case 'stepup': return [[{ t: 0, e: 0 }, { t: 0.35, e: 0.6, heavy: true }], [{ t: 0.6, e: 1, heavy: true }, { t: 1, e: 1 }]];
    case 'stepdown': return [[{ t: 0, e: 0 }, { t: 0.35, e: 1, heavy: true }], [{ t: 0.65, e: 0.6, heavy: true }, { t: 1, e: 0 }]];
    case 'wave': return [bumps(1, true)];
    case 'rhythm': return [bumps(n(Math.round(length / 5)), true)];
    case 'whoops': return [bumps(n(Math.max(3, Math.round(length / 2.5))), false)];
    case 'drop': return [[{ t: 0, e: 1 }, { t: 0.6, e: 1, heavy: true }]];
    case 'other': return [[{ t: 0, e: 1 }, { t: 1, e: 1 }]];
    case 'berm': return [];
  }
}

/** How far a berm's half-moon reaches beyond the track edge (m). */
function bermBulge(f: BlueprintFeature, width: number): number {
  return Math.max(1.2, Math.min(width, 0.6 + f.height));
}

/** Chequered finish line across the track at `s`. */
function chequer(out: Prim[], path: RoutePath, s: number, half: number, size: number): void {
  const cells = Math.max(2, Math.round((2 * half) / size));
  const w = (2 * half) / cells;
  for (let row = 0; row < 2; row++) {
    for (let i = 0; i < cells; i++) {
      const a = -half + i * w;
      const s0 = s + (row - 1) * size;
      const s1 = s0 + size;
      out.push({ t: 'line', layer: 'START_ZIEL', width: 0.18, closed: true, pts: [path.offset(s0, a), path.offset(s0, a + w), path.offset(s1, a + w), path.offset(s1, a)] });
      if ((i + row) % 2 === 0) out.push({ t: 'fill', layer: 'START_ZIEL', color: '#111111', pts: [path.offset(s0, a), path.offset(s0, a + w), path.offset(s1, a + w), path.offset(s1, a)] });
    }
  }
}

/**
 * Draws a feature in the look of its type and returns how far it reaches beyond the track edge (m).
 * Jumps: outlines widening with the height (side slopes) with a line across at every edge, heavy at
 * lips and knuckles. Berms: half-moons on the outer edge of the curve.
 */
function drawFeature(out: Prim[], path: RoutePath, half: number, f: BlueprintFeature, flank: number, mm: (v: number) => number): number {
  const start = Math.max(0, Math.min(f.start, path.length));
  const end = Math.max(start, Math.min(f.end, path.length));
  const length = end - start;
  if (length < 0.05) return 0;
  const at = (t: number) => start + t * length;
  if (f.kind === 'berm') {
    // Outer side: opposite the direction the curve turns to.
    const a = path.dir(start, 1);
    const b = path.dir(end, 1);
    const turn = a.x * b.y - a.y * b.x;
    const side = turn > 0 ? -1 : 1;
    const bulge = bermBulge(f, 2 * half);
    const steps = Math.max(12, Math.round(length / 0.5));
    const edge: PlanPoint[] = [];
    const moon: PlanPoint[] = [];
    const inner: PlanPoint[] = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const s = at(t);
      const bump = Math.sin(Math.PI * t);
      edge.push(path.offset(s, side * half));
      moon.push(path.offset(s, side * (half + bulge * bump)));
      inner.push(path.offset(s, side * (half + bulge * 0.55 * bump)));
    }
    out.push({ t: 'line', layer: 'BOESCHUNG', pts: [...moon, ...edge.reverse()], closed: true, width: 0.35 });
    out.push({ t: 'line', layer: 'BOESCHUNG', pts: inner });
    return bulge;
  }
  let reach = 0;
  for (const chain of featureTemplate(f.kind, length, f.count)) {
    const left: PlanPoint[] = [];
    const right: PlanPoint[] = [];
    for (const edge of chain) {
      const w = half + edge.e * f.height * flank;
      reach = Math.max(reach, w - half);
      const s = at(edge.t);
      const l = path.offset(s, w);
      const r = path.offset(s, -w);
      left.push(l);
      right.push(r);
      if (edge.line !== false) out.push({ t: 'line', layer: 'FEATURES', pts: [l, r], width: edge.heavy ? 0.6 : undefined });
    }
    out.push({ t: 'line', layer: 'FEATURES', pts: [...left, ...right.reverse()], closed: true });
  }
  if (f.kind === 'drop') {
    // Arrows down the drop.
    for (const off of [-half / 2, 0, half / 2]) {
      const s = at(0.8);
      const p = path.offset(s, off);
      arrow(out, p, path.dir(s), Math.min(mm(4), length * 0.3), mm(0.9));
    }
  }
  return reach;
}

/** Whether a point lies inside a polygon (even-odd rule). */
function insidePolygon(p: PlanPoint, poly: PlanPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Arrow along `dir` with its tip `length` ahead of `at`. */
function arrow(out: Prim[], at: PlanPoint, dir: PlanPoint, length: number, head: number): void {
  const tip = { x: at.x + dir.x * length / 2, y: at.y + dir.y * length / 2 };
  const tail = { x: at.x - dir.x * length / 2, y: at.y - dir.y * length / 2 };
  const n = { x: -dir.y, y: dir.x };
  const back = { x: tip.x - dir.x * head * 1.6, y: tip.y - dir.y * head * 1.6 };
  out.push({ t: 'line', layer: 'TEXT', pts: [tail, tip] });
  out.push({ t: 'fill', layer: 'TEXT', pts: [tip, { x: back.x + n.x * head * 0.6, y: back.y + n.y * head * 0.6 }, { x: back.x - n.x * head * 0.6, y: back.y - n.y * head * 0.6 }], color: '#111111' });
}

/**
 * Aligned dimension between a and b: extension lines, a dimension line `offset` metres along `normal`,
 * oblique ticks and the value above the line. `k` is paper millimetres per metre.
 */
function dimension(out: Prim[], a: PlanPoint, b: PlanPoint, normal: PlanPoint, offset: number, value: number, k: number): void {
  const mm = (v: number) => v / k;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const u = { x: dx / len, y: dy / len };
  // Perpendicular to the dimension line, on the side of `normal * offset`.
  let n = { x: -u.y, y: u.x };
  if (n.x * normal.x * offset + n.y * normal.y * offset < 0) n = { x: -n.x, y: -n.y };
  const off = Math.abs(offset);
  const a2 = { x: a.x + n.x * off, y: a.y + n.y * off };
  const b2 = { x: b.x + n.x * off, y: b.y + n.y * off };
  const gap = mm(1);
  const over = mm(1.5);
  out.push({ t: 'line', layer: 'BEMASSUNG', pts: [{ x: a.x + n.x * gap, y: a.y + n.y * gap }, { x: a2.x + n.x * over, y: a2.y + n.y * over }] });
  out.push({ t: 'line', layer: 'BEMASSUNG', pts: [{ x: b.x + n.x * gap, y: b.y + n.y * gap }, { x: b2.x + n.x * over, y: b2.y + n.y * over }] });
  const ext = mm(1.5);
  out.push({ t: 'line', layer: 'BEMASSUNG', pts: [{ x: a2.x - u.x * ext, y: a2.y - u.y * ext }, { x: b2.x + u.x * ext, y: b2.y + u.y * ext }] });
  const tick = mm(1.1);
  const diag = { x: (u.x + n.x) * Math.SQRT1_2, y: (u.y + n.y) * Math.SQRT1_2 };
  for (const p of [a2, b2]) out.push({ t: 'line', layer: 'BEMASSUNG', width: 0.35, pts: [{ x: p.x - diag.x * tick, y: p.y - diag.y * tick }, { x: p.x + diag.x * tick, y: p.y + diag.y * tick }] });
  const angle = readable(u);
  // Text above the line as read: towards the side the text's "up" points to.
  const rad = (angle * Math.PI) / 180;
  const up = { x: -Math.sin(rad), y: Math.cos(rad) };
  const mid = { x: (a2.x + b2.x) / 2 + up.x * mm(1.6), y: (a2.y + b2.y) / 2 + up.y * mm(1.6) };
  out.push({ t: 'text', layer: 'BEMASSUNG', at: mid, text: formatNumber(value, 1), size: 2.2, angle, align: 'center', middle: true });
}

/** Douglas–Peucker for plan polylines. */
export function simplify(points: PlanPoint[], tolerance: number): PlanPoint[] {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const pa = points[a];
    const pb = points[b];
    const dx = pb.x - pa.x;
    const dy = pb.y - pa.y;
    const len = Math.hypot(dx, dy);
    let worst = -1;
    let index = -1;
    for (let i = a + 1; i < b; i++) {
      const p = points[i];
      const dist = len > 1e-12 ? Math.abs((p.x - pa.x) * dy - (p.y - pa.y) * dx) / len : Math.hypot(p.x - pa.x, p.y - pa.y);
      if (dist > worst) { worst = dist; index = i; }
    }
    if (worst > tolerance && index > 0) { keep[index] = 1; stack.push([a, index], [index, b]); }
  }
  return points.filter((_, i) => keep[i]);
}

// ---------------------------------------------------------------- SVG

function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const f2 = (v: number) => (Math.round(v * 100) / 100).toString();

export interface SvgBackground {
  /** Image URL (data URL) of the scan seen from above. */
  href: string;
  /** Plan coordinates (before rotation) of the image's top-left, top-right and bottom-left corners. */
  topLeft: PlanPoint;
  topRight: PlanPoint;
  bottomLeft: PlanPoint;
  opacity: number;
}

/** The sheet as SVG in millimetres; layers become Inkscape layers. */
export function toSvg(bp: Blueprint, background: SvgBackground | null = null): string {
  const { w, h } = bp.paper;
  const out: string[] = [];
  out.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}" font-family="Arial, Helvetica, sans-serif">`);
  out.push(`<style>path,polyline,polygon,line{fill:none;stroke-linecap:round;stroke-linejoin:round}text{fill:#111;stroke:none}${LAYERS.map((l) => `.${l.name}{stroke-width:${l.stroke};${l.css}}`).join('')}</style>`);
  out.push(`<rect width="${w}" height="${h}" fill="#fff"/>`);
  const a = bp.area;
  out.push(`<defs><clipPath id="drawing"><rect x="${f2(a.x)}" y="${f2(a.y)}" width="${f2(a.w)}" height="${f2(a.h)}"/></clipPath></defs>`);
  if (background) {
    const map = (p: PlanPoint) => bp.toPaper(bp.rotate(p));
    const o = map(background.topLeft);
    const x = map(background.topRight);
    const y = map(background.bottomLeft);
    out.push(`<g inkscape:groupmode="layer" inkscape:label="Scan" clip-path="url(#drawing)"><image xlink:href="${background.href}" href="${background.href}" x="0" y="0" width="1" height="1" preserveAspectRatio="none" opacity="${background.opacity}" transform="matrix(${f2(x.x - o.x)} ${f2(x.y - o.y)} ${f2(y.x - o.x)} ${f2(y.y - o.y)} ${f2(o.x)} ${f2(o.y)})"/></g>`);
  }
  const group = (prims: Prim[], toPaper: (p: PlanPoint) => PlanPoint, clip: boolean, angleSign: number) => {
    for (const layer of LAYERS) {
      const items = prims.filter((p) => p.layer === layer.name);
      if (!items.length) continue;
      out.push(`<g inkscape:groupmode="layer" inkscape:label="${esc(layer.label)}" class="${layer.name}"${clip ? ' clip-path="url(#drawing)"' : ''}>`);
      for (const p of items) {
        if (p.t === 'line') {
          const pts = p.pts.map(toPaper).map((q) => `${f2(q.x)},${f2(q.y)}`).join(' ');
          const style = p.width ? ` style="stroke-width:${p.width}"` : '';
          out.push(p.closed ? `<polygon points="${pts}"${style}/>` : `<polyline points="${pts}"${style}/>`);
        } else if (p.t === 'fill') {
          const pts = p.pts.map(toPaper).map((q) => `${f2(q.x)},${f2(q.y)}`).join(' ');
          out.push(`<polygon points="${pts}" style="fill:${p.color};stroke:none"/>`);
        } else {
          const q = toPaper(p.at);
          const anchor = p.align === 'left' ? 'start' : p.align === 'right' ? 'end' : 'middle';
          const rot = angleSign * p.angle;
          out.push(`<text x="${f2(q.x)}" y="${f2(q.y)}" font-size="${p.size}" text-anchor="${anchor}"${p.middle ? ' dominant-baseline="central"' : ''}${p.bold ? ' font-weight="bold"' : ''}${rot ? ` transform="rotate(${f2(rot)} ${f2(q.x)} ${f2(q.y)})"` : ''}>${esc(p.text)}</text>`);
        }
      }
      out.push('</g>');
    }
  };
  // Plan angles are counter-clockwise with y up; SVG rotates clockwise with y down.
  group(bp.plan, bp.toPaper, true, -1);
  group(bp.sheet, (p) => p, false, 1);
  out.push('</svg>');
  return out.join('\n');
}

// ---------------------------------------------------------------- DXF

/**
 * The drawing as DXF R12 (AC1009), in metres, one layer per kind of line. Text heights match the
 * paper size at the sheet's scale. The title block is left out; title and scale are written as text.
 */
export function toDxf(bp: Blueprint, title: string): Uint8Array {
  const out: string[] = [];
  const pair = (code: number, value: string | number) => { out.push(String(code), typeof value === 'number' ? fmt(value) : value); };
  const fmt = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(4));
  const m = bp.scale / 1000; // metres per paper millimetre
  const ext = bp.extents;

  pair(0, 'SECTION'); pair(2, 'HEADER');
  pair(9, '$ACADVER'); pair(1, 'AC1009');
  pair(9, '$DWGCODEPAGE'); pair(3, 'ANSI_1252');
  pair(9, '$INSUNITS'); pair(70, 6);
  pair(9, '$EXTMIN'); pair(10, ext.minX); pair(20, ext.minY);
  pair(9, '$EXTMAX'); pair(10, ext.maxX); pair(20, ext.maxY);
  pair(9, '$LTSCALE'); pair(40, 1);
  pair(0, 'ENDSEC');

  pair(0, 'SECTION'); pair(2, 'TABLES');
  const ltypes: [string, string, number[]][] = [
    ['CONTINUOUS', 'Solid line', []],
    ['CENTER', 'Center ____ _ ____ _', [4 * m, -1 * m, 0.6 * m, -1 * m]],
    ['DASHED', 'Dashed __ __ __', [2 * m, -1.2 * m]],
  ];
  pair(0, 'TABLE'); pair(2, 'LTYPE'); pair(70, ltypes.length);
  for (const [name, desc, pattern] of ltypes) {
    pair(0, 'LTYPE'); pair(2, name); pair(70, 0); pair(3, desc); pair(72, 65); pair(73, pattern.length);
    pair(40, pattern.reduce((s, v) => s + Math.abs(v), 0));
    for (const v of pattern) pair(49, v);
  }
  pair(0, 'ENDTAB');
  pair(0, 'TABLE'); pair(2, 'LAYER'); pair(70, LAYERS.length);
  for (const l of LAYERS) { pair(0, 'LAYER'); pair(2, l.name); pair(70, 0); pair(62, l.color); pair(6, l.ltype); }
  pair(0, 'ENDTAB');
  pair(0, 'TABLE'); pair(2, 'STYLE'); pair(70, 1);
  pair(0, 'STYLE'); pair(2, 'STANDARD'); pair(70, 0); pair(40, 0); pair(41, 1); pair(50, 0); pair(71, 0); pair(42, 2.5); pair(3, 'txt'); pair(4, '');
  pair(0, 'ENDTAB');
  pair(0, 'ENDSEC');

  pair(0, 'SECTION'); pair(2, 'ENTITIES');
  const polyline = (layer: string, pts: PlanPoint[], closed: boolean) => {
    if (pts.length === 2 && !closed) {
      pair(0, 'LINE'); pair(8, layer); pair(10, pts[0].x); pair(20, pts[0].y); pair(30, 0); pair(11, pts[1].x); pair(21, pts[1].y); pair(31, 0);
      return;
    }
    pair(0, 'POLYLINE'); pair(8, layer); pair(66, 1); pair(10, 0); pair(20, 0); pair(30, 0); pair(70, closed ? 1 : 0);
    for (const p of pts) { pair(0, 'VERTEX'); pair(8, layer); pair(10, p.x); pair(20, p.y); pair(30, 0); }
    pair(0, 'SEQEND'); pair(8, layer);
  };
  const textEntity = (layer: string, at: PlanPoint, value: string, height: number, angle: number, align: 'left' | 'center' | 'right', middle: boolean) => {
    const h72 = align === 'left' ? 0 : align === 'center' ? 1 : 2;
    const v73 = middle ? 2 : 0;
    pair(0, 'TEXT'); pair(8, layer); pair(10, at.x); pair(20, at.y); pair(30, 0); pair(40, height); pair(1, value);
    if (angle) pair(50, angle);
    if (h72 || v73) { pair(72, h72); pair(11, at.x); pair(21, at.y); pair(31, 0); pair(73, v73); }
  };
  for (const p of bp.plan) {
    if (p.t === 'line') polyline(p.layer, p.pts, !!p.closed);
    else if (p.t === 'fill') polyline(p.layer, p.pts, true);
    else textEntity(p.layer, p.at, p.text, p.size * m, p.angle, p.align, !!p.middle);
  }
  // Title, scale and a north arrow next to the drawing.
  textEntity('TEXT', { x: ext.minX, y: ext.minY - 12 * m }, title || 'Streckenplan', 5 * m, 0, 'left', false);
  textEntity('TEXT', { x: ext.minX, y: ext.minY - 18 * m }, `Einheit Meter · Zeichnung für 1:${bp.scale} · Track Profile`, 2.5 * m, 0, 'left', false);
  const north = bp.sheet.find((p) => p.t === 'fill' && p.pts.length === 3);
  if (north && north.t === 'fill') {
    // Rebuild the arrow in plan coordinates from its paper shape (y flipped), at the top right of the drawing.
    const c = { x: north.pts.reduce((s, p) => s + p.x, 0) / 3, y: north.pts.reduce((s, p) => s + p.y, 0) / 3 };
    const at = { x: ext.maxX + 15 * m, y: ext.maxY - 10 * m };
    const pts = north.pts.map((p) => ({ x: at.x + (p.x - c.x) * m, y: at.y - (p.y - c.y) * m }));
    polyline('TEXT', pts, true);
    const tip = pts[0];
    const dir = { x: tip.x - at.x, y: tip.y - at.y };
    const len = Math.hypot(dir.x, dir.y) || 1;
    textEntity('TEXT', { x: tip.x + dir.x / len * 3 * m, y: tip.y + dir.y / len * 3 * m }, 'N', 3.2 * m, 0, 'center', true);
  }
  pair(0, 'ENDSEC');
  pair(0, 'EOF');
  const textOut = out.join('\r\n') + '\r\n';
  // Windows-1252 for umlauts (R12 has no Unicode); anything else becomes '?'.
  const bytes = new Uint8Array(textOut.length);
  for (let i = 0; i < textOut.length; i++) {
    const code = textOut.charCodeAt(i);
    bytes[i] = code < 256 ? code : code === 0x2212 ? 0x2d : code === 0x2026 ? 0x85 : code === 0x2013 ? 0x96 : 0x3f;
  }
  return bytes;
}
