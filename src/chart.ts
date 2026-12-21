import { drawRider, RIDER_EXTENT, RIDER_FEET_X } from './rider';
import {
  angleGeometry, dimensionGeometry, fitScale, gridSteps, locateOnSamples,
  type Dimension, type DimensionKind, type ProfilePoint, type Sample,
} from './profile';

export interface ChartState {
  samples: Sample[];
  zero: number;
  selected: number[];
  dimensions: Dimension[];
  color: string;
  /** Draw a 1.80 m rider with an enduro bike at the start, for scale. */
  showRider?: boolean;
  /** Extra filter for dimensions that are not hidden, e.g. dimensions of another comparison state. */
  showDimension?: (dimension: Dimension) => boolean;
}

/** Visible region in profile space: distance (m) and absolute height (m). */
export interface ViewRect {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

export type ChartTool = 'pan' | 'pick' | 'dimension';
type ViewMode = 'live' | 'fit' | ViewRect;

export interface Layout {
  left: number;
  top: number;
  width: number;
  height: number;
  scale: number;
  fitScale: number;
  xMin: number;
  yMin: number;
}

interface View { cx: number; cy: number; scale: number }
interface Screen { x: number; y: number }

type Drag =
  | { type: 'pan'; startX: number; startY: number; x: number; y: number; moved: boolean; button: number }
  | { type: 'handle'; id: string; which: 'a' | 'b' | 'at'; edited: boolean }
  | { type: 'move'; id: string; start: ProfilePoint; origin: Dimension; edited: boolean };

const INK = '#1c2b33';
const BRAND = '#166a82';
const HIT = 7;
const SNAP = 11;

export const KIND_LABELS: Record<DimensionKind, string> = { aligned: 'Ausgerichtet', horizontal: 'Horizontal', vertical: 'Vertikal', angle: 'Winkel', height: 'Höhenkote' };

/** Dimension values are shown in steps of 5 cm. */
export const DIMENSION_STEP = 0.05;

function distanceToSegment(p: Screen, a: Screen, b: Screen): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq < 1e-9 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Number with a German decimal comma. */
export function num(value: number, digits = 2): string {
  const text = value.toFixed(digits);
  return (/^-0[.,]?0*$/.test(text) ? text.slice(1) : text).replace('.', ',');
}

export function formatMetres(value: number): string {
  return `${num(value)} m`;
}

export function formatHeight(value: number): string {
  const rounded = Math.abs(value) < 0.005 ? 0 : value;
  return `${rounded > 0 ? '+' : rounded < 0 ? '−' : '±'}${num(Math.abs(rounded))} m`;
}

/** Angle in degrees with one decimal, e.g. "28,5°". */
export function formatAngle(degrees: number): string {
  return `${num(degrees, 1)}°`;
}

/** Round to the dimension step (5 cm). */
export function roundToStep(value: number, step = DIMENSION_STEP): number {
  return Math.round(value / step) * step;
}

/** Text shown for a dimension, in 5 cm steps (heights relative to the local zero). */
export function dimensionText(dim: Dimension, zero: number): string {
  const value = dimensionGeometry(dim).value;
  if (dim.kind === 'angle') return formatAngle(value);
  return dim.kind === 'height' ? formatHeight(roundToStep(value - zero)) : formatMetres(roundToStep(value));
}

export class ProfileChart {
  private state: ChartState = { samples: [], zero: 0, selected: [], dimensions: [], color: BRAND };
  private view: View | null = null;
  private layout: Layout | null = null;
  private drag: Drag | null = null;
  private pointer: Screen | null = null;
  private shiftKey = false;
  private altKey = false;
  private hoverIndex: number | null = null;
  private creating: { a: ProfilePoint; b?: ProfilePoint } | null = null;
  private selectedId: string | null = null;
  private tool: ChartTool = 'pan';
  private newKind: DimensionKind = 'aligned';
  /** On screen, labels sit in a box on the line; in exports they are plain text above it. */
  private boxedLabels = true;

  onHover: (index: number | null) => void = () => {};
  onSelect: (index: number) => void = () => {};
  /** Called once before a dimension edit so the caller can record undo history. */
  onEditStart: () => void = () => {};
  onDimensionsChange: (dimensions: Dimension[]) => void = () => {};
  onDimensionSelect: (dimension: Dimension | null) => void = () => {};
  /** Right-click on a dimension (client coordinates for a context menu). */
  onContextMenu: (dimension: Dimension, clientX: number, clientY: number) => void = () => {};

  constructor(private canvas: HTMLCanvasElement) {
    const modifiers = (event: KeyboardEvent) => {
      // Keep Alt (free placement) from moving focus to the browser menu while drawing.
      if (event.key === 'Alt' && (this.creating || this.drag)) event.preventDefault();
      if (event.shiftKey === this.shiftKey && event.altKey === this.altKey) return;
      this.shiftKey = event.shiftKey;
      this.altKey = event.altKey;
      if (this.pointer && (this.creating || this.drag)) this.draw();
    };
    window.addEventListener('keydown', modifiers);
    window.addEventListener('keyup', modifiers);
    new ResizeObserver(() => this.draw()).observe(canvas);
    canvas.addEventListener('wheel', (event) => this.wheel(event), { passive: false });
    canvas.addEventListener('contextmenu', (event) => event.preventDefault());
    canvas.addEventListener('pointerdown', (event) => this.pointerDown(event));
    canvas.addEventListener('pointermove', (event) => this.pointerMove(event));
    canvas.addEventListener('pointerup', (event) => this.pointerUp(event));
    canvas.addEventListener('pointercancel', () => { this.drag = null; });
    canvas.addEventListener('pointerleave', () => {
      this.pointer = null;
      this.hoverIndex = null;
      this.onHover(null);
      this.draw();
    });
  }

