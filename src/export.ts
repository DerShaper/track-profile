import { MOUSE, type PerspectiveCamera, type Vector3 } from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Layout, ViewRect } from './chart';
import { logoImageElement, WORDMARK_ASPECT } from './logo';

/** Width / height of the top-view overview. */
export const INSET_ASPECTS = { '3:4': 3 / 4, '4:3': 4 / 3, '1:1': 1 } as const;
export type InsetShape = keyof typeof INSET_ASPECTS;

/** Facility name, address and scan date (ISO yyyy-mm-dd) shown under the title. */
export interface SiteInfo { name: string; address: string; scanDate: string; showScanDate?: boolean }

function formatScanDate(iso: string): string {
  const date = new Date(`${iso}T00:00:00`);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString('de-DE');
}

export type CameraChoice = 'current' | 'top';
export type ProfileChoice = 'current' | 'fit';

/** Which routes the export's 3D view shows: the profiled one, or all routes as an overview. */
export type ExportRoutes = 'active' | 'all';

export interface ExportInfo {
  title: string;
  fileName: string;
  lines: string[];
  /** Horizontal length of the profiled route (m), if it has one. */
  length: number | null;
  routes: { name: string; color: string; active: boolean }[];
}

export interface ExportSource {
  /** Aspect (height / width) of the on-screen 3D viewport. */
  viewportAspect(): number;
  /** Aspect (height / width) of the on-screen profile chart. */
  profileAspect(): number;
  /** A fresh camera (and orbit target) for the export, independent of the main viewport. */
  createCamera(choice: CameraChoice): { camera: PerspectiveCamera; target: Vector3 };
  /** `distances`: label start and end of the profiled route with their distance in metres. */
  capture3D(width: number, height: number, camera: PerspectiveCamera, k: number, routes: ExportRoutes, distances: boolean): HTMLCanvasElement;
  /** Camera for the top-view overview, looking straight down at the route and its surroundings. */
  createTopCamera(aspect: number): { camera: PerspectiveCamera; target: Vector3 };
  /** Top-down overview with the routes and start/end dots. */
  captureTop(width: number, height: number, camera: PerspectiveCamera, k: number, routes: ExportRoutes): HTMLCanvasElement;
  profileView(choice: ProfileChoice): ViewRect | 'fit';
  renderProfile(ctx: CanvasRenderingContext2D, width: number, height: number, k: number, view: ViewRect | 'fit', textScale: number): Layout | null;
  info(): ExportInfo;
  /** Route-name label at a point of the last 3D image (overview), with the route point it belongs to. */
  labelHit(x: number, y: number): { routeId: string; ax: number; ay: number } | null;
  /** Move a route-name label along its route, to the point nearest (x, y) of the last 3D image. */
  moveLabel(routeId: string, x: number, y: number): void;
  site(): SiteInfo;
  setSite(site: SiteInfo): void;
  /** Format of the top view set up after loading the scan, if any. */
  defaultInsetShape(): InsetShape | null;
}

interface Options {
  title: string;
  camera: CameraChoice;
  layout: 'stacked' | 'side' | 'profile' | '3d';
  inset: boolean;
  insetSize: number;
  insetShape: InsetShape;
  siteName: string;
  address: string;
  scanDate: string;
  showScanDate: boolean;
  format: keyof typeof FORMATS;
  profile: ProfileChoice;
  width: number;
  textScale: number;
  routes3d: ExportRoutes;
  endDistances: boolean;
  showLength: boolean;
  profileShare: number;
}

/** Image formats as height / width of the whole image (0 = automatic, from the on-screen proportions). */
const FORMATS = { 'auto': 0, 'a4l': 1 / Math.SQRT2, 'a4p': Math.SQRT2, '16:9': 9 / 16, '4:3': 3 / 4, '1:1': 1, '2:1': 0.5, '3:1': 1 / 3 } as const;

interface Rect { x: number; y: number; w: number; h: number }

const PREVIEW_WIDTH = 1600;

