import * as THREE from 'three';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { num } from './chart';
import type { Point2 } from './profile';
import type { Scan } from './scan';
import { computeVolume, DEFAULT_FACTORS, earthworks, pointInPolygon, type AreaBase, type EarthFactors, type EarthState, type VolumeResult } from './volume';

/**
 * Volume areas: polygons drawn on the scan; for each, the earth volume above a base surface is computed.
 * Owns the area list in the sidebar, the 3D outlines, fills and labels, and drawing/editing of the polygons.
 */

export interface Area {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  points: Point2[];
  /** Excluded parts inside the area (e.g. buildings), left out of the volume. */
  holes: Point2[][];
  base: AreaBase;
  /** State of the measured earth: compacted (default), grown ground or a loose heap. */
  state: EarthState;
}

export interface AreaProject { name: string; color: string; visible: boolean; points: Point2[]; holes?: Point2[][]; base: AreaBase; state?: EarthState }

export interface AreaHost {
  root: THREE.Group;
  scan(): Scan | null;
  /** Terrain height as shown (with a comparison: the blend of both scans). */
  heightAt(x: number, z: number): number | null;
  /** Changes whenever the shown terrain changes (e.g. the comparison slider), so volumes are recomputed. */
  terrainKey(): string;
  /** True while the shown terrain is changing continuously; volumes are then coarse previews. */
  terrainMoving(): boolean;
  /** Local zero height (model units), for showing and entering fixed base heights. */
  zero(): number;
  pickGround(clientX: number, clientY: number): Point2 | null;
  toScreen(x: number, y: number, z: number): { x: number; y: number; behind: boolean };
  /** Record an undo step (before a change). */
  remember(): void;
  /** Something changed that affects other UI (buttons, help text). */
  changed(): void;
  setStatus(message: string, level?: 'normal' | 'warn' | 'error'): void;
  spriteMaterial(color: string): THREE.SpriteMaterial;
  selectedMaterial: THREE.SpriteMaterial;
}

/** Tileable diagonal hatching (white lines on transparent), tinted by the material colour. Shared by all bases. */
let hatch: THREE.CanvasTexture | null = null;
function hatchTexture(): THREE.CanvasTexture {
  if (hatch) return hatch;
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 7;
  ctx.lineCap = 'square';
  for (const offset of [-size, 0, size]) {
    ctx.beginPath();
    ctx.moveTo(offset, size);
    ctx.lineTo(offset + size, 0);
    ctx.stroke();
  }
  hatch = new THREE.CanvasTexture(canvas);
  hatch.wrapS = hatch.wrapT = THREE.RepeatWrapping;
  hatch.anisotropy = 4;
  hatch.colorSpace = THREE.SRGBColorSpace;
  return hatch;
}

/** Outline colour of excluded parts (buildings). */
const HOLE_COLOR = '#e8eef0';
const PALETTE = ['#ffb000', '#00b4d8', '#ff5d8f', '#7bd389', '#c77dff', '#ff7b00', '#2ec4b6', '#e9ff70'];
const FULL_CELLS = 100000;
const PREVIEW_CELLS = 6000;
const ICON_EYE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>';
const ICON_EYE_OFF = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 3l18 18M10.6 5.1A10.8 10.8 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6A17 17 0 0 0 2 12s3.6 7 10 7a10 10 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
const ICON_TRASH = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
export const formatVolume = (m3: number) => `${num(m3, m3 < 100 ? 2 : 1)} m³`;

/** A corner of an area: ring 0 is the outer edge, ring n the n-th excluded part. */
interface Corner { ring: number; index: number }
const sameCorner = (a: Corner | null, b: Corner | null) => !!a && !!b && a.ring === b.ring && a.index === b.index;
const ringOf = (area: Area, ring: number): Point2[] => (ring === 0 ? area.points : area.holes[ring - 1]);
const copyArea = (a: Area): Area => ({ ...a, points: a.points.map((p) => ({ ...p })), holes: a.holes.map((h) => h.map((p) => ({ ...p }))), base: { ...a.base } });

interface Graphics { key: string; group: THREE.Group; markers: THREE.Sprite[]; label: THREE.Sprite | null; dispose: () => void }
interface Computed { key: string; result: VolumeResult | null; error: string | null }

export class AreaTool {
  areas: Area[] = [];
  selectedId: string | null = null;
  /** Points of the polygon being drawn, or null when not drawing. */
  draft: Point2[] | null = null;
  /** Auflockerungs- and Verdichtungsfaktor for the truck calculation; saved with the project. */
  factors: EarthFactors = { ...DEFAULT_FACTORS };
  /** Show the volume labels in the 3D view (layers panel). */
  showLabels = true;
  /** Show the base surface of the selected area (layers panel). */
  showBase = true;

  private counter = 0;
  private computed = new Map<string, Computed>();
  private graphics = new Map<string, Graphics>();
  private draftGfx: Graphics | null = null;
  private cursor: Point2 | null = null;
  private moveFrame = 0;
  /** When drawing an excluded part: the area it belongs to. */
  private draftHoleOf: string | null = null;
  private drag: { corner: Corner; startX: number; startY: number; moved: boolean } | null = null;
  private hoverCorner: Corner | null = null;
  private selectedCorner: Corner | null = null;
  private shownZero = NaN;
  /** Whether the full figures and settings of the selected area are expanded. */
  private moreOpen = false;
  private readonly list: HTMLElement;
  private readonly details: HTMLElement;
  private readonly addButton: HTMLButtonElement;

  constructor(private host: AreaHost) {
    this.list = document.getElementById('area-list')!;
    this.details = document.getElementById('area-details')!;
    this.addButton = document.getElementById('add-area') as HTMLButtonElement;
    this.addButton.addEventListener('click', () => (this.draft ? this.finishDraft() : this.startDraft()));
    document.getElementById('cancel-area')!.addEventListener('click', () => this.cancelDraft());
    this.bindList();
    this.bindDetails();
    this.render();
  }

