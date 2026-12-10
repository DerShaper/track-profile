import type { Point2 } from './profile';

/**
 * Reference surface the volume is measured against.
 * plane: best-fit plane through the terrain along the polygon edge (works for hills on a slope).
 * lowest: horizontal, at the lowest point of the terrain along the edge.
 * level: horizontal, at a fixed model height.
 */
export type AreaBase = { kind: 'plane' } | { kind: 'lowest' } | { kind: 'level'; height: number };

export interface VolumeGrid {
  /** Centre of cell (0, 0). */
  x0: number;
  z0: number;
  cell: number;
  nx: number;
  nz: number;
  /** Terrain height per cell centre (row-major, i + j * nx); NaN outside the polygon or where the scan has a hole. */
  heights: Float32Array;
}

export interface VolumeResult {
  /** Horizontal area inside the polygon, without the excluded parts (m²). */
  area: number;
  /** Horizontal area of the excluded parts (m²). */
  excluded: number;
  /** Volume of terrain above the base (m³): the hill. */
  fill: number;
  /** Volume between base and terrain where the terrain lies below the base (m³). */
  cut: number;
  /** Highest point of the terrain above the base (m). */
  maxAbove: number;
  /** Share of the area without scan data (0–1); not included in the volumes. */
  missing: number;
  /** Height of the base at a position. */
  baseAt: (x: number, z: number) => number;
  /** Lowest and highest terrain height along the edge. */
  edgeMin: number;
  edgeMax: number;
  grid: VolumeGrid;
}

export function pointInPolygon(x: number, z: number, polygon: Point2[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

/** Horizontal area of a polygon (shoelace formula). */
export function polygonArea(polygon: Point2[]): number {
  let sum = 0;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) sum += (polygon[j].x - polygon[i].x) * (polygon[j].z + polygon[i].z);
  return Math.abs(sum) / 2;
}

/** Points along the closed polygon edge, at most `step` apart, including the corners. */
export function edgePoints(polygon: Point2[], step: number): Point2[] {
  const out: Point2[] = [];
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / step));
    for (let k = 0; k < n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, z: a.z + ((b.z - a.z) * k) / n });
  }
  return out;
}

/** Least-squares plane h = a·x + b·z + c through the points. Falls back to the mean height if they are collinear. */
export function fitPlane(points: { x: number; z: number; h: number }[]): (x: number, z: number) => number {
  const n = points.length;
  if (!n) throw new Error('Keine Randhöhen vorhanden.');
  let mx = 0, mz = 0, mh = 0;
  for (const p of points) { mx += p.x; mz += p.z; mh += p.h; }
  mx /= n; mz /= n; mh /= n;
  let sxx = 0, szz = 0, sxz = 0, sxh = 0, szh = 0;
  for (const p of points) {
    const dx = p.x - mx, dz = p.z - mz, dh = p.h - mh;
    sxx += dx * dx; szz += dz * dz; sxz += dx * dz; sxh += dx * dh; szh += dz * dh;
  }
  const det = sxx * szz - sxz * sxz;
  if (Math.abs(det) < 1e-9 * Math.max(1, sxx * szz)) return () => mh;
  const a = (sxh * szz - szh * sxz) / det;
  const b = (szh * sxx - sxh * sxz) / det;
  return (x, z) => mh + a * (x - mx) + b * (z - mz);
}

/**
 * Volume of the terrain inside the polygon relative to the base, by sampling the terrain on a regular grid.
 * The grid is chosen so that at most `maxCells` cells cover the polygon's bounding box.
 */