/** Rounded rectangle path; `corners` selects which corners are rounded (top, bottom or all). */
function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, corners: 'all' | 'top' | 'bottom' = 'all'): void {
  const top = corners === 'bottom' ? 0 : r;
  const bottom = corners === 'top' ? 0 : r;
  ctx.beginPath();
  ctx.moveTo(x + top, y);
  ctx.arcTo(x + w, y, x + w, y + h, top);
  ctx.arcTo(x + w, y + h, x, y + h, bottom);
  ctx.arcTo(x, y + h, x, y, bottom);
  ctx.arcTo(x, y, x + w, y, top);
  ctx.closePath();
}

export function safeFileName(name: string): string {
  return name.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '') || 'terrain-profile';
}

export class ExportDialog {
  private root: HTMLDivElement;
  private stage: HTMLDivElement;
  private overlay3D: HTMLDivElement;
  private overlayProfile: HTMLDivElement;
  private overlayInset: HTMLDivElement;
  private sizeLabel: HTMLSpanElement;
  private canvas: HTMLCanvasElement | null = null;
  private titleTouched = false;
  private camera: PerspectiveCamera | null = null;
  private orbit: OrbitControls | null = null;
  private insetCamera: PerspectiveCamera | null = null;
  private insetOrbit: OrbitControls | null = null;
  private profileView: ViewRect | 'fit' = 'fit';
  private profileLayout: Layout | null = null;
  private panels: { W: number; p3d: Rect | null; profile: Rect | null; inset: Rect | null } | null = null;
  private frame = 0;
  private profileDrag: { x: number; y: number } | null = null;
  private labelDrag: { routeId: string; dx: number; dy: number } | null = null;