  get drawing(): boolean { return this.draft !== null; }
  get drawingHole(): boolean { return this.draft !== null && this.draftHoleOf !== null; }
  get dragging(): boolean { return this.drag !== null; }
  get selected(): Area | null { return this.areas.find((a) => a.id === this.selectedId) ?? null; }

  // ------------------------------------------------------------ state, undo, project

  reset(): void {
    this.areas = [];
    this.selectedId = null;
    this.draft = null;
    this.counter = 0;
    this.computed.clear();
    this.refresh();
  }

  snapshot(): Area[] {
    return this.areas.map(copyArea);
  }

  restore(areas: Area[]): void {
    this.areas = areas.map(copyArea);
    if (!this.selected) this.selectedId = null;
    this.selectedCorner = null;
    this.refresh();
  }

  toProject(): AreaProject[] {
    return this.areas.map((a) => ({ name: a.name, color: a.color, visible: a.visible, points: a.points, holes: a.holes.length ? a.holes : undefined, base: a.base, state: a.state }));
  }

  load(areas: AreaProject[], factors?: EarthFactors): void {
    this.reset();
    this.factors = factors ? { ...factors } : { ...DEFAULT_FACTORS };
    this.areas = areas.map((a) => ({ ...this.create(a.name), color: a.color, visible: a.visible, points: a.points, holes: a.holes ?? [], base: a.base, state: a.state ?? 'compacted' }));
    this.refresh();
  }

  private create(name?: string): Area {
    this.counter++;
    const used = new Set(this.areas.map((a) => a.color));
    const color = PALETTE.find((c) => !used.has(c)) ?? PALETTE[this.areas.length % PALETTE.length];
    return { id: `area-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`, name: name ?? `Fläche ${this.counter}`, color, visible: true, points: [], holes: [], base: { kind: 'plane' }, state: 'compacted' };
  }

  /** Show or hide areas (all if no id is given). */
  setVisible(visible: boolean, id?: string): void {
    for (const area of this.areas) if (!id || area.id === id) area.visible = visible;
    this.refresh();
  }

  /** Volume figure for lists elsewhere (layers panel). */
  volumeText(area: Area): string {
    if (area.points.length < 3) return '';
    return this.result(area).result ? formatVolume(this.result(area).result!.fill) : '—';
  }

  select(id: string | null): void {
    if (this.selectedId === id) return;
    this.selectedId = id;
    this.selectedCorner = null;
    this.hoverCorner = null;
    this.refresh();
  }

  // ------------------------------------------------------------ volume

  /** Volume of an area (cached). While a corner is being dragged, a coarse preview is computed instead. */
  result(area: Area, preview = false): Computed {
    const scan = this.host.scan();
    preview ||= !!this.drag?.moved || this.host.terrainMoving();
    const key = `${JSON.stringify(area.points)}|${JSON.stringify(area.holes)}|${JSON.stringify(area.base)}|${this.host.terrainKey()}`;
    const slot = `${area.id}|${preview}`;
    const cached = this.computed.get(slot);
    if (cached?.key === key) return cached;
    let computed: Computed;
    if (!scan) computed = { key, result: null, error: 'Kein Scan geladen.' };
    else {
      try { computed = { key, result: computeVolume(area.points, (x, z) => this.host.heightAt(x, z), area.base, preview ? PREVIEW_CELLS : FULL_CELLS, area.holes), error: null }; }
      catch (error) { computed = { key, result: null, error: error instanceof Error ? error.message : String(error) }; }
    }
    this.computed.set(slot, computed);
    return computed;
  }

  // ------------------------------------------------------------ drawing

  startDraft(): void {
    if (!this.host.scan()) return;
    this.draft = [];
    this.draftHoleOf = null;
    this.cursor = null;
    this.select(null);
    this.host.setStatus('Fläche zeichnen: Eckpunkte um den Hügel setzen. Zum Schließen den ersten Punkt anklicken, doppelklicken oder Enter drücken.');
    this.refresh();
  }

  /** Draw an excluded part (e.g. around a building) inside the selected area. */
  startHole(): void {
    const area = this.selected;
    if (!this.host.scan() || !area) return;
    this.draft = [];
    this.draftHoleOf = area.id;
    this.cursor = null;
    this.selectedCorner = null;
    this.host.setStatus(`Aussparung in „${area.name}“ zeichnen: Eckpunkte um das Gebäude setzen. Zum Schließen den ersten Punkt anklicken, doppelklicken oder Enter drücken.`);
    this.refresh();
  }

  cancelDraft(): void {
    if (!this.draft) return;
    this.draft = null;
    this.cursor = null;
    this.host.setStatus(this.draftHoleOf ? 'Aussparung abgebrochen.' : 'Fläche zeichnen abgebrochen.');
    this.draftHoleOf = null;
    this.refresh();
  }

  finishDraft(): void {
    if (!this.draft) return;
    if (this.draft.length < 3) { this.host.setStatus('Eine Fläche braucht mindestens drei Punkte.', 'warn'); return; }
    this.host.remember();
    const holeOf = this.areas.find((a) => a.id === this.draftHoleOf);
    if (holeOf) {
      holeOf.holes.push(this.draft);
      this.draft = null;
      this.draftHoleOf = null;
      this.cursor = null;
      this.selectedId = holeOf.id;
      const { result, error } = this.result(holeOf);
      this.host.setStatus(result ? `Aussparung angelegt. ${holeOf.name}: ${formatVolume(result.fill)} über der Basis.` : `${holeOf.name}: ${error}`, result ? 'normal' : 'warn');
      this.refresh();
      return;
    }
    const area = this.create();
    area.points = this.draft;
    this.areas.push(area);
    this.draft = null;
    this.cursor = null;
    this.selectedId = area.id;
    const { result, error } = this.result(area);
    this.host.setStatus(result ? `${area.name}: ${formatVolume(result.fill)} über der Basis.` : `${area.name}: ${error}`, result ? 'normal' : 'warn');
    this.refresh();
  }

