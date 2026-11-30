import { MOUSE, type PerspectiveCamera, type Vector3 } from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { INSET_ASPECTS, type InsetShape } from './export';

/** The export's top-view overview: centre on the ground, camera height above it, and format. */
export interface TopViewSetting { x: number; z: number; height: number; shape: InsetShape }

export interface TopViewSource {
  /** Camera looking straight down for a setting (or a sensible default when null). */
  cameraFor(setting: TopViewSetting | null, aspect: number): { camera: PerspectiveCamera; target: Vector3 };
  capture(width: number, height: number, camera: PerspectiveCamera): HTMLCanvasElement;
  current(): TopViewSetting | null;
  save(setting: TopViewSetting): void;
}

/** Small dialog to frame the top-view overview once, right after loading a scan. */
export class TopViewDialog {
  private root: HTMLDivElement;
  private display: HTMLCanvasElement;
  private camera: PerspectiveCamera | null = null;
  private orbit: OrbitControls | null = null;
  private frame = 0;

  constructor(private source: TopViewSource) {
    this.root = document.createElement('div');
    this.root.className = 'modal-backdrop';
    this.root.hidden = true;
    this.root.innerHTML = `
      <div class="modal topview-modal" role="dialog" aria-modal="true" aria-labelledby="topview-heading">
        <div class="modal-head"><h2 id="topview-heading">Draufsicht für den Export</h2><button class="icon-button" data-close title="Schließen">✕</button></div>
        <div class="topview-body">
          <div class="topview-stage"><canvas data-canvas></canvas></div>
          <div class="export-options">
            <label class="opt"><span>Format</span><select name="shape"><option value="3:4">3:4 hochkant</option><option value="4:3">4:3 quer</option><option value="1:1">Quadratisch</option></select></label>
            <p class="hint">Ziehen verschiebt, das Mausrad zoomt, bis die Übersicht den gewünschten Bereich zeigt. Exporte verwenden diese Ansicht als Standard. In der Exportvorschau kannst du sie weiterhin anpassen.</p>
            <button type="button" data-reset>Ganzer Scan</button>
          </div>
        </div>
        <div class="modal-foot"><button data-close>Überspringen</button><button class="primary" data-save>Diese Ansicht verwenden</button></div>
      </div>`;
    document.body.append(this.root);
    this.display = this.root.querySelector('[data-canvas]')!;
    this.root.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => this.close()));
    this.root.querySelector('[data-save]')!.addEventListener('click', () => { const s = this.setting(); if (s) this.source.save(s); this.close(); });
    this.root.querySelector('[data-reset]')!.addEventListener('click', () => { this.setup(null); this.schedule(); });
    this.shapeSelect().addEventListener('change', () => { this.setup(this.setting()); this.schedule(); });
    window.addEventListener('keydown', (event) => { if (!this.root.hidden && event.key === 'Escape') this.close(); });
  }

  get isOpen(): boolean { return !this.root.hidden; }

  open(): void {
    const current = this.source.current();
    this.shapeSelect().value = current?.shape ?? '3:4';
    this.root.hidden = false;
    this.setup(current);
    this.schedule();
  }

  close(): void {
    this.root.hidden = true;
    this.orbit?.dispose();
    this.orbit = null;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  private shapeSelect(): HTMLSelectElement {
    return this.root.querySelector('select[name="shape"]') as HTMLSelectElement;
  }

  private shape(): InsetShape {
    return this.shapeSelect().value as InsetShape;
  }

  private setting(): TopViewSetting | null {
    if (!this.camera || !this.orbit) return null;
    const target = this.orbit.target;
    return { x: target.x, z: target.z, height: Math.max(this.camera.position.y - target.y, 0.1), shape: this.shape() };
  }

  private setup(setting: TopViewSetting | null): void {
    this.orbit?.dispose();
    const aspect = INSET_ASPECTS[this.shape()];
    const { camera, target } = this.source.cameraFor(setting ? { ...setting, shape: this.shape() } : null, aspect);
    this.camera = camera;
    // Size the canvas to the format: about 420 px on the long side.
    const long = 420;
    const w = aspect >= 1 ? long : Math.round(long * aspect);
    const h = aspect >= 1 ? Math.round(long / aspect) : long;
    this.display.style.width = `${w}px`;
    this.display.style.height = `${h}px`;
    this.orbit = new OrbitControls(camera, this.display);
    this.orbit.enableRotate = false;
    this.orbit.zoomToCursor = true;
    this.orbit.mouseButtons = { LEFT: MOUSE.PAN, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.PAN };
    this.orbit.target.copy(target);
    this.orbit.update();
    this.orbit.addEventListener('change', () => this.schedule());
  }

  private schedule(): void {
    if (this.root.hidden || this.frame) return;
    this.frame = requestAnimationFrame(() => { this.frame = 0; this.render(); });
  }

  private render(): void {
    if (!this.camera) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(parseFloat(this.display.style.width) * ratio);
    const h = Math.round(parseFloat(this.display.style.height) * ratio);
    const shot = this.source.capture(w, h, this.camera);
    this.display.width = w;
    this.display.height = h;
    this.display.getContext('2d')!.drawImage(shot, 0, 0);
  }
}