export function computeVolume(
  polygon: Point2[],
  heightAt: (x: number, z: number) => number | null,
  base: AreaBase,
  maxCells = 100000,
  /** Polygons inside the area that are left out (e.g. buildings). The base still comes from the outer edge. */
  holes: Point2[][] = [],
): VolumeResult {
  if (polygon.length < 3) throw new Error('Eine Fläche braucht mindestens drei Punkte.');
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of polygon) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z); }
  const w = maxX - minX;
  const d = maxZ - minZ;
  if (w <= 0 || d <= 0) throw new Error('Die Fläche ist zu schmal.');
  const cell = Math.max(0.05, Math.sqrt((w * d) / maxCells));
  const nx = Math.max(1, Math.ceil(w / cell));
  const nz = Math.max(1, Math.ceil(d / cell));
  const x0 = minX + (w - (nx - 1) * cell) / 2;
  const z0 = minZ + (d - (nz - 1) * cell) / 2;

  // Base from the terrain along the edge.
  const edge: { x: number; z: number; h: number }[] = [];
  for (const p of edgePoints(polygon, Math.max(cell, 0.05))) {
    const h = heightAt(p.x, p.z);
    if (h !== null) edge.push({ ...p, h });
  }
  let edgeMin = Infinity, edgeMax = -Infinity;
  for (const p of edge) { edgeMin = Math.min(edgeMin, p.h); edgeMax = Math.max(edgeMax, p.h); }
  let baseAt: (x: number, z: number) => number;
  if (base.kind === 'level') baseAt = () => base.height;
  else {
    if (edge.length < 3) throw new Error('Entlang des Flächenrands fehlen Scandaten. Setze die Punkte auf den Scan.');
    baseAt = base.kind === 'lowest' ? () => edgeMin : fitPlane(edge);
  }

  const heights = new Float32Array(nx * nz).fill(NaN);
  const cellArea = cell * cell;
  let inside = 0, excludedCells = 0, missingCells = 0, fill = 0, cut = 0, maxAbove = -Infinity;
  const usedHoles = holes.filter((h) => h.length >= 3);
  for (let j = 0; j < nz; j++) {
    const z = z0 + j * cell;
    for (let i = 0; i < nx; i++) {
      const x = x0 + i * cell;
      if (!pointInPolygon(x, z, polygon)) continue;
      if (usedHoles.some((h) => pointInPolygon(x, z, h))) { excludedCells++; continue; }
      inside++;
      const h = heightAt(x, z);
      if (h === null) { missingCells++; continue; }
      heights[i + j * nx] = h;
      const above = h - baseAt(x, z);
      if (above > 0) fill += above * cellArea; else cut -= above * cellArea;
      maxAbove = Math.max(maxAbove, above);
    }
  }
  if (!inside) throw new Error(excludedCells ? 'Die ganze Fläche ist ausgespart.' : 'Die Fläche ist zu klein.');
  // The grid approximates the edge in steps of one cell; scale to the exact polygon area (if the polygon is simple).
  const gridArea = inside * cellArea;
  const exact = polygonArea(polygon) * inside / (inside + excludedCells);
  const scale = exact / gridArea > 0.8 && exact / gridArea < 1.25 ? exact / gridArea : 1;
  fill *= scale;
  cut *= scale;
  return {
    area: gridArea * scale, excluded: excludedCells * cellArea * scale, fill, cut, maxAbove: Number.isFinite(maxAbove) ? maxAbove : 0,
    missing: missingCells / inside, baseAt, edgeMin, edgeMax,
    grid: { x0, z0, cell, nx, nz, heights },
  };
}

/** Truck types with their load of loose loam per trip (m³). */
export const TRUCKS = [
  { name: '3-Achs-Kipper', min: 5, max: 7 },
  { name: '4-Achs-Kipper', min: 8, max: 10 },
  { name: 'Sattelkipper', min: 12, max: 16 },
  { name: 'LKW mit Tandem-Anhänger', min: 15, max: 20 },
] as const;

/**
 * Conversion factors to the loose state (as transported).
 * bankToLoose: grown ground → loose (Auflockerungsfaktor). compactedToLoose: compacted → loose.
 */
export interface EarthFactors { bankToLoose: number; compactedToLoose: number }
export const DEFAULT_FACTORS: EarthFactors = { bankToLoose: 1.25, compactedToLoose: 1.11 };

/** State of the measured earth: compacted, grown/undisturbed ground (gewachsen) or a loose heap. */
export type EarthState = 'compacted' | 'bank' | 'loose';

export interface Earthworks {
  /** Volume as grown ground (m³). */
  bank: number;
  /** Loose volume, as transported (m³). */
  loose: number;
  /** Volume when compacted (m³). */
  compacted: number;
  /** Trips per truck type for the loose volume: fewest (full load) to most (smallest load). */
  trips: { name: string; min: number; max: number; loadMin: number; loadMax: number }[];
}

/** Earth quantities and truck trips for a measured volume in the given state. */
export function earthworks(measured: number, state: EarthState = 'compacted', factors: EarthFactors = DEFAULT_FACTORS): Earthworks {
  const loose = measured * (state === 'bank' ? factors.bankToLoose : state === 'compacted' ? factors.compactedToLoose : 1);
  const trips = TRUCKS.map((t) => ({
    name: t.name, loadMin: t.min, loadMax: t.max,
    min: Math.ceil(loose / t.max - 1e-9), max: Math.ceil(loose / t.min - 1e-9),
  }));
  return { bank: loose / factors.bankToLoose, loose, compacted: loose / factors.compactedToLoose, trips };
}