  /**
   * Left click (without dragging) on the 3D view while drawing. `clicks` is the click count (2 = double click):
   * the first click of a double click sets a point, the second closes the polygon.
   */
  click(clientX: number, clientY: number, clicks = 1): void {
    if (!this.draft) return;
    if (clicks >= 2) {
      if (this.draft.length >= 3) this.finishDraft();
      else this.host.setStatus('Zum Schließen braucht die Fläche mindestens drei Punkte.', 'warn');
      return;
    }
    const first = this.draft.length >= 3 ? this.screenOf(this.draft[0]) : null;
    // A click on the first point closes the polygon as well.
    if (first && Math.hypot(first.x - clientX, first.y - clientY) < 12) {
      this.finishDraft();
      return;
    }
    const point = this.host.pickGround(clientX, clientY);
    if (!point) { this.host.setStatus('Klicke auf einen sichtbaren Teil des Scans, um einen Eckpunkt zu setzen.', 'warn'); return; }
    this.draft.push(point);
    this.refresh();
  }

  // ------------------------------------------------------------ pointer and keys (called by main)

  /** Left button down. Returns true if it grabbed a corner of the selected area (main then disables orbiting). */
  pointerDown(event: PointerEvent): boolean {
    if (this.draft || event.button !== 0) return false;
    const corner = this.pickCorner(event.clientX, event.clientY);
    if (!corner) return false;
    this.drag = { corner, startX: event.clientX, startY: event.clientY, moved: false };
    this.selectedCorner = corner;
    this.updateMarkers();
    return true;
  }

  /** Pointer move. Returns true if it was handled (dragging a corner). */
  pointerMove(event: PointerEvent): boolean {
    const area = this.selected;
    if (this.drag && area) {
      if (!this.drag.moved) {
        if (Math.hypot(event.clientX - this.drag.startX, event.clientY - this.drag.startY) < 3) return true;
        this.host.remember();
        this.drag.moved = true;
      }
      const { clientX, clientY } = event;
      if (!this.moveFrame) this.moveFrame = requestAnimationFrame(() => {
        this.moveFrame = 0;
        const point = this.host.pickGround(clientX, clientY);
        if (point && this.drag) { ringOf(area, this.drag.corner.ring)[this.drag.corner.index] = point; this.refresh(false, true); }
      });
      return true;
    }
    if (this.draft && event.buttons === 0) {
      const { clientX, clientY } = event;
      if (!this.moveFrame) this.moveFrame = requestAnimationFrame(() => {
        this.moveFrame = 0;
        this.cursor = this.host.pickGround(clientX, clientY);
        this.buildDraft();
      });
      return false;
    }
    if (event.buttons === 0 && area?.visible) {
      const next = this.pickCorner(event.clientX, event.clientY);
      if (!sameCorner(next, this.hoverCorner) && (next || this.hoverCorner)) { this.hoverCorner = next; this.updateMarkers(); }
    }
    return false;
  }

  /** True if the cursor is over a corner of the selected area (for the cursor style). */
  get hovering(): boolean { return this.hoverCorner !== null; }

  endDrag(): void {
    if (!this.drag) return;
    if (this.moveFrame) { cancelAnimationFrame(this.moveFrame); this.moveFrame = 0; }
    const moved = this.drag.moved;
    this.drag = null;
    if (moved) this.refresh();
  }

  /** Right click without moving. Returns true if handled (removes the clicked point of the drawing or a corner). */
  rightClick(clientX: number, clientY: number): boolean {
    if (this.draft) {
      let nearest = -1;
      let best = 14;
      this.draft.forEach((p, i) => {
        const s = this.screenOf(p);
        const d = s ? Math.hypot(s.x - clientX, s.y - clientY) : Infinity;
        if (d < best) { best = d; nearest = i; }
      });
      if (nearest >= 0) { this.draft.splice(nearest, 1); this.refresh(); }
      return true;
    }
    const area = this.selected;
    const corner = this.pickCorner(clientX, clientY);
    if (!area || !corner) return false;
    return this.removeCorner(area, corner);
  }

  /** Left click in navigate mode that hit no route: select the area under the cursor, or deselect. */
  selectAt(clientX: number, clientY: number): boolean {
    const point = this.host.pickGround(clientX, clientY);
    const hit = point ? [...this.areas].reverse().find((a) => a.visible && a.points.length >= 3 && pointInPolygon(point.x, point.z, a.points)) : undefined;
    this.select(hit?.id ?? null);
    return !!hit;
  }

  /** Keyboard. Returns true if handled. */
  key(event: KeyboardEvent): boolean {
    if (this.draft) {
      if (event.key === 'Enter') { this.finishDraft(); return true; }
      if (event.key === 'Escape') { this.cancelDraft(); return true; }
      if (event.key === 'Backspace' || event.key === 'Delete') { this.draft.pop(); this.refresh(); return true; }
      return false;
    }
    const area = this.selected;
    if (area && (event.key === 'Delete' || event.key === 'Backspace') && this.selectedCorner) {
      return this.removeCorner(area, this.selectedCorner);
    }
    if (area && event.key === 'Escape') { this.select(null); return true; }
    return false;
  }

  private removeCorner(area: Area, corner: Corner): boolean {
    const ring = ringOf(area, corner.ring);
    if (ring.length <= 3) {
      this.host.setStatus(corner.ring === 0 ? 'Eine Fläche braucht mindestens drei Punkte. Lösche stattdessen die Fläche.' : 'Eine Aussparung braucht mindestens drei Punkte. Lösche stattdessen die Aussparung.', 'warn');
      return true;
    }
    this.host.remember();
    ring.splice(corner.index, 1);
    this.selectedCorner = null;
    this.refresh();
    return true;
  }

  // ------------------------------------------------------------ per frame

  /** Keep sprites at a constant screen size. */
  update(spriteScale: (px: number) => number): void {
    const all = [...this.graphics.values(), ...(this.draftGfx ? [this.draftGfx] : [])];
    for (const gfx of all) {
      for (const sprite of gfx.markers) sprite.scale.setScalar(spriteScale(sprite.userData.px as number));
      if (gfx.label) {
        const s = spriteScale(gfx.label.userData.px as number);
        gfx.label.scale.set(s * (gfx.label.userData.aspect as number), s, 1);
      }
    }
  }