  constructor(private source: ExportSource) {
    this.root = document.createElement('div');
    this.root.className = 'modal-backdrop';
    this.root.hidden = true;
    this.root.innerHTML = `
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="export-heading">
        <div class="modal-head"><h2 id="export-heading">Exportvorschau</h2><button class="icon-button" data-close title="Schließen">✕</button></div>
        <div class="modal-body">
          <div class="preview-wrap">
            <div class="preview"><div class="preview-stage" data-stage>
              <div class="preview-overlay" data-ov3d><span>3D · ziehen dreht · Rechtsklick + ziehen verschiebt · Mausrad zoomt</span></div>
              <div class="preview-overlay" data-ovprofile><span>Profil · Mausrad zoomt · ziehen verschiebt</span></div>
              <div class="preview-overlay inset" data-ovinset><span>Draufsicht · ziehen verschiebt · Mausrad zoomt</span></div>
            </div></div>
            <span class="preview-size" data-size></span>
          </div>
          <form class="export-options" data-form>
            <fieldset>
              <legend>Seite</legend>
              <label class="opt"><span>Aufbau</span><select name="layout"><option value="stacked">3D-Ansicht über dem Höhenprofil</option><option value="side">3D-Ansicht und Höhenprofil nebeneinander</option><option value="3d">Nur 3D-Ansicht</option><option value="profile">Nur Höhenprofil</option></select></label>
              <div class="opt-pair">
                <label class="opt"><span>Bildformat</span><select name="format"><option value="auto">Automatisch</option><option value="a4l">A4 quer</option><option value="a4p">A4 hoch</option><option value="16:9">16:9</option><option value="4:3">4:3</option><option value="1:1">1:1</option><option value="2:1">2:1</option><option value="3:1">3:1</option></select></label>
                <label class="opt"><span>Bildbreite</span><select name="width"><option value="1920">1920 px</option><option value="2560" selected>2560 px</option><option value="3840">3840 px</option></select></label>
              </div>
              <label class="opt" data-forshare><span>Anteil des Höhenprofils <output data-sharevalue>35 %</output></span><input name="profileShare" type="range" min="15" max="70" step="1" value="35"></label>
              <p class="hint" data-forauto>Automatisch: Proportionen wie im Programm. Mit einem festen Format füllt die 3D-Ansicht den verfügbaren Platz.</p>
            </fieldset>
            <fieldset>
              <legend>Beschriftung</legend>
              <label class="opt"><span>Titel</span><input name="title" type="text"></label>
              <div class="opt-pair">
                <label class="opt"><span>Anlage</span><input name="siteName" type="text" placeholder="z. B. Pumptrack Pörnbach"></label>
                <label class="opt"><span>Scan-Datum</span><input name="scanDate" type="date" disabled></label>
              </div>
              <label class="check"><input name="showScanDate" type="checkbox"> Stand des Scans angeben</label>
              <label class="check"><input name="showLength" type="checkbox"> Streckenlänge unter dem Titel</label>
              <label class="opt"><span>Adresse</span><input name="address" type="text" placeholder="z. B. Raiffeisenstraße, 85309 Pörnbach"></label>
            </fieldset>
            <fieldset data-for3d>
              <legend>3D-Ansicht</legend>
              <label class="opt"><span>Kamera</span><span class="opt-row"><select name="camera"><option value="current">Wie im Programm</option><option value="top">Draufsicht auf die Route</option></select><button type="button" data-reset3d title="3D-Ansicht zurücksetzen">Zurücksetzen</button></span></label>
              <label class="opt"><span>Routen</span><select name="routes3d"><option value="active">Nur aktive Route (Start und Ende)</option><option value="all">Alle Routen (Routenübersicht)</option></select></label>
              <label class="check" data-foractive><input name="endDistances" type="checkbox"> Start und Ende beschriften (mit Metern)</label>
              <p class="hint" data-forall>Routennamen in der Vorschau anklicken und entlang der Route ziehen, damit sie sich nicht überdecken.</p>
              <label class="check"><input name="inset" type="checkbox" checked> Draufsicht als Übersicht einblenden</label>
              <div class="opt-pair" data-forinset>
                <label class="opt"><span>Format</span><select name="insetShape"><option value="3:4">3:4 hochkant</option><option value="4:3">4:3 quer</option><option value="1:1">Quadratisch</option></select></label>
                <label class="opt"><span>Größe <output data-insetvalue>14 %</output></span><input name="insetSize" type="range" min="6" max="40" step="1" value="14"></label>
              </div>
              <button type="button" class="link-button" data-forinset data-resetinset>Draufsicht zurücksetzen</button>
            </fieldset>
            <fieldset data-forprofile>
              <legend>Höhenprofil</legend>
              <label class="opt"><span>Ausschnitt</span><span class="opt-row"><select name="profile"><option value="current">Wie im Programm</option><option value="fit">Ganzes Profil</option></select><button type="button" data-resetprofile title="Profilansicht zurücksetzen">Zurücksetzen</button></span></label>
              <label class="opt"><span>Schrift- und Bemaßungsgröße <output data-textvalue>100 %</output></span><input name="textScale" type="range" min="50" max="160" step="5" value="100"></label>
            </fieldset>
            <p class="hint">3D-Ansicht, Draufsicht und Profil lassen sich direkt in der Vorschau verschieben und zoomen. Die Datei heißt wie die Route.</p>
          </form>
        </div>
        <div class="modal-foot"><span class="file-name" data-filename></span><button data-close>Abbrechen</button><button class="primary" data-download>PNG herunterladen</button></div>
      </div>`;
    document.body.append(this.root);
    this.stage = this.root.querySelector('[data-stage]')!;
    this.overlay3D = this.root.querySelector('[data-ov3d]')!;
    this.overlayProfile = this.root.querySelector('[data-ovprofile]')!;
    this.overlayInset = this.root.querySelector('[data-ovinset]')!;
    this.sizeLabel = this.root.querySelector('[data-size]')!;
    const form = this.form();
    form.addEventListener('input', (event) => {
      const name = (event.target as HTMLElement).getAttribute('name');
      if (name === 'title') this.titleTouched = true;
      if (name === 'camera') this.resetCamera();
      if (name === 'insetShape') this.resetInsetCamera();
      if (name === 'siteName' || name === 'address' || name === 'scanDate' || name === 'showScanDate') {
        const o = this.options();
        this.syncScanDate();
        this.source.setSite({ name: o.siteName, address: o.address, scanDate: o.scanDate, showScanDate: o.showScanDate });
      }
      if (name === 'profile') this.profileView = this.source.profileView(this.options().profile);
      this.schedule();
    });
    form.addEventListener('submit', (event) => event.preventDefault());
    this.root.querySelector('[data-reset3d]')!.addEventListener('click', () => { this.resetCamera(); this.schedule(); });
    this.root.querySelector('[data-resetinset]')!.addEventListener('click', () => { this.resetInsetCamera(); this.schedule(); });
    this.root.querySelector('[data-resetprofile]')!.addEventListener('click', () => { this.profileView = this.source.profileView(this.options().profile); this.schedule(); });
    this.root.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', () => this.close()));
    this.root.addEventListener('pointerdown', (event) => { if (event.target === this.root) this.close(); });
    this.root.querySelector('[data-download]')!.addEventListener('click', () => this.download());
    window.addEventListener('keydown', (event) => { if (!this.root.hidden && event.key === 'Escape') this.close(); });
    this.bindProfileOverlay();
    this.bindLabelDrag();
  }