  // ---------- public API ----------

  setState(state: ChartState): void {
    this.state = state;
    const selected = this.selectedDimension();
    if (this.selectedId && (!selected || !this.isShown(selected))) this.select(null);
    this.draw();
  }

  resetView(): void {
    this.view = null;
    this.draw();
  }

  setTool(tool: ChartTool): void {
    if (this.tool === tool) return;
    this.tool = tool;
    this.creating = null;
    this.updateCursor();
    this.draw();
  }

  get dimensionKind(): DimensionKind {
    return this.selectedDimension()?.kind ?? this.newKind;
  }

  /** Kind for new dimensions; also changes the selected dimension where the conversion makes sense. */
  setDimensionKind(kind: DimensionKind): void {
    const selected = this.selectedDimension();
    if (selected && selected.kind !== kind) {
      if ((selected.kind === 'height') === (kind === 'height')) this.changeKind(selected.id, kind);
      else this.select(null);
    }
    this.newKind = kind;
    this.draw();
  }

  changeKind(id: string, kind: DimensionKind): void {
    const dim = this.state.dimensions.find((d) => d.id === id);
    if (!dim || dim.kind === kind || (dim.kind === 'height') !== (kind === 'height')) return;
    this.onEditStart();
    this.emit(this.state.dimensions.map((d) => d.id === id ? { ...d, kind } : d));
  }

  selectDimension(id: string | null): void {
    this.select(id);
    this.draw();
  }

  selectedDimension(): Dimension | null {
    return this.state.dimensions.find((d) => d.id === this.selectedId) ?? null;
  }

  deleteSelectedDimension(): boolean {
    const selected = this.selectedDimension();
    if (!selected) return false;
    this.onEditStart();
    this.select(null);
    this.emit(this.state.dimensions.filter((d) => d.id !== selected.id));
    return true;
  }

  /** Escape: abort a dimension being drawn, otherwise clear the dimension selection. Returns true if something changed. */
  cancel(): boolean {
    if (this.creating) { this.creating = null; this.draw(); return true; }
    if (this.selectedId) { this.select(null); this.draw(); return true; }
    return false;
  }

  getViewRect(): ViewRect | null {
    const l = this.layout;
    if (!l) return null;
    return { xMin: l.xMin, xMax: l.xMin + l.width / l.scale, yMin: l.yMin, yMax: l.yMin + l.height / l.scale };
  }

  aspect(): number {
    const rect = this.canvas.getBoundingClientRect();
    return rect.width ? rect.height / rect.width : 0.35;
  }

  /**
   * Render a non-interactive copy (for export). `k` scales line widths and margins, `textScale`
   * additionally scales text, arrows and markers.
   */
  renderTo(ctx: CanvasRenderingContext2D, width: number, height: number, k: number, view: 'fit' | ViewRect, textScale = 1): Layout | null {
    return this.render(ctx, width, height, k, textScale, view, false);
  }

  draw(): void {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const ratio = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(rect.width * ratio);
    this.canvas.height = Math.round(rect.height * ratio);
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Unable to render profile canvas.');
    ctx.scale(ratio, ratio);
    this.layout = this.render(ctx, rect.width, rect.height, 1, 1, 'live', true);
  }

  // ---------- coordinate helpers ----------

  private toScreen(p: ProfilePoint, l = this.layout!): Screen {
    return { x: l.left + (p.d - l.xMin) * l.scale, y: l.top + l.height - (p.h - l.yMin) * l.scale };
  }

  private toWorld(s: Screen, l = this.layout!): ProfilePoint {
    return { d: l.xMin + (s.x - l.left) / l.scale, h: l.yMin + (l.top + l.height - s.y) / l.scale };
  }

  private currentView(): View | null {
    const l = this.layout;
    if (!l) return this.view;
    return { cx: l.xMin + l.width / (2 * l.scale), cy: l.yMin + l.height / (2 * l.scale), scale: l.scale };
  }

  private isShown(dimension: Dimension): boolean {
    return !dimension.hidden && (this.state.showDimension?.(dimension) ?? true);
  }

  private visibleDimensions(): Dimension[] {
    return this.state.dimensions.filter((d) => this.isShown(d));
  }

  private indexAt(x: number): number | null {
    const layout = this.layout;
    const samples = this.state.samples;
    if (!layout || !samples.length || x < layout.left || x > layout.left + layout.width) return null;
    const distance = layout.xMin + (x - layout.left) / layout.scale;
    if (distance < 0 || distance > samples[samples.length - 1].distance) return null;
    let low = 0;
    let high = samples.length - 1;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (samples[mid].distance < distance) low = mid + 1;
      else high = mid;
    }
    return low > 0 && distance - samples[low - 1].distance < samples[low].distance - distance ? low - 1 : low;
  }

  /** With Shift held, lock `point` horizontally or vertically to `base`, whichever is closer on screen. */
  private lock(base: ProfilePoint, point: ProfilePoint): ProfilePoint {
    if (!this.shiftKey) return point;
    const l = this.layout!;
    const horizontal = Math.abs(point.d - base.d) * l.scale >= Math.abs(point.h - base.h) * l.scale;
    return horizontal ? { d: point.d, h: base.h } : { d: base.d, h: point.h };
  }