  /** Called from main's UI update; re-renders fixed heights when the local zero changes. */
  syncZero(): void {
    if (this.host.zero() !== this.shownZero) this.renderDetails();
  }

  // ------------------------------------------------------------ rendering

  /** Rebuild 3D graphics and (unless `list` is false) the sidebar. */
  refresh(list = true, preview = false): void {
    const ids = new Set(this.areas.map((a) => a.id));
    for (const [id, gfx] of this.graphics) if (!ids.has(id)) { gfx.dispose(); this.graphics.delete(id); this.computed.delete(`${id}|true`); this.computed.delete(`${id}|false`); }
    for (const area of this.areas) {
      const selected = area.id === this.selectedId;
      const key = `${JSON.stringify(area.points)}|${JSON.stringify(area.holes)}|${JSON.stringify(area.base)}|${area.color}|${area.visible}|${selected}|${preview}|${!!this.host.scan()}|${this.showLabels}|${this.showBase}|${this.host.terrainKey()}`;
      const existing = this.graphics.get(area.id);
      if (existing?.key === key) continue;
      existing?.dispose();
      this.graphics.set(area.id, this.build(area, selected, preview, key));
    }
    this.updateMarkers();
    this.buildDraft();
    if (list) this.render();
    else this.renderMeta();
    this.host.changed();
  }

  private lift(): number {
    const scan = this.host.scan();
    if (!scan) return 0.03;
    const size = scan.bounds.getSize(new THREE.Vector3());
    return Math.max(Math.max(size.x, size.z) * 0.0004, 0.03);
  }

  private build(area: Area, selected: boolean, preview: boolean, key: string): Graphics {
    const group = new THREE.Group();
    const disposables: { dispose(): void }[] = [];
    const gfx: Graphics = { key, group, markers: [], label: null, dispose: () => { this.host.root.remove(group); disposables.forEach((d) => d.dispose()); } };
    const scan = this.host.scan();
    if (!scan || !area.visible || area.points.length < 2) return gfx;
    const lift = this.lift();
    const color = new THREE.Color(area.color);
    const { result } = this.result(area, preview);

    // Outline, draped on the terrain.
    const outline = this.drapedLine(area.points, true, lift);
    if (outline.length) {
      const geometry = new LineSegmentsGeometry();
      geometry.setPositions(outline);
      const material = new LineMaterial({ color, linewidth: selected ? 3.5 : 2.5, depthTest: false, transparent: true, dashed: false });
      const line = new LineSegments2(geometry, material);
      line.renderOrder = 5;
      group.add(line);
      disposables.push(geometry, material);
    }
    // Excluded parts: outlines in a light neutral colour.
    for (const hole of area.holes) {
      const positions = this.drapedLine(hole, true, lift);
      if (!positions.length) continue;
      const geometry = new LineSegmentsGeometry();
      geometry.setPositions(positions);
      const material = new LineMaterial({ color: new THREE.Color(HOLE_COLOR), linewidth: selected ? 3 : 2, depthTest: false, transparent: true });
      const line = new LineSegments2(geometry, material);
      line.renderOrder = 5;
      group.add(line);
      disposables.push(geometry, material);
    }

    // Tinted fill of the measured terrain.
    if (result) {
      const { x0, z0, cell, nx, nz, heights } = result.grid;
      const positions: number[] = [];
      const index: number[] = [];
      const vertex = new Int32Array(nx * nz).fill(-1);
      const at = (i: number, j: number) => {
        const k = i + j * nx;
        if (vertex[k] < 0) { vertex[k] = positions.length / 3; positions.push(x0 + i * cell, heights[k] + lift * 0.5, z0 + j * cell); }
        return vertex[k];
      };
      for (let j = 0; j + 1 < nz; j++) {
        for (let i = 0; i + 1 < nx; i++) {
          const k = i + j * nx;
          if (Number.isNaN(heights[k]) || Number.isNaN(heights[k + 1]) || Number.isNaN(heights[k + nx]) || Number.isNaN(heights[k + nx + 1])) continue;
          const a = at(i, j), b = at(i + 1, j), c = at(i, j + 1), d = at(i + 1, j + 1);
          index.push(a, c, b, b, c, d);
        }
      }
      if (index.length) {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        geometry.setIndex(index);
        const material = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: selected ? 0.32 : 0.22, side: THREE.DoubleSide, depthTest: false, depthWrite: false });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.renderOrder = 2;
        group.add(mesh);
        disposables.push(geometry, material);
      }