  /** In the route overview, route names can be dragged along their route in the 3D preview. */
  private bindLabelDrag(): void {
    const el = this.overlay3D;
    const toPanel = (event: PointerEvent) => {
      const rect = el.getBoundingClientRect();
      const panel = this.panels?.p3d;
      if (!panel || !rect.width) return null;
      const scale = panel.w / rect.width;
      return { x: (event.clientX - rect.left) * scale, y: (event.clientY - rect.top) * scale };
    };
    const overview = () => this.options().routes3d === 'all' && this.options().layout !== 'profile';
    // Capture phase on the stage runs before the orbit controls on the overlay, so grabbing a name never rotates the view.
    this.stage.addEventListener('pointerdown', (event) => {
      if (event.target !== el || event.button !== 0 || !overview()) return;
      const p = toPanel(event);
      const hit = p && this.source.labelHit(p.x, p.y);
      if (!p || !hit) return;
      event.stopPropagation();
      event.preventDefault();
      this.labelDrag = { routeId: hit.routeId, dx: p.x - hit.ax, dy: p.y - hit.ay };
      el.setPointerCapture(event.pointerId);
      el.style.cursor = 'grabbing';
    }, { capture: true });
    el.addEventListener('pointermove', (event) => {
      const p = toPanel(event);
      if (!p) return;
      if (this.labelDrag) {
        this.source.moveLabel(this.labelDrag.routeId, p.x - this.labelDrag.dx, p.y - this.labelDrag.dy);
        this.schedule();
      } else if (event.buttons === 0) {
        el.style.cursor = overview() && this.source.labelHit(p.x, p.y) ? 'grab' : '';
      }
    });
    const end = () => { if (this.labelDrag) { this.labelDrag = null; el.style.cursor = ''; } };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }

  get isOpen(): boolean { return !this.root.hidden; }

  open(): void {
    const info = this.source.info();
    const title = this.form().elements.namedItem('title') as HTMLInputElement;
    if (!this.titleTouched || !title.value) { title.value = info.title; this.titleTouched = false; }
    const site = this.source.site();
    (this.form().elements.namedItem('siteName') as HTMLInputElement).value = site.name;
    (this.form().elements.namedItem('scanDate') as HTMLInputElement).value = site.scanDate;
    (this.form().elements.namedItem('address') as HTMLInputElement).value = site.address;
    (this.form().elements.namedItem('showScanDate') as HTMLInputElement).checked = !!site.showScanDate;
    this.syncScanDate();
    const shape = this.source.defaultInsetShape();
    if (shape) (this.form().elements.namedItem('insetShape') as HTMLSelectElement).value = shape;
    this.root.hidden = false;
    this.resetCamera();
    this.resetInsetCamera();
    this.profileView = this.source.profileView(this.options().profile);
    const logo = logoImageElement();
    if (!logo.complete) logo.addEventListener('load', () => this.schedule(), { once: true });
    this.refresh();
  }