  /** Snap a screen position to dimension end points or the terrain line. Alt disables snapping. */
  private snap(s: Screen, excludeId?: string): { point: ProfilePoint; snapped: boolean } {
    const l = this.layout!;
    const free = { point: this.toWorld(s), snapped: false };
    if (this.altKey) return free;
    let best: ProfilePoint | null = null;
    let bestDistance = SNAP;
    for (const dim of this.visibleDimensions()) {
      if (dim.id === excludeId) continue;
      for (const p of [dim.a, dim.b]) {
        const q = this.toScreen(p);
        const distance = Math.hypot(q.x - s.x, q.y - s.y);
        if (distance < bestDistance) { best = p; bestDistance = distance; }
      }
    }
    if (best) return { point: { ...best }, snapped: true };
    const samples = this.state.samples;
    if (!samples.length) return free;
    const from = l.xMin + (s.x - SNAP - l.left) / l.scale;
    const to = l.xMin + (s.x + SNAP - l.left) / l.scale;
    let low = 0;
    let high = samples.length - 1;
    while (low < high) { const mid = (low + high) >> 1; if (samples[mid].distance < from) low = mid + 1; else high = mid; }
    for (let i = Math.max(1, low); i < samples.length && samples[i - 1].distance <= to; i++) {
      const p = samples[i - 1];
      const q = samples[i];
      if (p.height === null || q.height === null) continue;
      const a = this.toScreen({ d: p.distance, h: p.height });
      const b = this.toScreen({ d: q.distance, h: q.height });
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const lengthSq = dx * dx + dy * dy;
      const t = lengthSq < 1e-9 ? 0 : Math.max(0, Math.min(1, ((s.x - a.x) * dx + (s.y - a.y) * dy) / lengthSq));
      const distance = Math.hypot(s.x - (a.x + t * dx), s.y - (a.y + t * dy));
      if (distance < bestDistance) {
        bestDistance = distance;
        best = { d: p.distance + t * (q.distance - p.distance), h: p.height + t * (q.height - p.height) };
      }
    }
    return best ? { point: best, snapped: true } : free;
  }

  /** Screen positions of a dimension's parts; `label` is where its value is drawn. */
  private dimensionScreen(dim: Dimension): { a: Screen; b: Screen; s: Screen; e: Screen; label: Screen } {
    const g = dimensionGeometry(dim);
    const s = this.toScreen(g.start);
    const e = this.toScreen(g.end);
    return {
      a: this.toScreen(dim.a), b: this.toScreen(dim.b), s, e,
      label: dim.kind === 'height' ? e : dim.kind === 'angle' ? this.toScreen(angleGeometry(dim).label) : { x: (s.x + e.x) / 2, y: (s.y + e.y) / 2 },
    };
  }

  private hitHandle(p: Screen): 'a' | 'b' | 'at' | null {
    const dim = this.selectedDimension();
    if (!dim || !this.layout) return null;
    const g = this.dimensionScreen(dim);
    if (Math.hypot(p.x - g.a.x, p.y - g.a.y) <= HIT + 2) return 'a';
    if (dim.kind !== 'height' && Math.hypot(p.x - g.b.x, p.y - g.b.y) <= HIT + 2) return 'b';
    if (Math.hypot(p.x - g.label.x, p.y - g.label.y) <= HIT + 4) return 'at';
    return null;
  }

  private hitDimension(p: Screen): Dimension | null {
    if (!this.layout) return null;
    let best: Dimension | null = null;
    let bestDistance = HIT;
    for (const dim of this.visibleDimensions()) {
      const g = this.dimensionScreen(dim);
      const distance = dim.kind === 'angle' ? this.angleDistance(p, dim, g) : Math.min(
        distanceToSegment(p, g.s, g.e),
        dim.kind === 'height' ? Infinity : distanceToSegment(p, g.a, g.s),
        dim.kind === 'height' ? Infinity : distanceToSegment(p, g.b, g.e),
        Math.hypot(p.x - g.label.x, p.y - g.label.y) - 22,
      );
      if (distance < bestDistance) { best = dim; bestDistance = distance; }
    }
    return best;
  }

  /** Screen distance to an angle dimension: its measured line, its arc or its label. */
  private angleDistance(p: Screen, dim: Dimension, g: { a: Screen; b: Screen; s: Screen; e: Screen; label: Screen }): number {
    const v = this.toScreen(angleGeometry(dim).vertex);
    const r = Math.hypot(g.s.x - v.x, g.s.y - v.y);
    // The arc counts only between its ends: close to the chord's side of the vertex.
    const nearArc = Math.min(Math.hypot(p.x - g.s.x, p.y - g.s.y), Math.hypot(p.x - g.e.x, p.y - g.e.y), Math.hypot(p.x - g.label.x, p.y - g.label.y)) <= r;
    return Math.min(
      distanceToSegment(p, g.a, g.b),
      nearArc ? Math.abs(Math.hypot(p.x - v.x, p.y - v.y) - r) : Infinity,
      Math.hypot(p.x - g.label.x, p.y - g.label.y) - 22,
    );
  }

  private select(id: string | null): void {
    if (this.selectedId === id) return;
    this.selectedId = id;
    const dim = this.selectedDimension();
    if (dim) this.newKind = dim.kind;
    this.onDimensionSelect(dim);
  }

  private emit(dimensions: Dimension[]): void {
    this.state = { ...this.state, dimensions };
    this.onDimensionsChange(dimensions);
    this.draw();
  }

  private updateCursor(hover: 'handle' | 'dimension' | null = null): void {
    this.canvas.style.cursor = this.drag?.type === 'pan' && this.drag.moved ? 'grabbing'
      : hover ? 'move'
      : this.tool === 'pan' ? 'grab' : 'crosshair';
  }