      // Volume label at the centre.
      if (this.showLabels) {
      let cx = 0, cz = 0;
      for (const p of area.points) { cx += p.x; cz += p.z; }
      cx /= area.points.length; cz /= area.points.length;
      const h = this.host.heightAt(cx, cz) ?? result.edgeMax;
      const label = this.labelSprite(`${area.name}: ${formatVolume(result.fill)}`, area.color);
      label.position.set(cx, h + lift * 4, cz);
      group.add(label);
      gfx.label = label;
      disposables.push(label.material.map!, label.material);
      }
    }

    // Base surface of the selected area: clearly visible where nothing covers it (from below, or where the
    // terrain dips under it), faintly through the terrain.
    if (selected && this.showBase && result && area.points.length >= 3) this.buildBase(area, result, color, group, disposables);

    // Corner points of the selected area, for editing.
    if (selected) {
      const material = this.host.spriteMaterial(area.color);
      disposables.push(material);
      const holeMaterial = this.host.spriteMaterial(HOLE_COLOR);
      disposables.push(holeMaterial);
      [area.points, ...area.holes].forEach((ring, r) => ring.forEach((p, i) => {
        const sprite = new THREE.Sprite(r ? holeMaterial : material);
        sprite.position.set(p.x, (this.host.heightAt(p.x, p.z) ?? 0) + lift, p.z);
        sprite.renderOrder = 11;
        sprite.userData.corner = { ring: r, index: i };
        sprite.userData.base = r ? holeMaterial : material;
        group.add(sprite);
        gfx.markers.push(sprite);
      }));
    }
    this.host.root.add(group);
    return gfx;
  }

  private buildBase(area: Area, result: VolumeResult, color: THREE.Color, group: THREE.Group, disposables: { dispose(): void }[]): void {
    const contour = area.points.map((p) => new THREE.Vector2(p.x, p.z));
    const holes = area.holes.filter((h) => h.length >= 3).map((h) => h.map((p) => new THREE.Vector2(p.x, p.z)));
    let faces: number[][];
    try { faces = THREE.ShapeUtils.triangulateShape(contour, holes); } catch { return; }
    if (!faces.length) return;
    // Indices refer to contour + holes as triangulateShape left them (it drops duplicate end points).
    // Hatching in world units: one diagonal line about every `spacing` metres, scaled to the area's size.
    const spacing = Math.max(0.2, Math.sqrt(result.area + result.excluded) / 25);
    const positions: number[] = [];
    const uvs: number[] = [];
    for (const v of [...contour, ...holes.flat()]) {
      positions.push(v.x, result.baseAt(v.x, v.y), v.y);
      uvs.push(v.x / spacing, v.y / spacing);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(faces.flat());
    const fill = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1 });
    const hatch = new THREE.MeshBasicMaterial({ color, map: hatchTexture(), transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
    const ghost = new THREE.MeshBasicMaterial({ color, map: hatch.map, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthTest: false, depthWrite: false });
    const behind = new THREE.Mesh(geometry, ghost);
    const front = new THREE.Mesh(geometry, fill);
    const lines = new THREE.Mesh(geometry, hatch);
    behind.renderOrder = 3;
    front.renderOrder = 4;
    lines.renderOrder = 4;
    group.add(behind, front, lines);
    // Edge of the base, so its height along the outline can be compared with the terrain.
    const edge: number[] = [];
    for (const ring of [area.points, ...area.holes.filter((h) => h.length >= 3)]) {
      ring.forEach((a, i) => {
        const b = ring[(i + 1) % ring.length];
        edge.push(a.x, result.baseAt(a.x, a.z), a.z, b.x, result.baseAt(b.x, b.z), b.z);
      });
    }
    const edgeGeometry = new LineSegmentsGeometry();
    edgeGeometry.setPositions(edge);
    const edgeMaterial = new LineMaterial({ color, linewidth: 1.5, transparent: true, opacity: 0.9, depthTest: false });
    const edgeLine = new LineSegments2(edgeGeometry, edgeMaterial);
    edgeLine.renderOrder = 5;
    group.add(edgeLine);
    disposables.push(geometry, fill, hatch, ghost, edgeGeometry, edgeMaterial);
  }

  private buildDraft(): void {
    this.draftGfx?.dispose();
    this.draftGfx = null;
    const scan = this.host.scan();
    if (!this.draft || !scan) return;
    const group = new THREE.Group();
    const disposables: { dispose(): void }[] = [];
    const gfx: Graphics = { key: '', group, markers: [], label: null, dispose: () => { this.host.root.remove(group); disposables.forEach((d) => d.dispose()); } };
    const lift = this.lift();
    const color = new THREE.Color(this.draftHoleOf ? HOLE_COLOR : PALETTE[this.areas.length % PALETTE.length]);
    const points = this.cursor ? [...this.draft, this.cursor] : [...this.draft];
    const line = this.drapedLine(points, points.length >= 3, lift);
    if (line.length) {
      const geometry = new LineSegmentsGeometry();
      geometry.setPositions(line);
      const material = new LineMaterial({ color, linewidth: 2.5, depthTest: false, transparent: true, opacity: 0.9 });
      const mesh = new LineSegments2(geometry, material);
      mesh.renderOrder = 7;
      group.add(mesh);
      disposables.push(geometry, material);
    }
    const material = this.host.spriteMaterial(`#${color.getHexString()}`);
    disposables.push(material);
    this.draft.forEach((p, i) => {
      const sprite = new THREE.Sprite(material);
      sprite.position.set(p.x, (this.host.heightAt(p.x, p.z) ?? 0) + lift, p.z);
      sprite.renderOrder = 12;
      sprite.userData.px = i === 0 && this.draft!.length >= 3 ? 17 : 12;
      group.add(sprite);
      gfx.markers.push(sprite);
    });
    this.host.root.add(group);
    this.draftGfx = gfx;
  }

  /** Line segment positions along the polygon edge, following the terrain. */
  private drapedLine(points: Point2[], closed: boolean, lift: number): number[] {
    const scan = this.host.scan();
    if (!scan || points.length < 2) return [];
    let perimeter = 0;
    const count = closed ? points.length : points.length - 1;
    for (let i = 0; i < count; i++) { const a = points[i], b = points[(i + 1) % points.length]; perimeter += Math.hypot(b.x - a.x, b.z - a.z); }
    const step = Math.max(0.05, perimeter / 3000);
    const path: Point2[] = [];
    for (let i = 0; i < count; i++) {
      const a = points[i], b = points[(i + 1) % points.length];
      const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / step));
      for (let k = 0; k < n; k++) path.push({ x: a.x + ((b.x - a.x) * k) / n, z: a.z + ((b.z - a.z) * k) / n });
    }
    path.push(closed ? points[0] : points[points.length - 1]);
    const out: number[] = [];
    let prev: THREE.Vector3 | null = null;
    for (const p of path) {
      const h = this.host.heightAt(p.x, p.z);
      const v = h === null ? null : new THREE.Vector3(p.x, h + lift, p.z);
      if (prev && v) out.push(prev.x, prev.y, prev.z, v.x, v.y, v.z);
      prev = v;
    }
    return out;
  }

  private labelSprite(text: string, color: string): THREE.Sprite {
    const px = 13;
    const scale = 3;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d')!;
    const font = `600 ${px * scale}px system-ui, sans-serif`;
    ctx.font = font;
    const pad = 7 * scale;
    canvas.width = Math.ceil(ctx.measureText(text).width + pad * 2 + 10 * scale);
    canvas.height = Math.ceil(px * scale * 1.9);
    ctx.font = font;
    ctx.fillStyle = '#10232ae6';
    ctx.beginPath();
    ctx.roundRect(0, 0, canvas.width, canvas.height, 6 * scale);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(pad + 3 * scale, canvas.height / 2, 3.5 * scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, pad + 10 * scale, canvas.height / 2 + scale);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, sizeAttenuation: false, depthTest: false, transparent: true }));
    sprite.renderOrder = 15;
    sprite.center.set(0.5, 0);
    sprite.userData.px = canvas.height / scale;
    sprite.userData.aspect = canvas.width / canvas.height;
    return sprite;
  }

  private updateMarkers(): void {
    const gfx = this.selectedId ? this.graphics.get(this.selectedId) : undefined;
    if (!gfx) return;
    for (const sprite of gfx.markers) {
      const corner = sprite.userData.corner as Corner;
      const selected = sameCorner(corner, this.selectedCorner);
      sprite.material = selected ? this.host.selectedMaterial : (sprite.userData.base as THREE.SpriteMaterial);
      sprite.userData.px = selected ? 16 : sameCorner(corner, this.hoverCorner) ? 17 : corner.ring ? 10 : 12;
    }
  }

  private screenOf(p: Point2): { x: number; y: number } | null {
    const h = this.host.heightAt(p.x, p.z);
    if (h === null || h === undefined) return null;
    const s = this.host.toScreen(p.x, h + this.lift(), p.z);
    return s.behind ? null : s;
  }

  private pickCorner(clientX: number, clientY: number): Corner | null {
    const area = this.selected;
    if (!area || !area.visible) return null;
    let best: Corner | null = null;
    let bestDistance = 14;
    [area.points, ...area.holes].forEach((ring, r) => ring.forEach((p, i) => {
      const s = this.screenOf(p);
      if (!s) return;
      const d = Math.hypot(s.x - clientX, s.y - clientY);
      if (d < bestDistance) { bestDistance = d; best = { ring: r, index: i }; }
    }));
    return best;
  }

  // ------------------------------------------------------------ sidebar

  private render(): void {
    const focused = document.activeElement;
    const editing = focused instanceof HTMLElement && (this.list.contains(focused) || this.details.contains(focused)) && focused.matches('input, select');
    this.addButton.disabled = !this.host.scan();
    this.addButton.textContent = this.draft ? `${this.draftHoleOf ? 'Aussparung' : 'Fläche'} schließen (${this.draft.length} Punkte)` : '＋ Fläche zeichnen';
    this.addButton.classList.toggle('active', !!this.draft);
    document.getElementById('cancel-area')!.hidden = !this.draft;
    if (editing) { this.renderMeta(); return; }
    this.list.innerHTML = this.areas.length ? this.areas.map((area) => `
      <div class="route-item ${area.id === this.selectedId ? 'active' : ''} ${area.visible ? '' : 'hidden-route'}" data-area="${area.id}">
        <label class="swatch" style="--swatch:${area.color}" title="Farbe ändern"><input type="color" value="${area.color}" data-action="color"></label>
        <div class="route-text">
          <input class="route-name" value="${escapeHtml(area.name)}" data-action="name" aria-label="Flächenname" spellcheck="false">
          <span class="route-meta" data-area-meta="${area.id}">${this.meta(area)}</span>
        </div>
        <button class="icon-button" data-action="visible" title="Fläche ${area.visible ? 'ausblenden' : 'einblenden'}">${area.visible ? ICON_EYE : ICON_EYE_OFF}</button>
        <button class="icon-button" data-action="delete" title="Fläche löschen">${ICON_TRASH}</button>
      </div>`).join('') : '<div class="hint">Noch keine Flächen.</div>';
    this.renderDetails();
  }

  private meta(area: Area): string {
    if (area.points.length < 3) return `${area.points.length} Punkte`;
    const { result, error } = this.result(area);
    return result ? `${formatVolume(result.fill)} · ${num(result.area, 1)} m²` : escapeHtml(error ?? '');
  }

  /** Update the volume figures without re-rendering inputs (while dragging or typing). */
  private renderMeta(): void {
    for (const area of this.areas) {
      const el = this.list.querySelector<HTMLElement>(`[data-area-meta="${area.id}"]`);
      if (el) el.innerHTML = this.meta(area);
    }
    const figures = this.details.querySelector<HTMLElement>('[data-figures]');
    const summary = this.details.querySelector<HTMLElement>('[data-summary]');
    const area = this.selected;
    if (figures && area) figures.innerHTML = this.figures(area);
    if (summary && area) summary.innerHTML = this.summary(area);
    const total = this.details.querySelector<HTMLElement>('[data-total]');
    if (total) total.innerHTML = this.total();
  }

  private renderDetails(): void {
    this.shownZero = this.host.zero();
    const area = this.selected;
    if (!area) { this.details.innerHTML = this.areas.length > 1 ? `<div class="area-total" data-total>${this.total()}</div>` : ''; return; }
    const levelRel = area.base.kind === 'level' ? area.base.height - this.host.zero() : 0;
    this.details.innerHTML = `
      <div class="area-details">
        <div class="area-summary" data-summary>${this.summary(area)}</div>
        <div class="area-holes">
          ${area.holes.map((_, i) => `<div class="hole-row"><span>Aussparung ${i + 1}</span><button class="icon-button" data-hole-delete="${i}" title="Aussparung löschen">${ICON_TRASH}</button></div>`).join('')}
          <button data-hole-add ${this.draft ? 'disabled' : ''} title="Polygon um ein Gebäude zeichnen, das nicht mitgerechnet wird">＋ Gebäude aussparen</button>
        </div>
        <details class="area-more" ${this.moreOpen ? 'open' : ''}>
        <summary>Details und Einstellungen</summary>
        <label class="field"><label>Basis</label>
          <select data-base>
            <option value="plane" ${area.base.kind === 'plane' ? 'selected' : ''}>Ebene durch den Rand</option>
            <option value="lowest" ${area.base.kind === 'lowest' ? 'selected' : ''}>Waagerecht, tiefster Randpunkt</option>
            <option value="level" ${area.base.kind === 'level' ? 'selected' : ''}>Feste Höhe</option>
          </select>
        </label>
        <label class="field"><label>Zustand</label>
          <select data-state>
            <option value="compacted" ${area.state === 'compacted' ? 'selected' : ''}>Verdichteter Boden</option>
            <option value="bank" ${area.state === 'bank' ? 'selected' : ''}>Gewachsener Boden</option>
            <option value="loose" ${area.state === 'loose' ? 'selected' : ''}>Lockerer Haufen</option>
          </select>
        </label>
        ${area.base.kind === 'level' ? `<div class="field"><label>Höhe der Basis (m, zur lokalen Null)</label><input data-level type="number" step="0.01" value="${Number(levelRel.toFixed(3))}"></div>` : ''}
        <div class="area-figures" data-figures>${this.figures(area)}</div>
        <div class="area-factors">
          <label title="Umrechnung verdichtet → locker">Verdichtet → locker <input data-factor="compactedToLoose" type="number" min="1" max="2" step="0.01" value="${this.factors.compactedToLoose}"></label>
          <label title="Umrechnung gewachsen → locker (Auflockerungsfaktor)">Gewachsen → locker <input data-factor="bankToLoose" type="number" min="1" max="2" step="0.01" value="${this.factors.bankToLoose}"></label>
        </div>
        </details>
        ${this.areas.length > 1 ? `<div class="area-total" data-total>${this.total()}</div>` : ''}
      </div>`;
  }

  /** Overview: measured volume, loose volume and trips with a 4-axle tipper. */
  private summary(area: Area): string {
    const { result, error } = this.result(area);
    if (!result) return `<div class="status warn">${escapeHtml(error ?? 'Keine Berechnung möglich.')}</div>`;
    const e = earthworks(result.fill, area.state, this.factors);
    const truck = e.trips.find((t) => t.name === '4-Achs-Kipper')!;
    const trips = truck.min === truck.max ? `${truck.min}` : `${truck.min}–${truck.max}`;
    const stateLabel = { compacted: 'verdichtet', bank: 'gewachsen', loose: 'locker' }[area.state];
    const warn = result.missing >= 0.01 ? `<div class="hint warn-text">${num(result.missing * 100, 0)} % der Fläche ohne Scandaten, nicht enthalten.</div>` : '';
    return `
      <div class="summary-row main"><span>Volumen (${stateLabel})</span><strong>${formatVolume(result.fill)}</strong></div>
      ${area.state === 'loose' ? '' : `<div class="summary-row"><span>Lockere Erde</span><strong>${formatVolume(e.loose)}</strong></div>`}
      <div class="summary-row"><span>4-Achs-Kipper (${truck.loadMin}–${truck.loadMax} m³)</span><strong>${trips} Fahrten</strong></div>
      ${warn}`;
  }

  private figures(area: Area): string {
    const { result, error } = this.result(area);
    if (!result) return `<div class="status warn">${escapeHtml(error ?? 'Keine Berechnung möglich.')}</div>`;
    const rows = [
      ['Volumen über Basis', `<strong>${formatVolume(result.fill)}</strong>`],
      ...(result.cut >= 0.005 ? [['Unter der Basis', formatVolume(result.cut)]] : []),
      ['Grundfläche', `${num(result.area, 1)} m²`],
      ...(result.excluded > 0 ? [['Ausgespart', `${num(result.excluded, 1)} m²`]] : []),
      ['Größte Höhe über Basis', `${num(result.maxAbove)} m`],
      ['Rasterweite', `${num(result.grid.cell)} m`],
      ...(result.missing >= 0.001 ? [['Ohne Scandaten', `${num(result.missing * 100, 1)} %`]] : []),
    ];
    const warn = result.missing >= 0.01 ? '<div class="hint warn-text">Lücken im Scan sind nicht im Volumen enthalten.</div>' : '';
    return `<dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>${warn}${this.transport(result.fill, area.state)}`;
  }

  /** Earth quantities in all states and truck trips for the measured volume. */
  private transport(measured: number, state: EarthState): string {
    if (measured < 0.005) return '';
    const e = earthworks(measured, state, this.factors);
    const range = (a: number, b: number) => (a === b ? `${a}` : `${a}–${b}`);
    // The loose volume is what the trucks carry, so it is highlighted; the measured state is marked.
    const row = (label: string, title: string, value: number, own: boolean, bold = false) =>
      `<dt title="${title}">${label}${own ? ' (gemessen)' : ''}</dt><dd>${bold ? `<strong>${formatVolume(value)}</strong>` : formatVolume(value)}</dd>`;
    return `
      <div class="area-sub">Erdmenge und Transport</div>
      <dl>
        ${row('Verdichtet', 'Lose Menge ÷ Faktor verdichtet → locker', e.compacted, state === 'compacted')}
        ${row('Gewachsener Boden', 'Lose Menge ÷ Faktor gewachsen → locker', e.bank, state === 'bank')}
        ${row('Locker (unverdichtet)', 'Gemessenes Volumen × Faktor des gemessenen Zustands', e.loose, state === 'loose', true)}
      </dl>
      <table class="truck-table">
        <thead><tr><th>LKW-Art</th><th>Ladung</th><th>Fahrten</th></tr></thead>
        <tbody>${e.trips.map((t) => `<tr><td>${t.name}</td><td>${t.loadMin}–${t.loadMax} m³</td><td><strong>${range(t.min, t.max)}</strong></td></tr>`).join('')}</tbody>
      </table>`;
  }

  private total(): string {
    const visible = this.areas.filter((a) => a.visible && a.points.length >= 3);
    let sum = 0;
    let loose = 0;
    for (const area of visible) {
      const fill = this.result(area).result?.fill ?? 0;
      sum += fill;
      loose += earthworks(fill, area.state, this.factors).loose;
    }
    return `Summe ${visible.length === this.areas.length ? 'aller' : 'der sichtbaren'} Flächen: <strong>${formatVolume(sum)}</strong> · lose ${formatVolume(loose)}`;
  }

  private bindList(): void {
    const areaOf = (target: HTMLElement) => this.areas.find((a) => a.id === target.closest<HTMLElement>('[data-area]')?.dataset.area);
    this.list.addEventListener('click', (event) => {
      const target = event.target as HTMLElement;
      const area = areaOf(target);
      if (!area) return;
      const action = target.closest<HTMLElement>('[data-action]')?.dataset.action;
      if (action === 'visible') { area.visible = !area.visible; this.refresh(); }
      else if (action === 'delete') {
        this.host.remember();
        this.areas = this.areas.filter((a) => a !== area);
        if (this.selectedId === area.id) this.selectedId = null;
        this.host.setStatus(`„${area.name}“ gelöscht. Mit „Rückgängig“ wiederherstellen.`);
        this.refresh();
      } else if (action === 'name' || action === 'color') {
        if (this.selectedId !== area.id) {
          this.selectedId = area.id;
          this.list.querySelectorAll<HTMLElement>('[data-area]').forEach((el) => el.classList.toggle('active', el.dataset.area === area.id));
          this.refresh(false);
          this.renderDetails();
        }
      } else this.select(this.selectedId === area.id ? null : area.id);
    });
    this.list.addEventListener('input', (event) => {
      const target = event.target as HTMLInputElement;
      const area = areaOf(target);
      if (!area) return;
      if (target.dataset.action === 'name') { area.name = target.value; this.refresh(false); }
      else if (target.dataset.action === 'color') { area.color = target.value; target.parentElement!.style.setProperty('--swatch', area.color); this.refresh(false); }
    });
    this.list.addEventListener('keydown', (event) => {
      const target = event.target as HTMLInputElement;
      if (target.dataset.action === 'name' && (event.key === 'Enter' || event.key === 'Escape')) target.blur();
    });
    this.list.addEventListener('focusout', (event) => {
      const target = event.target as HTMLInputElement;
      const area = areaOf(target);
      if (area && target.dataset.action === 'name' && !area.name.trim()) { area.name = 'Unbenannte Fläche'; this.refresh(); }
    });
  }

  private bindDetails(): void {
    this.details.addEventListener('click', (event) => {
      const target = event.target as HTMLElement;
      const area = this.selected;
      if (!area) return;
      if (target.closest('[data-hole-add]')) { this.startHole(); return; }
      const del = target.closest<HTMLElement>('[data-hole-delete]');
      if (del) {
        this.host.remember();
        area.holes.splice(Number(del.dataset.holeDelete), 1);
        this.selectedCorner = null;
        this.refresh();
      }
    });
    this.details.addEventListener('change', (event) => {
      const target = event.target as HTMLInputElement | HTMLSelectElement;
      const area = this.selected;
      if (!area) return;
      if (target.matches('[data-state]')) {
        this.host.remember();
        area.state = target.value === 'loose' || target.value === 'bank' ? target.value : 'compacted';
        (target as HTMLElement).blur();
        this.refresh();
      } else if (target.matches('[data-base]')) {
        this.host.remember();
        const kind = target.value as AreaBase['kind'];
        if (kind === 'level') {
          // Start from the lowest point of the edge, so the value is meaningful right away.
          const edgeMin = this.result(area).result?.edgeMin;
          area.base = { kind, height: edgeMin ?? this.host.zero() };
        } else area.base = { kind };
        (target as HTMLElement).blur();
        this.refresh();
      } else if (target.matches('[data-factor]')) {
        const key = (target as HTMLElement).dataset.factor as keyof EarthFactors;
        const value = Number(target.value.replace(',', '.'));
        if (Number.isFinite(value) && value >= 1 && value <= 2) this.factors[key] = value;
        else this.host.setStatus('Umrechnungsfaktoren müssen zwischen 1 und 2 liegen.', 'error');
        this.renderDetails();
        this.host.changed();
      } else if (target.matches('[data-level]')) {
        const value = Number(target.value.replace(',', '.'));
        if (!target.value.trim() || !Number.isFinite(value)) { this.renderDetails(); return; }
        this.host.remember();
        area.base = { kind: 'level', height: value + this.host.zero() };
        (target as HTMLElement).blur();
        this.refresh();
      }
    });
    // 'toggle' does not bubble, so listen in the capture phase.
    this.details.addEventListener('toggle', (event) => {
      if ((event.target as HTMLElement).matches('.area-more')) this.moreOpen = (event.target as HTMLDetailsElement).open;
    }, true);
    this.details.addEventListener('keydown', (event) => {
      const target = event.target as HTMLElement;
      if (target.matches('[data-level], [data-factor]') && event.key === 'Enter') target.blur();
    });
  }
}

