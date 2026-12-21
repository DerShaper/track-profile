import { CatmullRomCurve3, Vector3 } from 'three';

export interface Point2 {
  x: number;
  z: number;
}

export interface Sample extends Point2 {
  distance: number;
  height: number | null;
}

export interface Measurement {
  horizontal: number;
  height: number;
  surface: number;
  gradient: number | null;
}

/** A point in profile space: horizontal distance along the route and absolute model height (m). */
export interface ProfilePoint {
  d: number;
  h: number;
}

export type DimensionKind = 'aligned' | 'horizontal' | 'vertical' | 'angle' | 'height';
export const DIMENSION_KINDS: DimensionKind[] = ['aligned', 'horizontal', 'vertical', 'angle', 'height'];

/**
 * A SketchUp-style dimension: measured between a and b, with the dimension line passing through `at`.
 * A 'height' dimension is a level marker at `a` (b equals a) with its label at `at`.
 * An 'angle' dimension measures the inclination of the line a–b against the horizontal (e.g. a take-off angle);
 * the arc is centred on the end point nearer to `at` and passes through `at`.
 */
export interface Dimension {
  id: string;
  kind: DimensionKind;
  a: ProfilePoint;
  b: ProfilePoint;
  at: ProfilePoint;
  hidden?: boolean;
  /**
   * Blend between the original (0) and the edited comparison scan (1) at which the dimension was drawn.
   * The dimension is shown only at that blend. Missing means 0 (the original).
   */
  blend?: number;
  /** Ties the dimension to places on the terrain so it follows the route when the route is edited. */
  anchors?: DimensionAnchors;
}

/**
 * A place on the terrain (x/z) plus how high the point sits above the terrain there.
 * `dh` is null when the point was not over a scanned surface; then `h` is kept as an absolute height.
 */
export interface Anchor {
  x: number;
  z: number;
  dh: number | null;
  h: number;
}

export interface DimensionAnchors {
  a: Anchor;
  b: Anchor;
  /** Dimension line / label position relative to point a. */
  at: { dd: number; dh: number };
}

export interface DimensionGeometry {
  start: ProfilePoint;
  end: ProfilePoint;
  value: number;
}

/** Spline through the points; `closed` joins the last point back to the first (a loop). */
function curveFor(points: Point2[], closed = false): CatmullRomCurve3 {
  return new CatmullRomCurve3(points.map((p) => new Vector3(p.x, 0, p.z)), closed && points.length > 2, 'centripetal');
}

export function sampleRoute(
  points: Point2[],
  spacing: number,
  heightAt: (x: number, z: number) => number | null,
  maxSamples = 20000,
  closed = false,
  /** Loop only: metres along the spline (from the first point) where the samples begin, e.g. the finish line. */
  startOffset = 0,
): { samples: Sample[]; limited: boolean; spacing: number } {
  if (points.length < 2) return { samples: [], limited: false, spacing: 0 };
  if (!Number.isFinite(spacing) || spacing <= 0) throw new Error('Sampling spacing must be greater than zero.');
  const curve = curveFor(points, closed);
  curve.arcLengthDivisions = Math.max(1000, points.length * 100);
  const length = curve.getLength();
  if (length < 1e-8) return { samples: [], limited: false, spacing: 0 };
  const required = Math.ceil(length / spacing) + 1;
  const count = Math.min(required, maxSamples);
  const result: Sample[] = [];
  let distance = 0;
  const loop = closed && points.length > 2;
  const u0 = loop ? (((startOffset / length) % 1) + 1) % 1 : 0;
  for (let i = 0; i < count; i++) {
    const u = u0 + i / (count - 1);
    const p = curve.getPointAt(u > 1 ? u - 1 : u);
    if (i > 0) distance += Math.hypot(p.x - result[i - 1].x, p.z - result[i - 1].z);
    result.push({ x: p.x, z: p.z, distance, height: heightAt(p.x, p.z) });
  }
  return { samples: result, limited: required > maxSamples, spacing: length / (count - 1) };
}

/** Approximate distance along the spline at which each control point lies. */
export function controlPointDistances(points: Point2[], closed = false): number[] {
  if (points.length < 2) return points.map(() => 0);
  const per = 100;
  const loop = closed && points.length > 2;
  const lengths = curveFor(points, loop).getLengths((loop ? points.length : points.length - 1) * per);
  return points.map((_, index) => lengths[index * per]);
}

/** Index at which a new control point should be inserted for a position `distance` along the route. */
export function insertionIndex(controlDistances: number[], distance: number, closed = false): number {
  const n = controlDistances.length;
  if (n < 2) return n;
  for (let k = 1; k < n; k++) if (distance <= controlDistances[k]) return k;
  // On a loop, the part after the last point leads back to the first: append there.
  return closed ? n : n - 1;
}

/** Length of the spline (m); for a loop including the way back to the first point. */
export function curveLength(points: Point2[], closed = false): number {
  if (points.length < 2) return 0;
  const curve = curveFor(points, closed);
  curve.arcLengthDivisions = Math.max(1000, points.length * 100);
  return curve.getLength();
}