  // ---------- events ----------

  private wheel(event: WheelEvent): void {
    const l = this.layout;
    if (!l || !this.state.samples.length) return;
    event.preventDefault();
    const anchor = this.toWorld({ x: event.offsetX, y: event.offsetY });
    const scale = Math.max(l.fitScale * 0.5, Math.min(5000, l.scale * Math.exp(-event.deltaY * 0.0015)));
    const xMin = anchor.d - (event.offsetX - l.left) / scale;
    const yMin = anchor.h - (l.top + l.height - event.offsetY) / scale;
    this.view = { cx: xMin + l.width / (2 * scale), cy: yMin + l.height / (2 * scale), scale };
    this.draw();
  }

  private pointerDown(event: PointerEvent): void {
    this.shiftKey = event.shiftKey;
    this.altKey = event.altKey;
    const p = { x: event.offsetX, y: event.offsetY };
    this.canvas.setPointerCapture(event.pointerId);
    if (event.button === 0 && this.layout && this.tool !== 'pick' && !this.creating) {
      const handle = this.hitHandle(p);
      if (handle && this.selectedId) {
        this.drag = { type: 'handle', id: this.selectedId, which: handle, edited: false };
        return;
      }
      const dim = this.tool === 'pan' ? this.hitDimension(p) : null;
      if (dim) {
        this.select(dim.id);
        this.drag = { type: 'move', id: dim.id, start: this.toWorld(p), origin: dim, edited: false };
        this.draw();
        return;
      }
    }
    this.drag = { type: 'pan', startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, moved: false, button: event.button };
  }