/** Validate areas from a project file. */
export function parseAreas(value: unknown, routePoints: (v: unknown) => Point2[]): AreaProject[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 200) throw new Error('Ungültige Flächen im Projekt.');
  return value.map((item: unknown): AreaProject => {
    const a = item as Record<string, unknown> | null;
    if (!a || typeof a.name !== 'string' || typeof a.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(a.color) || typeof a.visible !== 'boolean') throw new Error('Ungültige Fläche im Projekt.');
    const b = a.base as Record<string, unknown> | undefined;
    const base: AreaBase = b?.kind === 'lowest' ? { kind: 'lowest' }
      : b?.kind === 'level' && typeof b.height === 'number' && Number.isFinite(b.height) ? { kind: 'level', height: b.height }
      : { kind: 'plane' };
    const holes = Array.isArray(a.holes) ? a.holes.slice(0, 100).map((h) => routePoints(h)) : [];
    return { name: a.name.slice(0, 200), color: a.color, visible: a.visible, points: routePoints(a.points), holes, base, state: a.state === 'loose' || a.state === 'bank' ? a.state : 'compacted' };
  });
}

/** Validate the earth factors from a project file. */
export function parseFactors(value: unknown): EarthFactors | undefined {
  const f = value as Record<string, unknown> | undefined;
  const ok = (v: unknown): v is number => typeof v === 'number' && v >= 1 && v <= 2;
  if (!f || !ok(f.bankToLoose) || !ok(f.compactedToLoose)) return undefined;
  return { bankToLoose: f.bankToLoose, compactedToLoose: f.compactedToLoose };
}