export function measure(samples: Sample[], first: number, second: number): Measurement | null {
  const lo = Math.min(first, second);
  const hi = Math.max(first, second);
  if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < 0 || hi >= samples.length) return null;
  const a = samples[first];
  const b = samples[second];
  if (a.height === null || b.height === null) return null;
  let surface = 0;
  for (let i = lo + 1; i <= hi; i++) {
    const previous = samples[i - 1];
    const current = samples[i];
    if (previous.height === null || current.height === null) return null;
    surface += Math.hypot(current.distance - previous.distance, current.height - previous.height);
  }
  const horizontal = Math.abs(b.distance - a.distance);
  const height = b.height - a.height;
  return { horizontal, height, surface, gradient: horizontal > 1e-9 ? 100 * height / horizontal : null };
}

/** Position on the route at a given distance, interpolated between samples. */
export function locateOnSamples(samples: Sample[], distance: number): { x: number; z: number; height: number | null } {
  const n = samples.length;
  if (!n) return { x: 0, z: 0, height: null };
  if (distance <= samples[0].distance) return { x: samples[0].x, z: samples[0].z, height: samples[0].height };
  if (distance >= samples[n - 1].distance) return { x: samples[n - 1].x, z: samples[n - 1].z, height: samples[n - 1].height };
  let low = 1;
  let high = n - 1;
  while (low < high) { const mid = (low + high) >> 1; if (samples[mid].distance < distance) low = mid + 1; else high = mid; }
  const p = samples[low - 1];
  const q = samples[low];
  const t = (distance - p.distance) / Math.max(q.distance - p.distance, 1e-12);
  const height = p.height !== null && q.height !== null ? p.height + t * (q.height - p.height) : t < 0.5 ? p.height ?? q.height : q.height ?? p.height;
  return { x: p.x + t * (q.x - p.x), z: p.z + t * (q.z - p.z), height };
}

export function anchorPoint(samples: Sample[], point: ProfilePoint): Anchor {
  const at = locateOnSamples(samples, point.d);
  return { x: at.x, z: at.z, dh: at.height === null ? null : point.h - at.height, h: point.h };
}

/**
 * Find an anchored place on a (possibly edited) route. Where the route passes close to the
 * place several times, the pass nearest to the previous distance wins.
 */
export function resolveAnchor(samples: Sample[], anchor: Anchor, previousDistance: number): ProfilePoint {
  if (samples.length < 2) return { d: previousDistance, h: anchor.h };
  const candidates: { distanceSq: number; d: number; height: number | null }[] = [];
  let best = Infinity;
  for (let i = 1; i < samples.length; i++) {
    const p = samples[i - 1];
    const q = samples[i];
    const dx = q.x - p.x;
    const dz = q.z - p.z;
    const lengthSq = dx * dx + dz * dz;
    const t = lengthSq < 1e-12 ? 0 : Math.max(0, Math.min(1, ((anchor.x - p.x) * dx + (anchor.z - p.z) * dz) / lengthSq));
    const ex = p.x + t * dx - anchor.x;
    const ez = p.z + t * dz - anchor.z;
    const distanceSq = ex * ex + ez * ez;
    const height = p.height !== null && q.height !== null ? p.height + t * (q.height - p.height) : (t < 0.5 ? p.height ?? q.height : q.height ?? p.height);
    candidates.push({ distanceSq, d: p.distance + t * (q.distance - p.distance), height });
    best = Math.min(best, distanceSq);
  }
  // Each pass of the route near the place forms a local minimum; compare passes, not neighbouring segments.
  const limit = (Math.sqrt(best) + 0.25) ** 2;
  let chosen = candidates[0];
  let chosenGap = Infinity;
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (c.distanceSq > limit) continue;
    if (i > 0 && candidates[i - 1].distanceSq < c.distanceSq) continue;
    if (i < candidates.length - 1 && candidates[i + 1].distanceSq < c.distanceSq) continue;
    const gap = Math.abs(c.d - previousDistance);
    if (gap < chosenGap) { chosen = c; chosenGap = gap; }
  }
  const h = anchor.dh === null || chosen.height === null ? anchor.h : chosen.height + anchor.dh;
  return { d: chosen.d, h };
}

/** Record where a dimension sits on the terrain, based on the samples it was drawn on. */
export function anchorDimension(samples: Sample[], dim: Dimension): Dimension {
  if (!samples.length) return dim;
  const a = anchorPoint(samples, dim.a);
  return {
    ...dim,
    anchors: { a, b: dim.kind === 'height' ? a : anchorPoint(samples, dim.b), at: { dd: dim.at.d - dim.a.d, dh: dim.at.h - dim.a.h } },
  };
}

/** Move a dimension to follow its anchors on new samples of the route. */
export function reanchorDimension(samples: Sample[], dim: Dimension): Dimension {
  const anchors = dim.anchors;
  if (!anchors || samples.length < 2) return dim;
  const a = resolveAnchor(samples, anchors.a, dim.a.d);
  const b = dim.kind === 'height' ? a : resolveAnchor(samples, anchors.b, dim.b.d);
  return { ...dim, a, b, at: { d: a.d + anchors.at.dd, h: a.h + anchors.at.dh } };
}