  private pointerMove(event: PointerEvent): void {
    this.shiftKey = event.shiftKey;
    this.altKey = event.altKey;
    const p = { x: event.offsetX, y: event.offsetY };
    this.pointer = p;
    const drag = this.drag;
    if (drag?.type === 'pan') {
      if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 3) drag.moved = true;
      if (drag.moved) {
        const view = this.currentView();
        if (view) {
          this.view = { cx: view.cx - (event.clientX - drag.x) / view.scale, cy: view.cy + (event.clientY - drag.y) / view.scale, scale: view.scale };
        }
        drag.x = event.clientX;
        drag.y = event.clientY;
      }
    } else if (drag && this.layout) {
      if (!drag.edited) { this.onEditStart(); drag.edited = true; }
      const world = this.toWorld(p);
      this.emit(this.state.dimensions.map((d) => {
        if (d.id !== drag.id) return d;
        if (drag.type === 'move') {
          return { ...d, at: { d: drag.origin.at.d + world.d - drag.start.d, h: drag.origin.at.h + world.h - drag.start.h } };
        }
        if (drag.which === 'at') return { ...d, at: world };
        const snapped = this.snap(p, d.id).point;
        if (d.kind === 'height') return { ...d, a: snapped, b: snapped };
        return drag.which === 'a' ? { ...d, a: this.lock(d.b, snapped) } : { ...d, b: this.lock(d.a, snapped) };
      }));
    }
    this.hoverIndex = this.indexAt(p.x);
    this.onHover(this.hoverIndex);
    const hover = this.tool === 'pick' || this.creating || drag ? null
      : this.hitHandle(p) ? 'handle' : this.tool === 'pan' && this.hitDimension(p) ? 'dimension' : null;
    this.updateCursor(hover);
    this.draw();
  }

  private pointerUp(event: PointerEvent): void {
    const drag = this.drag;
    this.drag = null;
    this.updateCursor();
    const p = { x: event.offsetX, y: event.offsetY };
    if (drag?.type === 'pan' && !drag.moved && drag.button === 2 && this.layout && !this.creating) {
      const dim = this.hitDimension(p);
      if (dim) {
        this.select(dim.id);
        this.draw();
        this.onContextMenu(dim, event.clientX, event.clientY);
        return;
      }
    }
    if (!drag || drag.type !== 'pan' || drag.moved || drag.button !== 0) { this.draw(); return; }
    if (this.tool === 'pick') {
      const index = this.indexAt(p.x);
      if (index !== null && this.state.samples[index].height !== null) this.onSelect(index);
      return;
    }
    if (this.tool === 'dimension' && this.layout) {
      this.clickDimension(p);
      return;
    }
    this.select(null);
    this.draw();
  }

  private clickDimension(p: Screen): void {
    const finish = (dim: Omit<Dimension, 'id'>) => {
      const created: Dimension = { id: `dim-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`, ...dim };
      this.creating = null;
      this.onEditStart();
      this.emit([...this.state.dimensions, created]);
      this.select(created.id);
    };
    if (!this.creating) {
      this.select(null);
      this.creating = { a: this.snap(p).point };
    } else if (this.newKind === 'height') {
      finish({ kind: 'height', a: this.creating.a, b: this.creating.a, at: this.toWorld(p) });
    } else if (!this.creating.b) {
      const b = this.lock(this.creating.a, this.snap(p).point);
      if (Math.hypot(b.d - this.creating.a.d, b.h - this.creating.a.h) < 1e-6) return;
      this.creating.b = b;
    } else {
      finish({ kind: this.newKind, a: this.creating.a, b: this.creating.b, at: this.toWorld(p) });
    }
    this.draw();
  }

  // ---------- rendering ----------

  private render(ctx: CanvasRenderingContext2D, width: number, height: number, k: number, textScale: number, mode: ViewMode, interactive: boolean): Layout | null {
    ctx.fillStyle = '#f7fafb';
    ctx.fillRect(0, 0, width, height);
    const { samples, zero, selected, color } = this.state;
    let min = Infinity;
    let max = -Infinity;
    for (const sample of samples) {
      if (sample.height === null) continue;
      min = Math.min(min, sample.height);
      max = Math.max(max, sample.height);
    }
    if (!Number.isFinite(min)) return null;
    const f = k * textScale;
    const distance = samples[samples.length - 1].distance;
    const top = 10 * k;
    const plotHeight = Math.max(1, height - top - 42 * f);
    const frame = (left: number) => {
      const plotWidth = Math.max(1, width - left - 12 * k);
      // Fit: use (almost) the full width; leave some air above and below the terrain line.
      const base = fitScale(plotWidth * 0.995, plotHeight * 0.88, distance, min, max);
      let view: View = { cx: distance / 2, cy: (min + max) / 2, scale: base };
      if (mode === 'live' && this.view) view = this.view;
      else if (typeof mode === 'object') {
        const s = Math.min(plotWidth / Math.max(mode.xMax - mode.xMin, 1e-6), plotHeight / Math.max(mode.yMax - mode.yMin, 1e-6));
        view = { cx: (mode.xMin + mode.xMax) / 2, cy: (mode.yMin + mode.yMax) / 2, scale: s };
      }
      const xMin = view.cx - plotWidth / (2 * view.scale);
      const yMin = view.cy - plotHeight / (2 * view.scale);
      return { plotWidth, base, scale: view.scale, xMin, yMin, xMax: xMin + plotWidth / view.scale, yMax: yMin + plotHeight / view.scale };
    };
    // The left margin only needs room for the axis title and the widest height label.
    let left = 52 * f;
    let fr = frame(left);
    {
      const step = gridSteps(fr.scale / f).major;
      const places = Math.max(0, Math.min(3, -Math.floor(Math.log10(step) + 1e-9)));
      ctx.font = `${11 * f}px system-ui, sans-serif`;
      let widest = 0;
      for (let i = Math.ceil((fr.yMin - zero) / step); i * step <= fr.yMax - zero; i++) widest = Math.max(widest, ctx.measureText(num(i * step, places)).width);
      const fitted = 30 * f + widest;
      if (fitted < left) { left = fitted; fr = frame(left); }
    }
    const { plotWidth, base, scale, xMin, yMin, xMax, yMax } = fr;
    const layout: Layout = { left, top, width: plotWidth, height: plotHeight, scale, fitScale: base, xMin, yMin };
    const X = (n: number) => left + (n - xMin) * scale;
    const Y = (n: number) => top + plotHeight - (n - yMin) * scale;

    // Grid: minor lines down to 10 cm, labelled major lines.
    const { major, minor } = gridSteps(scale / f);
    const lines = (step: number, style: string, lineWidth: number) => {
      ctx.strokeStyle = style;
      ctx.lineWidth = lineWidth;
      ctx.beginPath();
      for (let i = Math.ceil(xMin / step); i * step <= xMax; i++) { const x = Math.round(X(i * step)) + 0.5; ctx.moveTo(x, top); ctx.lineTo(x, top + plotHeight); }
      for (let i = Math.ceil((yMin - zero) / step); i * step <= yMax - zero; i++) { const y = Math.round(Y(i * step + zero)) + 0.5; ctx.moveTo(left, y); ctx.lineTo(left + plotWidth, y); }
      ctx.stroke();
    };
    if (minor < major - 1e-9) lines(minor, '#e9f0f2', k);
    lines(major, '#cbdbe1', k);
    if (zero >= yMin && zero <= yMax) {
      ctx.strokeStyle = '#7d9ea9';
      ctx.lineWidth = 1.2 * k;
      ctx.setLineDash([6 * k, 4 * k]);
      ctx.beginPath(); ctx.moveTo(left, Y(zero)); ctx.lineTo(left + plotWidth, Y(zero)); ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.strokeStyle = '#b8cbd2';
    ctx.lineWidth = k;
    ctx.strokeRect(left, top, plotWidth, plotHeight);

    const decimals = Math.max(0, Math.min(3, -Math.floor(Math.log10(major) + 1e-9)));
    const fmt = (n: number) => num(Math.abs(n) < major / 1000 ? 0 : n, decimals);
    ctx.font = `${11 * f}px system-ui, sans-serif`;
    ctx.fillStyle = '#56707a';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    for (let i = Math.ceil(xMin / major); i * major <= xMax; i++) ctx.fillText(fmt(i * major), X(i * major), top + plotHeight + 13 * f);
    ctx.textAlign = 'right';
    for (let i = Math.ceil((yMin - zero) / major); i * major <= yMax - zero; i++) ctx.fillText(fmt(i * major), left - 7 * f, Y(i * major + zero));
    ctx.fillStyle = '#3f5862';
    ctx.textAlign = 'center';
    ctx.fillText(`Horizontale Distanz (m)${minor < major - 1e-9 ? ` · Feinraster ${num(minor, minor >= 1 ? 0 : minor < 0.1 ? 2 : 1)} m` : ''}`, left + plotWidth / 2, height - 10 * f);
    ctx.save(); ctx.translate(10 * f, top + plotHeight / 2); ctx.rotate(-Math.PI / 2); ctx.fillText('Relative Höhe (m)', 0, 0); ctx.restore();

    ctx.save();
    ctx.beginPath(); ctx.rect(left, top, plotWidth, plotHeight); ctx.clip();

    // Terrain: filled area and line, broken at scan gaps.
    const runs: Sample[][] = [];
    let run: Sample[] = [];
    for (const sample of samples) {
      if (sample.height === null) { if (run.length) runs.push(run); run = []; } else run.push(sample);
    }
    if (run.length) runs.push(run);
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.13;
    for (const part of runs) {
      ctx.beginPath();
      ctx.moveTo(X(part[0].distance), top + plotHeight);
      for (const s of part) ctx.lineTo(X(s.distance), Y(s.height!));
      ctx.lineTo(X(part[part.length - 1].distance), top + plotHeight);
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.2 * k;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const part of runs) part.forEach((s, i) => i ? ctx.lineTo(X(s.distance), Y(s.height!)) : ctx.moveTo(X(s.distance), Y(s.height!)));
    ctx.stroke();

    // Scale figure: rider (1.80 m) with an enduro bike facing the end of the profile, standing on the terrain at the start.
    if (this.state.showRider) {
      const origin = samples[0].distance + 0.2 - RIDER_EXTENT.min;
      const ground = locateOnSamples(samples, origin + RIDER_FEET_X).height;
      if (ground !== null) drawRider(ctx, (x, y) => [X(origin + x), Y(ground + y)], scale);
    }

    // A/B measurement points.
    selected.forEach((index, i) => {
      const sample = samples[index];
      if (!sample || sample.height === null) return;
      ctx.fillStyle = '#dc713b';
      ctx.beginPath(); ctx.arc(X(sample.distance), Y(sample.height), 5 * f, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#863c19';
      ctx.font = `bold ${12 * f}px system-ui, sans-serif`;
      ctx.textAlign = 'left';
      ctx.fillText(i === 0 ? 'A' : 'B', X(sample.distance) + 7 * f, Y(sample.height) - 10 * f);
    });

    // Dimensions.
    this.boxedLabels = interactive;
    const toScreen = (p: ProfilePoint): Screen => ({ x: X(p.d), y: Y(p.h) });
    for (const dim of this.visibleDimensions()) {
      const isSelected = interactive && dim.id === this.selectedId;
      this.drawDimension(ctx, dim, toScreen, k, f, isSelected ? BRAND : INK, false);
      if (isSelected) this.drawHandles(ctx, dim, toScreen);
    }

    // Interactive overlays: crosshair with axis read-outs, dimension preview, snap indicator.
    let crosshair: ProfilePoint | null = null;
    if (interactive && this.pointer && !(this.drag?.type === 'pan' && this.drag.moved)) {
      this.layout = layout;
      const inside = this.pointer.x >= left && this.pointer.x <= left + plotWidth && this.pointer.y >= top && this.pointer.y <= top + plotHeight;
      if (this.tool === 'dimension') {
        const freeLabel = this.creating && (this.creating.b || this.newKind === 'height');
        const snapped = freeLabel ? { point: this.toWorld(this.pointer, layout), snapped: false } : this.snap(this.pointer);
        if (this.creating && !this.creating.b && this.newKind !== 'height' && this.shiftKey) {
          // Axis lock: show the guide through the start point.
          snapped.point = this.lock(this.creating.a, snapped.point);
          const a = toScreen(this.creating.a);
          const horizontal = snapped.point.h === this.creating.a.h;
          ctx.strokeStyle = BRAND;
          ctx.lineWidth = 1;
          ctx.setLineDash([2, 4]);
          ctx.beginPath();
          if (horizontal) { ctx.moveTo(left, a.y); ctx.lineTo(left + plotWidth, a.y); } else { ctx.moveTo(a.x, top); ctx.lineTo(a.x, top + plotHeight); }
          ctx.stroke();
          ctx.setLineDash([]);
        }
        if (this.creating) {
          const preview: Dimension = this.newKind === 'height'
            ? { id: 'preview', kind: 'height', a: this.creating.a, b: this.creating.a, at: snapped.point }
            : this.creating.b
              ? { id: 'preview', kind: this.newKind, a: this.creating.a, b: this.creating.b, at: snapped.point }
              : { id: 'preview', kind: 'aligned', a: this.creating.a, b: snapped.point, at: snapped.point };
          this.drawDimension(ctx, preview, toScreen, k, f, BRAND, true);
        }
        if (snapped.snapped) {
          const s = toScreen(snapped.point);
          ctx.strokeStyle = BRAND;
          ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(s.x, s.y, 6, 0, Math.PI * 2); ctx.stroke();
        }
        if (inside) crosshair = snapped.point;
      } else if (this.hoverIndex !== null && !this.drag) {
        const sample = samples[this.hoverIndex];
        if (sample && sample.height !== null) crosshair = { d: sample.distance, h: sample.height };
      }
      if (crosshair) {
        const c = toScreen(crosshair);
        ctx.strokeStyle = '#6f8c96';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(c.x, top); ctx.lineTo(c.x, top + plotHeight);
        ctx.moveTo(left, c.y); ctx.lineTo(left + plotWidth, c.y);
        ctx.stroke();
        ctx.setLineDash([]);
        if (this.tool !== 'dimension') {
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = color;
          ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(c.x, c.y, 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        }
      }
    }
    ctx.restore();

    if (crosshair) {
      const c = { x: X(crosshair.d), y: Y(crosshair.h) };
      const tag = (text: string, x: number, y: number, align: 'center' | 'right') => {
        ctx.font = '600 11px system-ui, sans-serif';
        const w = ctx.measureText(text).width + 10;
        const h = 18;
        const bx = align === 'center' ? x - w / 2 : x - w;
        ctx.fillStyle = BRAND;
        ctx.fillRect(bx, y - h / 2, w, h);
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, bx + w / 2, y + 0.5);
      };
      if (c.x >= left && c.x <= left + plotWidth) tag(num(crosshair.d), c.x, top + plotHeight + 13, 'center');
      if (c.y >= top && c.y <= top + plotHeight) tag(formatHeight(crosshair.h - zero).replace(' m', ''), left - 3, c.y, 'right');
    }
    return layout;
  }

  /** Square handles at the measured points; the label itself is the handle for the dimension line. */
  private drawHandles(ctx: CanvasRenderingContext2D, dim: Dimension, toScreen: (p: ProfilePoint) => Screen): void {
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = BRAND;
    ctx.lineWidth = 2;
    for (const p of dim.kind === 'height' ? [toScreen(dim.a)] : [toScreen(dim.a), toScreen(dim.b)]) {
      ctx.fillRect(p.x - 5, p.y - 5, 10, 10);
      ctx.strokeRect(p.x - 5, p.y - 5, 10, 10);
    }
  }

  private labelFont(f: number): string {
    return `600 ${12 * f}px system-ui, sans-serif`;
  }

  /**
   * Draw a dimension value. `on`: centred on the line, rotated with it (a box on screen, plain text above
   * the line in exports). `left`/`right`: upright text beside the point, for lines too short to hold it.
   */
  private drawLabel(ctx: CanvasRenderingContext2D, text: string, at: Screen, angle: number, f: number, color: string, placement: 'on' | 'left' | 'right' = 'on'): void {
    ctx.save();
    ctx.translate(at.x, at.y);
    ctx.font = this.labelFont(f);
    const textWidth = ctx.measureText(text).width;
    const padX = 4 * f;
    const boxHeight = 16 * f;
    let cx = 0;
    if (placement === 'on') ctx.rotate(angle);
    else cx = (placement === 'right' ? 1 : -1) * (textWidth / 2 + padX + 5 * f);
    if (!this.boxedLabels) {
      // Export: plain text with a thin white halo for legibility.
      ctx.textAlign = 'center';
      ctx.textBaseline = placement === 'on' ? 'bottom' : 'middle';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(255,255,255,0.9)';
      ctx.lineWidth = 3 * f;
      const y = placement === 'on' ? -3 * f : 0.5 * f;
      ctx.strokeText(text, cx, y);
      ctx.fillStyle = color;
      ctx.fillText(text, cx, y);
      ctx.restore();
      return;
    }
    ctx.fillStyle = 'rgba(255,255,255,0.94)';
    ctx.fillRect(cx - textWidth / 2 - padX, -boxHeight / 2, textWidth + padX * 2, boxHeight);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(0.8, 0.8 * f);
    ctx.strokeRect(cx - textWidth / 2 - padX, -boxHeight / 2, textWidth + padX * 2, boxHeight);
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, cx, 0.5 * f);
    ctx.restore();
  }

  private drawDimension(ctx: CanvasRenderingContext2D, dim: Dimension, toScreen: (p: ProfilePoint) => Screen, k: number, f: number, color: string, preview: boolean): void {
    const g = dimensionGeometry(dim);
    const text = dimensionText(dim, this.state.zero);
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1.2 * k;

    if (dim.kind === 'angle') {
      this.drawAngle(ctx, dim, toScreen, k, f, color, text, preview);
      return;
    }

    if (dim.kind === 'height') {
      // Level marker: triangle pointing at the measured point, leader line to the label.
      const a = toScreen(dim.a);
      const l = toScreen(dim.at);
      if (preview) ctx.setLineDash([5 * k, 3 * k]);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(l.x, l.y); ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(a.x - 6 * f, a.y - 10 * f);
      ctx.lineTo(a.x + 6 * f, a.y - 10 * f);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath(); ctx.moveTo(a.x - 9 * f, a.y); ctx.lineTo(a.x + 9 * f, a.y); ctx.stroke();
      this.drawLabel(ctx, text, l, 0, f, color);
      return;
    }

    const a = toScreen(dim.a);
    const b = toScreen(dim.b);
    const s = toScreen(g.start);
    const e = toScreen(g.end);
    if (preview) ctx.setLineDash([5 * k, 3 * k]);

    // Extension lines: small gap at the measured point, ending exactly at the arrow tip.
    const extension = (from: Screen, to: Screen) => {
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const length = Math.hypot(dx, dy);
      if (length < 1e-6) return;
      const ux = dx / length;
      const uy = dy / length;
      const gap = Math.min(3 * k, length);
      ctx.beginPath();
      ctx.moveTo(from.x + ux * gap, from.y + uy * gap);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
    };
    extension(a, s);
    extension(b, e);

    const dx = e.x - s.x;
    const dy = e.y - s.y;
    const length = Math.hypot(dx, dy);
    // Dimension line between the arrow tips: dashed.
    const dash = [6 * f, 4 * f];
    ctx.setLineDash(dash);
    ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(e.x, e.y); ctx.stroke();
    ctx.setLineDash([]);

    const arrowLength = 11 * f;
    const halfWidth = 3.6 * f;
    const arrow = (tip: Screen, ux: number, uy: number) => {
      const bx = tip.x - ux * arrowLength;
      const by = tip.y - uy * arrowLength;
      ctx.beginPath();
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(bx - uy * halfWidth, by + ux * halfWidth);
      ctx.lineTo(bx + uy * halfWidth, by - ux * halfWidth);
      ctx.closePath();
      ctx.fill();
    };
    if (length > 1e-6) {
      const ux = dx / length;
      const uy = dy / length;
      if (length >= arrowLength * 2.4) {
        arrow(s, -ux, -uy);
        arrow(e, ux, uy);
      } else {
        // Too short: arrows outside pointing inwards, SketchUp style.
        arrow(s, ux, uy);
        arrow(e, -ux, -uy);
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(s.x - ux * arrowLength * 1.8, s.y - uy * arrowLength * 1.8);
        ctx.lineTo(e.x + ux * arrowLength * 1.8, e.y + uy * arrowLength * 1.8);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // Label, centred on the dimension line and kept upright. If the line is steep and too short to
    // hold the text between the arrows, the text stays horizontal beside the line instead.
    const mid = { x: (s.x + e.x) / 2, y: (s.y + e.y) / 2 };
    ctx.font = this.labelFont(f);
    const textWidth = ctx.measureText(text).width;
    const fits = length >= textWidth + 2 * arrowLength + 10 * f;
    if (!fits && Math.abs(dy) > Math.abs(dx)) {
      // Put the text on the side away from the measured points.
      const pointsSide = (a.x + b.x) / 2 - mid.x;
      this.drawLabel(ctx, text, mid, 0, f, color, pointsSide > 0 ? 'left' : 'right');
      return;
    }
    let angle = length > 1e-6 ? Math.atan2(dy, dx) : 0;
    if (angle > Math.PI / 2) angle -= Math.PI;
    if (angle <= -Math.PI / 2) angle += Math.PI;
    this.drawLabel(ctx, text, mid, angle, f, color);
  }

  /**
   * Angle dimension: the measured line (extended to the arc if needed), a dashed horizontal reference through
   * the vertex and an arc with arrows between them. The profile is drawn 1:1, so the angle on screen is true.
   */
  private drawAngle(ctx: CanvasRenderingContext2D, dim: Dimension, toScreen: (p: ProfilePoint) => Screen, k: number, f: number, color: string, text: string, preview: boolean): void {
    const g = angleGeometry(dim);
    const v = toScreen(g.vertex);
    const s = toScreen(g.start);
    const e = toScreen(g.end);
    const r = Math.hypot(s.x - v.x, s.y - v.y);
    const a = toScreen(dim.a);
    const b = toScreen(dim.b);
    if (preview) ctx.setLineDash([5 * k, 3 * k]);
    // Measured line, extended past the arc where the arc is larger than the line.
    const lineLength = Math.hypot(b.x - a.x, b.y - a.y);
    const ux = (e.x - v.x) / (r || 1);
    const uy = (e.y - v.y) / (r || 1);
    const over = 8 * f;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    if (r + over > lineLength || Math.hypot(e.x - a.x, e.y - a.y) > lineLength || Math.hypot(e.x - b.x, e.y - b.y) > lineLength) {
      ctx.moveTo(v.x, v.y);
      ctx.lineTo(v.x + ux * (r + over), v.y + uy * (r + over));
    }
    ctx.stroke();
    // Horizontal reference line through the vertex.
    ctx.setLineDash([6 * f, 4 * f]);
    ctx.beginPath();
    ctx.moveTo(v.x, v.y);
    ctx.lineTo(v.x + Math.sign(s.x - v.x || 1) * (r + over), v.y);
    ctx.stroke();
    ctx.setLineDash(preview ? [5 * k, 3 * k] : []);
    // Arc from the horizontal to the measured line, the short way round.
    const a0 = Math.atan2(s.y - v.y, s.x - v.x);
    const a1 = Math.atan2(e.y - v.y, e.x - v.x);
    let sweep = a1 - a0;
    while (sweep > Math.PI) sweep -= 2 * Math.PI;
    while (sweep <= -Math.PI) sweep += 2 * Math.PI;
    ctx.beginPath();
    ctx.arc(v.x, v.y, r, a0, a0 + sweep, sweep < 0);
    ctx.stroke();
    ctx.setLineDash([]);
    // Arrows at both arc ends, pointing along the arc onto the lines.
    const arrowLength = Math.min(9 * f, Math.abs(sweep) * r * 0.4);
    if (arrowLength > 2 * f) {
      const halfWidth = arrowLength * 0.36;
      const dir = Math.sign(sweep) || 1;
      const arrow = (angle: number, towards: number) => {
        const tip = { x: v.x + Math.cos(angle) * r, y: v.y + Math.sin(angle) * r };
        // Tangent pointing in the direction of travel along the arc towards this end.
        const tx = -Math.sin(angle) * towards;
        const ty = Math.cos(angle) * towards;
        const bx = tip.x - tx * arrowLength;
        const by = tip.y - ty * arrowLength;
        ctx.beginPath();
        ctx.moveTo(tip.x, tip.y);
        ctx.lineTo(bx - ty * halfWidth, by + tx * halfWidth);
        ctx.lineTo(bx + ty * halfWidth, by - tx * halfWidth);
        ctx.closePath();
        ctx.fill();
      };
      arrow(a0, -dir);
      arrow(a0 + sweep, dir);
    }
    // Label on the arc's bisector, pushed outward so it does not sit on the arc.
    ctx.font = this.labelFont(f);
    const textWidth = ctx.measureText(text).width;
    const label = toScreen(g.label);
    const lx = (label.x - v.x) / (r || 1);
    const ly = (label.y - v.y) / (r || 1);
    const push = Math.abs(lx) * (textWidth / 2 + 6 * f) + Math.abs(ly) * 11 * f;
    this.drawLabel(ctx, text, { x: label.x + lx * push, y: label.y + ly * push }, 0, f, color);
  }
}