  close(): void {
    this.root.hidden = true;
    this.canvas?.remove();
    this.canvas = null;
    this.orbit?.dispose();
    this.orbit = null;
    this.insetOrbit?.dispose();
    this.insetOrbit = null;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  /** The date field is only editable when the scan date is to be shown. */
  private syncScanDate(): void {
    const el = this.form().elements;
    (el.namedItem('scanDate') as HTMLInputElement).disabled = !(el.namedItem('showScanDate') as HTMLInputElement).checked;
  }

  private form(): HTMLFormElement {
    return this.root.querySelector('[data-form]') as HTMLFormElement;
  }

  private options(): Options {
    const el = this.form().elements;
    const value = (name: string) => (el.namedItem(name) as HTMLInputElement | HTMLSelectElement).value;
    const checked = (name: string) => (el.namedItem(name) as HTMLInputElement).checked;
    return {
      title: value('title'),
      camera: value('camera') as CameraChoice,
      layout: value('layout') as Options['layout'],
      inset: checked('inset'),
      insetSize: Number(value('insetSize')) / 100,
      insetShape: value('insetShape') as InsetShape,
      siteName: value('siteName').trim(),
      address: value('address').trim(),
      scanDate: value('scanDate'),
      showScanDate: checked('showScanDate'),
      format: value('format') as Options['format'],
      profile: value('profile') as ProfileChoice,
      width: Number(value('width')),
      textScale: Number(value('textScale')) / 100,
      routes3d: value('routes3d') as ExportRoutes,
      endDistances: checked('endDistances'),
      showLength: checked('showLength'),
      profileShare: Number(value('profileShare')) / 100,
    };
  }

  private resetCamera(): void {
    this.orbit?.dispose();
    const { camera, target } = this.source.createCamera(this.options().camera);
    this.camera = camera;
    this.orbit = new OrbitControls(camera, this.overlay3D);
    this.orbit.zoomToCursor = true;
    this.orbit.target.copy(target);
    this.orbit.update();
    this.orbit.addEventListener('change', () => this.schedule());
  }

  /** Top view: straight down, drag pans and scroll zooms (no rotation, so it stays a plan view). */
  private resetInsetCamera(): void {
    this.insetOrbit?.dispose();
    const { camera, target } = this.source.createTopCamera(INSET_ASPECTS[this.options().insetShape]);
    this.insetCamera = camera;
    this.insetOrbit = new OrbitControls(camera, this.overlayInset);
    this.insetOrbit.enableRotate = false;
    this.insetOrbit.zoomToCursor = true;
    this.insetOrbit.mouseButtons = { LEFT: MOUSE.PAN, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.PAN };
    this.insetOrbit.target.copy(target);
    this.insetOrbit.update();
    this.insetOrbit.addEventListener('change', () => this.schedule());
  }

  private bindProfileOverlay(): void {
    const el = this.overlayProfile;
    const factor = () => (this.panels?.profile ? this.panels.profile.w / Math.max(el.clientWidth, 1) : 1);
    el.addEventListener('wheel', (event) => {
      const l = this.profileLayout;
      if (!l) return;
      event.preventDefault();
      const c = factor();
      const px = event.offsetX * c;
      const py = event.offsetY * c;
      const d = l.xMin + (px - l.left) / l.scale;
      const h = l.yMin + (l.top + l.height - py) / l.scale;
      const scale = Math.max(l.fitScale * 0.3, Math.min(l.fitScale * 400, l.scale * Math.exp(-event.deltaY * 0.0015)));
      const xMin = d - (px - l.left) / scale;
      const yMin = h - (l.top + l.height - py) / scale;
      this.profileView = { xMin, xMax: xMin + l.width / scale, yMin, yMax: yMin + l.height / scale };
      this.schedule();
    }, { passive: false });
    el.addEventListener('pointerdown', (event) => {
      this.profileDrag = { x: event.clientX, y: event.clientY };
      el.setPointerCapture(event.pointerId);
    });
    el.addEventListener('pointermove', (event) => {
      const l = this.profileLayout;
      if (!this.profileDrag || !l) return;
      const c = factor();
      const dd = -(event.clientX - this.profileDrag.x) * c / l.scale;
      const dh = (event.clientY - this.profileDrag.y) * c / l.scale;
      this.profileDrag = { x: event.clientX, y: event.clientY };
      const rect = { xMin: l.xMin, xMax: l.xMin + l.width / l.scale, yMin: l.yMin, yMax: l.yMin + l.height / l.scale };
      this.profileView = { xMin: rect.xMin + dd, xMax: rect.xMax + dd, yMin: rect.yMin + dh, yMax: rect.yMax + dh };
      this.schedule();
    });
    const end = () => { this.profileDrag = null; };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }

  private schedule(): void {
    if (this.root.hidden || this.frame) return;
    this.frame = requestAnimationFrame(() => { this.frame = 0; this.refresh(); });
  }

  private refresh(): void {
    const options = this.options();
    const profileOnly = options.layout === 'profile';
    const only3D = options.layout === '3d';
    this.root.querySelectorAll<HTMLElement>('[data-for3d]').forEach((el) => { el.hidden = profileOnly; });
    this.root.querySelectorAll<HTMLElement>('[data-forprofile]').forEach((el) => { el.hidden = only3D; });
    this.root.querySelectorAll<HTMLElement>('[data-forinset]').forEach((el) => { el.hidden = profileOnly || !options.inset; });
    this.root.querySelectorAll<HTMLElement>('[data-forshare]').forEach((el) => { el.hidden = options.layout !== 'stacked' || options.format === 'auto'; });
    this.root.querySelectorAll<HTMLElement>('[data-forauto]').forEach((el) => { el.hidden = options.format !== 'auto'; });
    this.root.querySelectorAll<HTMLElement>('[data-forall]').forEach((el) => { el.hidden = options.routes3d !== 'all'; });
    this.root.querySelectorAll<HTMLElement>('[data-foractive]').forEach((el) => { el.hidden = options.routes3d !== 'active'; });
    this.root.querySelector('[data-sharevalue]')!.textContent = `${Math.round(options.profileShare * 100)} %`;
    this.overlay3D.querySelector('span')!.textContent = options.routes3d === 'all'
      ? '3D · ziehen dreht · Routennamen ziehen verschiebt sie · Mausrad zoomt'
      : '3D · ziehen dreht · Rechtsklick + ziehen verschiebt · Mausrad zoomt';
    this.root.querySelector('[data-textvalue]')!.textContent = `${Math.round(options.textScale * 100)} %`;
    this.root.querySelector('[data-insetvalue]')!.textContent = `${Math.round(options.insetSize * 100)} %`;
    this.root.querySelector('[data-filename]')!.textContent = `${safeFileName(this.source.info().fileName)}.png`;
    try {
      const preview = this.compose({ ...options, width: Math.min(options.width, PREVIEW_WIDTH) });
      const scale = options.width / preview.width;
      this.canvas?.remove();
      this.canvas = preview;
      this.stage.prepend(preview);
      this.sizeLabel.textContent = `${options.width} × ${Math.round(preview.height * scale)} px`;
      this.placeOverlays();
    } catch (error) {
      console.error(error);
      this.sizeLabel.textContent = error instanceof Error ? error.message : String(error);
    }
  }

  private placeOverlays(): void {
    const panels = this.panels;
    if (!panels || !this.canvas) return;
    const H = this.canvas.height;
    const place = (el: HTMLElement, rect: Rect | null) => {
      el.hidden = !rect;
      if (!rect) return;
      el.style.left = `${(rect.x / panels.W) * 100}%`;
      el.style.top = `${(rect.y / H) * 100}%`;
      el.style.width = `${(rect.w / panels.W) * 100}%`;
      el.style.height = `${(rect.h / H) * 100}%`;
    };
    place(this.overlay3D, panels.p3d);
    place(this.overlayProfile, panels.profile);
    place(this.overlayInset, panels.inset);
  }

  private download(): void {
    const options = this.options();
    const canvas = this.compose(options);
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${safeFileName(this.source.info().fileName)}.png`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      this.close();
    }, 'image/png');
  }

  private compose(o: Options): HTMLCanvasElement {
    const info = this.source.info();
    const W = o.width;
    const k = W / 1250;
    const m = Math.round(28 * k);
    const gap = Math.round(18 * k);
    const titleSize = Math.round(30 * k);
    const subtitleSize = Math.round(16 * k);
    const length = o.showLength && info.length !== null ? `Streckenlänge ${info.length.toFixed(2).replace('.', ',')} m` : '';
    const subtitle = [o.siteName, o.address, length, o.showScanDate && o.scanDate ? `Stand des Scans ${formatScanDate(o.scanDate)}` : ''].filter(Boolean).join('  ·  ');
    const titleBlock = titleSize + (subtitle ? Math.round(8 * k) + subtitleSize : 0);
    // The logo spans from the top of the title's capitals to the baseline of the line below it.
    const logoTop = 0.14 * titleSize;
    const logoBottom = subtitle ? titleBlock - 0.15 * subtitleSize : 0.86 * titleSize;
    const logoHeight = Math.max(Math.round(logoBottom - logoTop), Math.round(30 * k));
    const headerHeight = m + titleBlock + gap;
    const footerHeight = Math.round(34 * k);
    const clampAspect = (a: number) => Math.min(0.6, Math.max(0.28, a));

    // With a fixed image format, the panels fill the height left between header and footer.
    const fixed = FORMATS[o.format];
    const available = fixed ? Math.max(Math.round(240 * k), Math.round(W * fixed) - headerHeight - footerHeight - Math.round(m / 2)) : 0;
    let panel3D: Rect | null = null;
    let panelProfile: Rect | null = null;
    if (o.layout === '3d') {
      const w = W - 2 * m;
      panel3D = { x: m, y: headerHeight, w, h: fixed ? available : Math.round(w * this.source.viewportAspect()) };
    } else if (o.layout === 'side') {
      const w = Math.round((W - 2 * m - gap) / 2);
      const h = fixed ? available : Math.round(w * this.source.viewportAspect());
      panel3D = { x: m, y: headerHeight, w, h };
      panelProfile = { x: m + w + gap, y: headerHeight, w, h };
    } else if (o.layout === 'stacked') {
      // The profile joins the 3D view directly, as one panel.
      const w = W - 2 * m;
      const hp = fixed ? Math.round(available * o.profileShare) : Math.round(w * clampAspect(this.source.profileAspect()));
      const h3 = fixed ? available - hp : Math.round(w * this.source.viewportAspect());
      panel3D = { x: m, y: headerHeight, w, h: h3 };
      panelProfile = { x: m, y: headerHeight + h3, w, h: hp };
    } else {
      const w = W - 2 * m;
      panelProfile = { x: m, y: headerHeight, w, h: fixed ? available : Math.round(w * Math.min(0.75, Math.max(0.2, this.source.profileAspect()))) };
    }
    const contentBottom = Math.max(panelProfile ? panelProfile.y + panelProfile.h : 0, panel3D ? panel3D.y + panel3D.h : 0);
    const H = contentBottom + footerHeight + Math.round(m / 2);
    const joined = o.layout === 'stacked';
    let inset: Rect | null = null;
    if (panel3D && o.inset) {
      const pad = Math.round(12 * k);
      const aspect = INSET_ASPECTS[o.insetShape];
      const w = Math.round(Math.min(panel3D.w * o.insetSize, (panel3D.h - 2 * pad) * aspect));
      const h = Math.round(w / aspect);
      inset = { x: panel3D.x + panel3D.w - w - pad, y: panel3D.y + pad, w, h };
    }
    this.panels = { W, p3d: panel3D, profile: panelProfile, inset };

    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Das Exportbild konnte nicht erstellt werden.');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);

    // Header.
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#10242b';
    ctx.font = `700 ${titleSize}px system-ui, sans-serif`;
    const titleTop = m;
    ctx.textBaseline = 'middle';
    ctx.fillText(o.title || info.title, m, titleTop + titleSize / 2);
    if (subtitle) {
      ctx.font = `500 ${subtitleSize}px system-ui, sans-serif`;
      ctx.fillStyle = '#4f6a73';
      ctx.fillText(subtitle, m, titleTop + titleBlock - subtitleSize / 2);
    }
    const logo = logoImageElement();
    if (logo.complete && logo.naturalWidth) {
      const lw = logoHeight * WORDMARK_ASPECT;
      ctx.drawImage(logo, W - m - lw, titleTop + logoTop, lw, logoHeight);
    }

    // 3D view.
    if (panel3D && this.camera) {
      const shot = this.source.capture3D(panel3D.w, panel3D.h, this.camera, k, o.routes3d, o.endDistances);
      ctx.save();
      roundRect(ctx, panel3D.x, panel3D.y, panel3D.w, panel3D.h, 8 * k, joined ? 'top' : 'all');
      ctx.clip();
      ctx.drawImage(shot, panel3D.x, panel3D.y);
      ctx.restore();
      if (inset && this.insetCamera) {
        // Top-view overview in the top-right corner of the 3D view.
        const top = this.source.captureTop(inset.w, inset.h, this.insetCamera, k, o.routes3d);
        const { x, y } = inset;
        ctx.save();
        ctx.shadowColor = 'rgba(0,0,0,0.25)';
        ctx.shadowBlur = 10 * k;
        ctx.fillStyle = '#ffffff';
        roundRect(ctx, x - 3 * k, y - 3 * k, top.width + 6 * k, top.height + 6 * k, 6 * k);
        ctx.fill();
        ctx.restore();
        ctx.drawImage(top, x, y);
        ctx.font = `600 ${Math.round(11 * k)}px system-ui, sans-serif`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillStyle = 'rgba(16,36,43,0.8)';
        const label = 'Draufsicht';
        const lw = ctx.measureText(label).width + 10 * k;
        ctx.fillRect(x, y, lw, 18 * k);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(label, x + 5 * k, y + 3 * k);
      }
    }

    // Profile.
    if (panelProfile) {
      ctx.save();
      ctx.translate(panelProfile.x, panelProfile.y);
      roundRect(ctx, 0, 0, panelProfile.w, panelProfile.h, 8 * k, joined ? 'bottom' : 'all');
      ctx.clip();
      this.profileLayout = this.source.renderProfile(ctx, panelProfile.w, panelProfile.h, Math.max(1, k), this.profileView, o.textScale * 1.25);
      ctx.restore();
    }

    // Frames: one outline around 3D view and profile when they are joined.
    ctx.strokeStyle = '#c5d6dc';
    ctx.lineWidth = Math.max(1, k);
    if (!panelProfile) {
      if (panel3D) { roundRect(ctx, panel3D.x, panel3D.y, panel3D.w, panel3D.h, 8 * k); ctx.stroke(); }
    } else if (joined && panel3D) {
      roundRect(ctx, panel3D.x, panel3D.y, panel3D.w, panel3D.h + panelProfile.h, 8 * k);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(panelProfile.x, panelProfile.y);
      ctx.lineTo(panelProfile.x + panelProfile.w, panelProfile.y);
      ctx.stroke();
    } else {
      if (panel3D) { roundRect(ctx, panel3D.x, panel3D.y, panel3D.w, panel3D.h, 8 * k); ctx.stroke(); }
      roundRect(ctx, panelProfile.x, panelProfile.y, panelProfile.w, panelProfile.h, 8 * k);
      ctx.stroke();
    }

    // Footer.
    ctx.textBaseline = 'middle';
    ctx.font = `${Math.round(12 * k)}px system-ui, sans-serif`;
    ctx.fillStyle = '#7b929a';
    ctx.textAlign = 'left';
    if (panelProfile) ctx.fillText('Höhenprofil im Maßstab 1:1 (gleiche Meter horizontal und vertikal). Höhen relativ zur gewählten lokalen Null.', m, contentBottom + footerHeight / 2);
    ctx.textAlign = 'right';
    ctx.fillText(new Date().toLocaleDateString('de-DE'), W - m, contentBottom + footerHeight / 2);
    return canvas;
  }
}