export interface AngleGeometry {
  /** End point of the measured line at which the arc is centred. */
  vertex: ProfilePoint;
  /** Unit direction of the measured line from the vertex, towards the side of the arc. */
  line: { d: number; h: number };
  /** Horizontal reference direction from the vertex (+1 or −1 in d). */
  horizontal: 1 | -1;
  /** Arc radius in metres. */
  radius: number;
  /** Arc ends (on the horizontal and on the measured line) and the label position on the arc. */
  start: ProfilePoint;
  end: ProfilePoint;
  label: ProfilePoint;
  /** Angle against the horizontal in degrees, 0–90. */
  value: number;
}

/**
 * Angle of the line a–b against the horizontal. The arc is centred on whichever end is nearer to `at`;
 * placing `at` behind the vertex draws the arc on the opposite side (same value).
 */
export function angleGeometry(dim: Dimension): AngleGeometry {
  const { a, b, at } = dim;
  const nearA = Math.hypot(at.d - a.d, at.h - a.h) <= Math.hypot(at.d - b.d, at.h - b.h);
  const vertex = nearA ? a : b;
  const other = nearA ? b : a;
  const length = Math.hypot(other.d - vertex.d, other.h - vertex.h);
  let ud = length > 1e-9 ? (other.d - vertex.d) / length : 1;
  let uh = length > 1e-9 ? (other.h - vertex.h) / length : 0;
  if ((at.d - vertex.d) * ud + (at.h - vertex.h) * uh < 0) { ud = -ud; uh = -uh; }
  const horizontal: 1 | -1 = ud < 0 ? -1 : 1;
  const radius = Math.max(Math.hypot(at.d - vertex.d, at.h - vertex.h), 1e-6);
  let bd = ud + horizontal;
  let bh = uh;
  const bl = Math.hypot(bd, bh);
  if (bl < 1e-9) { bd = 0; bh = 1; } else { bd /= bl; bh /= bl; }
  return {
    vertex, line: { d: ud, h: uh }, horizontal, radius,
    start: { d: vertex.d + horizontal * radius, h: vertex.h },
    end: { d: vertex.d + ud * radius, h: vertex.h + uh * radius },
    label: { d: vertex.d + bd * radius, h: vertex.h + bh * radius },
    value: Math.atan2(Math.abs(uh), Math.abs(ud)) * 180 / Math.PI,
  };
}

export function dimensionGeometry(dim: Dimension): DimensionGeometry {
  const { a, b, at } = dim;
  if (dim.kind === 'angle') {
    const g = angleGeometry(dim);
    return { start: g.start, end: g.end, value: g.value };
  }
  if (dim.kind === 'height') {
    return { start: { ...a }, end: { ...at }, value: a.h };
  }
  if (dim.kind === 'horizontal') {
    return { start: { d: a.d, h: at.h }, end: { d: b.d, h: at.h }, value: Math.abs(b.d - a.d) };
  }
  if (dim.kind === 'vertical') {
    return { start: { d: at.d, h: a.h }, end: { d: at.d, h: b.h }, value: Math.abs(b.h - a.h) };
  }
  const dx = b.d - a.d;
  const dy = b.h - a.h;
  const length = Math.hypot(dx, dy);
  if (length < 1e-9) return { start: { ...a }, end: { ...b }, value: 0 };
  const nx = -dy / length;
  const ny = dx / length;
  const offset = (at.d - a.d) * nx + (at.h - a.h) * ny;
  return {
    start: { d: a.d + nx * offset, h: a.h + ny * offset },
    end: { d: b.d + nx * offset, h: b.h + ny * offset },
    value: length,
  };
}

export function niceStep(minimum: number): number {
  if (!(minimum > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(minimum));
  const fraction = minimum / power;
  return (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) * power;
}

function smallerNice(step: number): number {
  const power = 10 ** Math.floor(Math.log10(step) + 1e-9);
  const fraction = Math.round(step / power);
  return fraction >= 5 ? 2 * power : fraction >= 2 ? power : power / 2;
}

/**
 * Major (labelled) and minor grid steps in metres for a scale in pixels per metre.
 * The minor grid is never finer than `finest` (10 cm by default) and always divides the major step.
 */
export function gridSteps(pixelsPerMetre: number, majorPixels = 80, minorPixels = 12, finest = 0.1): { major: number; minor: number } {
  const major = Math.max(niceStep(majorPixels / pixelsPerMetre), finest);
  let minor = Math.min(Math.max(niceStep(minorPixels / pixelsPerMetre), finest), major);
  while (minor > finest + 1e-12 && Math.abs(major / minor - Math.round(major / minor)) > 1e-6) minor = smallerNice(minor);
  return { major, minor: Math.max(minor, finest) };
}

export function fitScale(width: number, height: number, distance: number, minHeight: number, maxHeight: number): number {
  return Math.min(width / Math.max(distance, 1), height / Math.max(maxHeight - minHeight, 1));
}
