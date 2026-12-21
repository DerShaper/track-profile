import { buildBlueprint, FEATURE_KINDS, FEATURE_NAMES, formatNumber, PAPERS, SCALES, toDxf, toSvg, type BlueprintFeature, type BlueprintInput, type BlueprintOptions, type BlueprintRoute, type FeatureKind, type MergedFeature, type Paper, type PlanFeature, type PlanPoint, type RoutePlan, type SvgBackground } from './blueprint';
import { safeFileName, type SiteInfo } from './export';

/** What the track-map dialog needs from the app. Plan coordinates: x = model x, y = -model z. */
/** A route as the app hands it over: geometry, settings and its recognised plus hand-set features. */
export type BlueprintSourceRoute = Omit<BlueprintRoute, 'features'> & { merged: MergedFeature[] };

export interface BlueprintSource {
  /** Routes with recognised and hand-set features (numbered by the dialog) and areas. */
  input(settings: { defaultWidth: number; minHeight: number; allRoutes: boolean; areas: boolean }): { routes: BlueprintSourceRoute[]; areas: BlueprintInput['areas'] };
  /** Changes a route's track-map settings (saved with the project). */
  changePlan(routeId: string, change: (plan: RoutePlan) => RoutePlan): void;
  setClosed(routeId: string, closed: boolean): void;
  /** Finish line in metres along the profile (undefined: default). On a loop the profile then begins there. */
  setFinish(routeId: string, distance: number | undefined): void;
  reverse(routeId: string): void;
  /** Height of the terrain between two stations above the line joining them (for features set by hand). */
  profileHeight(routeId: string, start: number, end: number): number;
  /** Contour lines inside a plan rectangle (before rotation), every `interval` metres from the local zero. */
  contours(bounds: PlanBounds, interval: number): { level: number; index: boolean; points: PlanPoint[] }[];
  /** The scan seen straight from above for a plan rectangle (before rotation), as a light grey image. */
  background(bounds: PlanBounds, color: boolean): SvgBackground | null;
  site(): SiteInfo;
  zero(): number;
  fileName(): string;
}

export interface PlanBounds { minX: number; minY: number; maxX: number; maxY: number }

type Background = 'none' | 'scan' | 'color' | 'contours' | 'both';

interface Settings extends BlueprintOptions {
  defaultWidth: number;
  minHeight: number;
  allRoutes: boolean;
  areas: boolean;
  background: Background;
  interval: number;
  opacity: number;
  zoom: number;
}

interface Row { route: BlueprintSourceRoute; item: MergedFeature; no: number }

const newFeatureId = () => `pf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const kindOptions = (selected: FeatureKind) => FEATURE_KINDS.map((k) => `<option value="${k}"${k === selected ? ' selected' : ''}>${FEATURE_NAMES[k]}</option>`).join('');
const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

/** Export dialog for the track map: options, live preview, feature list and the SVG / PDF / DXF downloads. */
export class BlueprintDialog {
  private root: HTMLDivElement;
  private preview: HTMLDivElement;
  private list: HTMLDivElement;
  private routeTable: HTMLDivElement;
  private info: HTMLSpanElement;
  private routes: BlueprintSourceRoute[] = [];
  /** Edge of a start straight being drawn in the preview. */
  private drawing: { routeId: string; side: 'left' | 'right' } | null = null;
  private lastBp: ReturnType<typeof buildBlueprint> | null = null;
  private frame = 0;
  private titleTouched = false;
  private last: { svg: string; dxf: () => Uint8Array; paper: Paper; landscape: boolean } | null = null;
  private bgCache: { key: string; value: SvgBackground | null } | null = null;
  private contourCache: { key: string; value: ReturnType<BlueprintSource['contours']> } | null = null;

  constructor(private source: BlueprintSource) {
    this.root = document.createElement('div');
    this.root.className = 'modal-backdrop';
    this.root.hidden = true;
    const papers = Object.keys(PAPERS).map((p) => `<option value="${p}"${p === 'A3' ? ' selected' : ''}>${p}</option>`).join('');
    const scales = SCALES.map((s) => `<option value="${s}">1:${s}</option>`).join('');
    this.root.innerHTML = `
      <div class="modal blueprint-modal" role="dialog" aria-modal="true" aria-labelledby="blueprint-heading">
        <div class="modal-head"><h2 id="blueprint-heading">Streckenplan (Draufsicht)</h2><button class="icon-button" data-close title="Schließen">✕</button></div>
        <div class="modal-body">
          <div class="preview-wrap">
            <div class="edge-hint" data-edgehint hidden><span data-edgetext></span><button type="button" data-edgeundo>Letzten Punkt entfernen</button><button type="button" class="primary" data-edgedone>Fertig</button></div>
            <div class="preview blueprint-preview" data-preview></div>
            <span class="preview-size" data-info></span>
            <div class="blueprint-features">
              <h3>Routen</h3>
              <p class="hint">Startgerade: wird mit Startgatter gezeichnet und läuft am Ende in die Strecke. Ziellinie in Metern entlang der Route (leer: Ende der Route, beim Rundkurs der Start) oder im Höhenprofil mit „🏁 Ziel wählen“.</p>
              <div data-routes></div>
              <h3>Features</h3>
              <p class="hint">Automatisch aus dem Höhenprofil erkannt (Bereiche über dem umgebenden Gelände) und Anlieger aus der Querneigung. Typ, Name, Lage und Höhe lassen sich ändern; die Zeichnung folgt dem Typ. Geänderte und eigene Features (✎) werden mit dem Projekt gespeichert.</p>
              <div data-list></div>
              <div class="feature-add"><select data-addroute></select><button type="button" data-add>＋ Feature setzen</button></div>
            </div>
          </div>
          <form class="export-options" data-form>
            <fieldset>
              <legend>Blatt</legend>
              <div class="opt-pair">
                <label class="opt"><span>Papier</span><select name="paper">${papers}</select></label>
                <label class="opt"><span>Ausrichtung</span><select name="orientation"><option value="landscape">Quer</option><option value="portrait">Hoch</option></select></label>
              </div>
              <label class="opt"><span>Maßstab</span><select name="scale"><option value="0">Automatisch (passend)</option>${scales}</select></label>
              <div class="opt-pair">
                <label class="opt"><span>Drehung (°)</span><input name="rotation" type="number" value="0" step="5"></label>
                <label class="opt"><span>Nordrichtung (°)</span><input name="north" type="number" value="0" step="1" title="Richtung Norden, im Uhrzeigersinn von der Oberkante des Scans gemessen"></label>
              </div>
              <p class="hint">Drehung dreht die Zeichnung im Uhrzeigersinn, damit die Strecke das Blatt gut füllt. Nordrichtung: wohin Norden im Scan zeigt (0° = Oberkante der Draufsicht).</p>
            </fieldset>
            <fieldset>
              <legend>Strecke</legend>
              <label class="opt"><span>Trailbreite ohne eigene Breite (m)</span><input name="defaultWidth" type="number" value="2" min="0.3" max="30" step="0.1"></label>
              <label class="opt"><span>Routen</span><select name="allRoutes"><option value="0">Sichtbare Routen</option><option value="1">Alle Routen</option></select></label>
              <label class="check"><input name="centerline" type="checkbox" checked> Mittellinie mit Meterangaben</label>
              <label class="check"><input name="dimensions" type="checkbox" checked> Maßketten (gerade Abschnitte)</label>
              <label class="opt"><span>Strecke innerhalb der Startgerade</span><select name="throughStart"><option value="dashed">Ränder gestrichelt</option><option value="none">Keine Ränder</option></select></label>
              <label class="opt"><span>Stationierung</span><select name="stations"><option value="0">Aus</option><option value="10">alle 10 m</option><option value="25" selected>alle 25 m</option><option value="50">alle 50 m</option><option value="100">alle 100 m</option></select></label>
              <label class="check"><input name="areas" type="checkbox"> Volumenflächen einzeichnen</label>
            </fieldset>
            <fieldset>
              <legend>Features</legend>
              <label class="check"><input name="features" type="checkbox" checked> Sprünge, Tables und Wellen</label>
              <div class="opt-pair">
                <label class="opt"><span>Mindesthöhe (m)</span><input name="minHeight" type="number" value="0.3" min="0.05" max="5" step="0.05"></label>
                <label class="opt"><span>Seitenflanken</span><select name="flank"><option value="0.5">steil 2:1</option><option value="1" selected>1:1</option><option value="1.5">1:1,5</option><option value="2">flach 1:2</option><option value="0">keine</option></select></label>
              </div>
              <label class="check"><input name="featureLabels" type="checkbox" checked> Beschriften</label>
              <label class="check"><input name="featureTable" type="checkbox" checked> Feature-Tabelle</label>
              <label class="check"><input name="berms" type="checkbox" checked> Anlieger (Steilkurven)</label>
            </fieldset>
            <fieldset>
              <legend>Hintergrund</legend>
              <label class="opt"><span>Unter der Strecke</span><select name="background"><option value="none">Nichts (reiner Plan)</option><option value="scan">Scan, hell in Graustufen</option><option value="color">Scan in Farbe (zum Einzeichnen)</option><option value="contours">Höhenlinien</option><option value="both">Scan und Höhenlinien</option></select></label>
              <label class="opt" data-forscan><span>Deckkraft des Scans <output data-opacity>100 %</output></span><input name="opacity" type="range" min="10" max="100" step="5" value="100"></label>
              <label class="opt" data-forcontours><span>Höhenlinien alle</span><select name="interval"><option value="0.25">0,25 m</option><option value="0.5" selected>0,5 m</option><option value="1">1 m</option><option value="2">2 m</option><option value="5">5 m</option></select></label>
            </fieldset>
            <fieldset>
              <legend>Schriftfeld</legend>
              <label class="opt"><span>Titel</span><input name="title" type="text"></label>
              <label class="opt"><span>Anlage</span><input name="siteName" type="text"></label>
              <label class="opt"><span>Adresse</span><input name="address" type="text"></label>
              <label class="opt"><span>Datum</span><input name="date" type="text"></label>
            </fieldset>
            <fieldset>
              <legend>Vorschau</legend>
              <label class="opt"><span>Zoom</span><select name="zoom"><option value="1">Ganzes Blatt</option><option value="2">200 %</option><option value="4">400 %</option></select></label>
            </fieldset>
          </form>
        </div>
        <div class="modal-foot"><span class="file-name" data-filename></span><button data-close>Schließen</button><button data-print title="Druckdialog öffnen; dort „Als PDF speichern“ wählen">Drucken / PDF…</button><button data-svg>SVG speichern</button><button class="primary" data-dxf>DXF (CAD) speichern</button></div>
      </div>`;
    document.body.append(this.root);
    this.preview = this.root.querySelector('[data-preview]')!;
    this.list = this.root.querySelector('[data-list]')!;
    this.routeTable = this.root.querySelector('[data-routes]')!;
    this.root.querySelector('[data-add]')!.addEventListener('click', () => this.addFeature());
    // Lists are not rebuilt while a field in them has the focus; catch up when it leaves.
    for (const el of [this.list, this.routeTable]) {
      el.addEventListener('focusout', () => setTimeout(() => { if (!this.root.hidden && !el.contains(document.activeElement)) this.render(); }, 0));
    }
    this.info = this.root.querySelector('[data-info]')!;
    const form = this.form();
    form.addEventListener('input', (event) => {
      if ((event.target as HTMLElement).getAttribute('name') === 'title') this.titleTouched = true;
      this.schedule();
    });
    form.addEventListener('submit', (event) => event.preventDefault());
    this.root.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => this.close()));
    this.root.addEventListener('pointerdown', (event) => { if (event.target === this.root) this.close(); });
    window.addEventListener('keydown', (event) => {
      if (this.root.hidden) return;
      if (this.drawing && (event.key === 'Escape' || event.key === 'Enter')) { event.preventDefault(); this.stopDrawing(); return; }
      if (this.drawing && event.key === 'Backspace' && !(event.target as HTMLElement).matches('input, select, textarea')) { event.preventDefault(); this.removeLastEdgePoint(); return; }
      if (event.key === 'Escape') this.close();
    });
    this.preview.addEventListener('click', (event) => this.edgeClick(event));
    this.preview.addEventListener('dblclick', () => { if (this.drawing) this.stopDrawing(true); });
    this.root.querySelector('[data-edgedone]')!.addEventListener('click', () => this.stopDrawing());
    this.root.querySelector('[data-edgeundo]')!.addEventListener('click', () => this.removeLastEdgePoint());
    this.root.querySelector('[data-svg]')!.addEventListener('click', () => this.saveSvg());
    this.root.querySelector('[data-dxf]')!.addEventListener('click', () => this.saveDxf());
    this.root.querySelector('[data-print]')!.addEventListener('click', () => this.print());
  }

  get isOpen(): boolean { return !this.root.hidden; }

  open(): void {
    const site = this.source.site();
    const el = this.form().elements;
    const set = (name: string, value: string) => { (el.namedItem(name) as HTMLInputElement).value = value; };
    if (!this.titleTouched) set('title', site.name ? `Streckenplan ${site.name}` : 'Streckenplan');
    set('siteName', site.name);
    set('address', site.address);
    set('date', new Date().toLocaleDateString('de-DE'));
    this.bgCache = null;
    this.contourCache = null;
    this.root.hidden = false;
    this.render();
  }

  close(): void {
    this.drawing = null;
    this.root.hidden = true;
    this.preview.innerHTML = '';
    this.last = null;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  private form(): HTMLFormElement {
    return this.root.querySelector('[data-form]') as HTMLFormElement;
  }

  private settings(): Settings {
    const el = this.form().elements;
    const value = (name: string) => (el.namedItem(name) as HTMLInputElement | HTMLSelectElement).value;
    const checked = (name: string) => (el.namedItem(name) as HTMLInputElement).checked;
    const number = (name: string, fallback: number) => { const v = Number(value(name)); return Number.isFinite(v) ? v : fallback; };
    const site = this.source.site();
    return {
      paper: value('paper') as Paper,
      orientation: value('orientation') as 'landscape' | 'portrait',
      scale: number('scale', 0),
      rotation: number('rotation', 0),
      north: number('north', 0),
      features: checked('features'),
      centerline: checked('centerline'),
      throughStart: value('throughStart') === 'none' ? 'none' : 'dashed',
      featureLabels: checked('featureLabels'),
      featureTable: checked('featureTable'),
      berms: checked('berms'),
      dimensions: checked('dimensions'),
      stations: number('stations', 0),
      flank: number('flank', 1),
      title: value('title').trim(),
      siteName: value('siteName').trim(),
      address: value('address').trim(),
      date: value('date').trim(),
      scanDate: site.scanDate ? new Date(`${site.scanDate}T00:00:00`).toLocaleDateString('de-DE') : '',
      defaultWidth: Math.max(0.3, number('defaultWidth', 2)),
      minHeight: Math.max(0.05, number('minHeight', 0.3)),
      allRoutes: value('allRoutes') === '1',
      areas: checked('areas'),
      background: value('background') as Background,
      interval: number('interval', 0.5),
      opacity: number('opacity', 100) / 100,
      zoom: number('zoom', 1),
    };
  }

  private schedule(): void {
    if (this.root.hidden || this.frame) return;
    this.frame = requestAnimationFrame(() => { this.frame = 0; this.render(); });
  }

  /** Builds the sheet from the current options and shows it. */
  private render(): void {
    const s = this.settings();
    (this.root.querySelector('[data-forcontours]') as HTMLElement).hidden = s.background !== 'contours' && s.background !== 'both';
    (this.root.querySelector('[data-forscan]') as HTMLElement).hidden = s.background !== 'scan' && s.background !== 'color' && s.background !== 'both';
    (this.root.querySelector('[data-opacity]') as HTMLElement).textContent = `${Math.round(s.opacity * 100)} %`;
    const base = this.source.input({ defaultWidth: s.defaultWidth, minHeight: s.minHeight, allRoutes: s.allRoutes, areas: s.areas });
    this.routes = base.routes;
    // Number the shown features (berms get no number) through all routes.
    let no = 0;
    const rows: Row[] = [];
    const routes: BlueprintRoute[] = base.routes.map((route) => {
      const features: BlueprintFeature[] = [];
      for (const item of route.merged) {
        const f = item.feature;
        const number = item.hidden || f.kind === 'berm' ? 0 : ++no;
        rows.push({ route, item, no: number });
        if (!item.hidden) features.push({ ...f, no: number, name: f.name?.trim() || FEATURE_NAMES[f.kind] });
      }
      const { merged: _merged, ...rest } = route;
      return { ...rest, features };
    });
    const zero = this.source.zero();
    const input: BlueprintInput = { routes, areas: base.areas, contours: [], zeroNote: `Höhen relativ zur lokalen Null (${formatNumber(zero, 2)} m Modellhöhe)` };
    let bp = buildBlueprint(input, s);
    // Background for the visible drawing area.
    let background: SvgBackground | null = null;
    if (s.background !== 'none' && routes.length) {
      const corners = [
        { x: bp.area.x, y: bp.area.y }, { x: bp.area.x + bp.area.w, y: bp.area.y },
        { x: bp.area.x, y: bp.area.y + bp.area.h }, { x: bp.area.x + bp.area.w, y: bp.area.y + bp.area.h },
      ].map((p) => bp.unrotate(bp.fromPaper(p)));
      const bounds = {
        minX: Math.min(...corners.map((p) => p.x)), maxX: Math.max(...corners.map((p) => p.x)),
        minY: Math.min(...corners.map((p) => p.y)), maxY: Math.max(...corners.map((p) => p.y)),
      };
      const key = [bounds.minX, bounds.minY, bounds.maxX, bounds.maxY].map((v) => v.toFixed(1)).join(',');
      if (s.background === 'scan' || s.background === 'color' || s.background === 'both') {
        const color = s.background === 'color';
        const bkey = `${key}|${color}`;
        if (this.bgCache?.key !== bkey) this.bgCache = { key: bkey, value: this.source.background(bounds, color) };
        background = this.bgCache.value ? { ...this.bgCache.value, opacity: s.opacity } : null;
      }
      if (s.background === 'contours' || s.background === 'both') {
        const ckey = `${key}|${s.interval}`;
        if (this.contourCache?.key !== ckey) this.contourCache = { key: ckey, value: this.source.contours(bounds, s.interval) };
        input.contours = this.contourCache.value;
        bp = buildBlueprint(input, s);
      }
    }
    const svg = toSvg(bp, background);
    this.lastBp = bp;
    const title = s.title;
    this.last = { svg, dxf: () => toDxf(bp, title), paper: s.paper, landscape: s.orientation === 'landscape' };
    this.preview.innerHTML = svg.replace(/^<\?xml[^>]*>\s*/, '');
    const shown = this.preview.querySelector('svg');
    if (shown) {
      // Whole sheet: fit into the preview; zoomed: wider than the preview, scroll to look around.
      if (s.zoom > 1) { shown.style.width = `${s.zoom * 100}%`; shown.style.height = 'auto'; shown.style.maxWidth = 'none'; }
      else { shown.style.width = 'auto'; shown.style.height = 'calc(62vh - 24px)'; shown.style.maxWidth = '100%'; }
    }
    this.showEdgePoints();
    this.info.textContent = routes.length
      ? `${s.paper} ${s.orientation === 'landscape' ? 'quer' : 'hoch'} · Maßstab 1:${bp.scale} · ${routes.length} ${routes.length === 1 ? 'Route' : 'Routen'} · ${no} Features`
      : 'Keine Route mit mindestens zwei Punkten.';
    (this.root.querySelector('[data-filename]') as HTMLElement).textContent = `${this.baseName()}.svg / .dxf`;
    this.renderRoutes();
    this.renderList(rows);
  }

  /** Route settings: track or start straight, loop, finish line, direction. */
  private renderRoutes(): void {
    if (this.routeTable.contains(document.activeElement)) return;
    const add = this.root.querySelector<HTMLSelectElement>('[data-addroute]')!;
    const keep = add.value;
    add.innerHTML = this.routes.map((r) => `<option value="${r.id}">${esc(r.name)}</option>`).join('');
    if (this.routes.some((r) => r.id === keep)) add.value = keep;
    if (!this.routes.length) { this.routeTable.innerHTML = ''; return; }
    this.routeTable.innerHTML = `<table class="feature-table"><thead><tr><th>Route</th><th>Art</th><th>Rundkurs</th><th>Ziellinie (m)</th><th>Länge</th><th></th></tr></thead><tbody>${this.routes.map((r) => `
      <tr data-route="${r.id}">
        <td>${esc(r.name)}</td>
        <td><select data-role><option value="track"${r.role === 'track' ? ' selected' : ''}>Strecke</option><option value="start"${r.role === 'start' ? ' selected' : ''}>Startgerade</option></select></td>
        <td><input type="checkbox" data-closed ${r.closed ? 'checked' : ''} ${r.role === 'start' ? 'disabled' : ''} title="Vom letzten Punkt zurück zum ersten"></td>
        <td><input type="number" data-finish min="0" step="0.5" value="${r.finishAt !== undefined && !r.closed ? r.finishAt.toFixed(1) : ''}" placeholder="${r.closed ? '0 = Profilstart' : 'Ende'}" title="${r.closed ? 'Beim Rundkurs beginnt das Profil an der Ziellinie. Eine Zahl verschiebt die Ziellinie um so viele Meter nach vorn.' : 'Meter entlang der Route'}" ${r.role === 'start' ? 'disabled' : ''}></td>
        <td>${formatNumber(r.points[r.points.length - 1]?.distance ?? 0, 1)} m</td>
        <td><button type="button" class="mini" data-reverse title="Fahrtrichtung umkehren">⇄ Richtung</button>${r.role === 'start' ? `
          <button type="button" class="mini${this.drawing?.routeId === r.id && this.drawing.side === 'left' ? ' active' : ''}" data-edge="left" title="Linken Rand (in Fahrtrichtung) in der Vorschau einzeichnen">✎ Linker Rand</button>
          <button type="button" class="mini${this.drawing?.routeId === r.id && this.drawing.side === 'right' ? ' active' : ''}" data-edge="right" title="Rechten Rand (in Fahrtrichtung) in der Vorschau einzeichnen">✎ Rechter Rand</button>
          ${r.edges?.left || r.edges?.right ? '<button type="button" class="mini" data-edgeclear title="Eigene Ränder löschen, wieder die Breite verwenden">Ränder ✕</button>' : ''}` : ''}</td>
      </tr>`).join('')}</tbody></table>`;
    this.routeTable.querySelectorAll<HTMLTableRowElement>('tr[data-route]').forEach((row) => {
      const id = row.dataset.route!;
      row.querySelector<HTMLSelectElement>('[data-role]')!.addEventListener('change', (event) => {
        const role = (event.target as HTMLSelectElement).value as 'track' | 'start';
        this.source.changePlan(id, (plan) => ({ ...plan, role: role === 'start' ? 'start' : undefined }));
        if (role === 'start') this.source.setClosed(id, false);
        this.render();
      });
      row.querySelector<HTMLInputElement>('[data-closed]')!.addEventListener('change', (event) => {
        this.source.setClosed(id, (event.target as HTMLInputElement).checked);
        this.render();
      });
      row.querySelector<HTMLInputElement>('[data-finish]')!.addEventListener('change', (event) => {
        const text = (event.target as HTMLInputElement).value.trim().replace(',', '.');
        const value = Number(text);
        this.source.setFinish(id, text === '' || !Number.isFinite(value) ? undefined : Math.max(0, value));
        (event.target as HTMLInputElement).blur();
        this.render();
      });
      row.querySelector<HTMLButtonElement>('[data-reverse]')!.addEventListener('click', () => { this.source.reverse(id); this.render(); });
      row.querySelectorAll<HTMLButtonElement>('[data-edge]').forEach((button) => button.addEventListener('click', () => this.startDrawing(id, button.dataset.edge as 'left' | 'right')));
      row.querySelector<HTMLButtonElement>('[data-edgeclear]')?.addEventListener('click', () => {
        this.drawing = null;
        this.source.changePlan(id, (plan) => ({ ...plan, edges: undefined }));
        this.render();
      });
    });
  }

  /** Starts drawing an edge of a start straight in the preview; the scan is shown underneath for it. */
  private startDrawing(routeId: string, side: 'left' | 'right'): void {
    this.drawing = { routeId, side };
    this.source.changePlan(routeId, (plan) => ({ ...plan, edges: { ...plan.edges, [side]: [] } }));
    const bg = this.form().elements.namedItem('background') as HTMLSelectElement;
    if (bg.value === 'none' || bg.value === 'contours') bg.value = 'color';
    const route = this.routes.find((r) => r.id === routeId);
    this.root.querySelector<HTMLElement>('[data-edgetext]')!.textContent =
      `${side === 'left' ? 'Linken' : 'Rechten'} Rand von „${route?.name ?? ''}“ zeichnen (links/rechts in Fahrtrichtung): in die Vorschau klicken setzt Punkte, vom Startgatter zum Ende. Zoom unter „Vorschau“ hilft beim genauen Setzen. Doppelklick, Enter oder „Fertig“ beendet.`;
    this.root.querySelector<HTMLElement>('[data-edgehint]')!.hidden = false;
    this.preview.classList.add('drawing');
    this.render();
  }

  private stopDrawing(dropDuplicate = false): void {
    const drawing = this.drawing;
    this.drawing = null;
    this.root.querySelector<HTMLElement>('[data-edgehint]')!.hidden = true;
    this.preview.classList.remove('drawing');
    if (drawing) {
      this.source.changePlan(drawing.routeId, (plan) => {
        let pts = [...(plan.edges?.[drawing.side] ?? [])];
        // A double click adds the same point twice.
        if (dropDuplicate && pts.length > 1) {
          const a = pts[pts.length - 1];
          const b = pts[pts.length - 2];
          if (Math.hypot(a.x - b.x, a.z - b.z) < 0.05) pts = pts.slice(0, -1);
        }
        return { ...plan, edges: { ...plan.edges, [drawing.side]: pts.length > 1 ? pts : undefined } };
      });
    }
    this.render();
  }

  private removeLastEdgePoint(): void {
    const drawing = this.drawing;
    if (!drawing) return;
    this.source.changePlan(drawing.routeId, (plan) => ({ ...plan, edges: { ...plan.edges, [drawing.side]: (plan.edges?.[drawing.side] ?? []).slice(0, -1) } }));
    this.render();
  }

  /** Paper millimetres of a mouse position over the preview's sheet. */
  private paperPoint(event: MouseEvent): PlanPoint | null {
    const svg = this.preview.querySelector('svg');
    const matrix = svg?.getScreenCTM();
    if (!svg || !matrix) return null;
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    return { x: p.x, y: p.y };
  }

  private edgeClick(event: MouseEvent): void {
    const drawing = this.drawing;
    const bp = this.lastBp;
    if (!drawing || !bp) return;
    const paper = this.paperPoint(event);
    if (!paper) return;
    const plan = bp.unrotate(bp.fromPaper(paper));
    this.source.changePlan(drawing.routeId, (p) => ({ ...p, edges: { ...p.edges, [drawing.side]: [...(p.edges?.[drawing.side] ?? []), { x: plan.x, z: -plan.y }] } }));
    this.render();
  }

  /** While drawing, marks the points of the edge being drawn on the sheet. */
  private showEdgePoints(): void {
    const drawing = this.drawing;
    const bp = this.lastBp;
    const svg = this.preview.querySelector('svg');
    if (!drawing || !bp || !svg) return;
    const route = this.routes.find((r) => r.id === drawing.routeId);
    const pts = (route?.edges?.[drawing.side] ?? []).map((p) => bp.toPaper(bp.rotate(p)));
    const ns = 'http://www.w3.org/2000/svg';
    const g = document.createElementNS(ns, 'g');
    if (pts.length > 1) {
      const line = document.createElementNS(ns, 'polyline');
      line.setAttribute('points', pts.map((p) => `${p.x},${p.y}`).join(' '));
      line.setAttribute('style', 'fill:none;stroke:#e63e6d;stroke-width:0.5');
      g.append(line);
    }
    pts.forEach((p, i) => {
      const c = document.createElementNS(ns, 'circle');
      c.setAttribute('cx', String(p.x));
      c.setAttribute('cy', String(p.y));
      c.setAttribute('r', i === pts.length - 1 ? '1.1' : '0.8');
      c.setAttribute('style', 'fill:#e63e6d;stroke:#fff;stroke-width:0.25');
      g.append(c);
    });
    svg.append(g);
  }

  /** Changes a feature: a hand-set one in place; a recognised one becomes hand-set with the change. */
  private changeFeature(route: BlueprintSourceRoute, item: MergedFeature, change: Partial<PlanFeature>): void {
    this.source.changePlan(route.id, (plan) => {
      const features = [...(plan.features ?? [])];
      const index = item.edit ? features.findIndex((f) => f.id === item.edit!.id) : -1;
      const f = item.feature;
      const current: PlanFeature = index >= 0 ? features[index]
        : { id: newFeatureId(), kind: f.kind, start: f.start, end: f.end, height: f.height, count: f.count || undefined, from: f.kind };
      const next = { ...current, ...change };
      if (index >= 0) features[index] = next; else features.push(next);
      return { ...plan, features };
    });
  }

  private removeEdit(route: BlueprintSourceRoute, item: MergedFeature): void {
    if (!item.edit) return;
    this.source.changePlan(route.id, (plan) => ({ ...plan, features: (plan.features ?? []).filter((f) => f.id !== item.edit!.id) }));
  }

  /** Adds a hand-set feature in the middle of the chosen route; its place is then set in the list. */
  private addFeature(): void {
    const id = this.root.querySelector<HTMLSelectElement>('[data-addroute]')!.value;
    const route = this.routes.find((r) => r.id === id);
    if (!route) return;
    const length = route.points[route.points.length - 1]?.distance ?? 0;
    const start = Math.max(0, length / 2 - 4);
    const end = Math.min(length, start + 8);
    const height = Math.max(0.5, Math.round(this.source.profileHeight(id, start, end) * 10) / 10);
    this.source.changePlan(id, (plan) => ({ ...plan, features: [...(plan.features ?? []), { id: newFeatureId(), kind: 'table', start, end, height }] }));
    this.render();
  }

  private renderList(rows: Row[]): void {
    if (this.list.contains(document.activeElement)) return; // do not rebuild while editing
    if (!rows.length) { this.list.innerHTML = '<p class="hint">Keine Features erkannt. Mindesthöhe verringern oder mit „＋ Feature setzen“ selbst eintragen.</p>'; return; }
    const num = (v: number, d = 1) => v.toFixed(d);
    this.list.innerHTML = `<table class="feature-table"><thead><tr><th></th><th>Nr</th><th>Typ</th><th>Name</th><th>Route</th><th>Von (m)</th><th>Bis (m)</th><th>Höhe (m)</th><th></th></tr></thead><tbody>${rows.map(({ route, item, no }, index) => {
      const f = item.feature;
      return `
      <tr data-row="${index}"${item.hidden ? ' class="off"' : ''}>
        <td><input type="checkbox" data-show ${item.hidden ? '' : 'checked'} title="Im Plan zeigen"></td>
        <td>${no || '–'}</td>
        <td><select data-kind>${kindOptions(f.kind)}</select></td>
        <td><input type="text" data-name value="${esc(f.name ?? '')}" placeholder="${FEATURE_NAMES[f.kind]}"></td>
        <td>${esc(route.name)}</td>
        <td><input type="number" data-start step="0.5" min="0" value="${num(f.start)}"></td>
        <td><input type="number" data-end step="0.5" min="0" value="${num(f.end)}"></td>
        <td><input type="number" data-height step="0.1" min="0" value="${num(f.height, 2)}"></td>
        <td>${item.edit ? `<button type="button" class="mini" data-remove title="Eigenes Feature löschen bzw. Änderung verwerfen">✎ ✕</button>` : '<span class="auto" title="Automatisch erkannt">auto</span>'}</td>
      </tr>`;
    }).join('')}</tbody></table>`;
    this.list.querySelectorAll<HTMLTableRowElement>('tr[data-row]').forEach((tr) => {
      const { route, item } = rows[Number(tr.dataset.row)];
      const input = (sel: string) => tr.querySelector<HTMLInputElement>(sel)!;
      const commit = (change: Partial<PlanFeature>) => { this.changeFeature(route, item, change); input('[data-name]').blur(); this.render(); };
      input('[data-show]').addEventListener('change', (e) => commit({ hidden: !(e.target as HTMLInputElement).checked || undefined }));
      tr.querySelector<HTMLSelectElement>('[data-kind]')!.addEventListener('change', (e) => { const kind = (e.target as HTMLSelectElement).value as FeatureKind; (e.target as HTMLElement).blur(); commit({ kind, count: kind === item.feature.kind ? item.feature.count || undefined : undefined }); });
      const numberField = (sel: string, key: 'start' | 'end' | 'height') => input(sel).addEventListener('change', (e) => {
        const value = Number((e.target as HTMLInputElement).value.replace(',', '.'));
        (e.target as HTMLElement).blur();
        if (Number.isFinite(value) && value >= 0) commit({ [key]: value });
      });
      numberField('[data-start]', 'start');
      numberField('[data-end]', 'end');
      numberField('[data-height]', 'height');
      const name = input('[data-name]');
      name.addEventListener('change', () => commit({ name: name.value.trim() || undefined }));
      name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); });
      tr.querySelector('[data-remove]')?.addEventListener('click', () => { this.removeEdit(route, item); this.render(); });
    });
  }

  private baseName(): string {
    const s = this.settings();
    return safeFileName(s.title || this.source.fileName());
  }

  private download(blob: Blob, name: string): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  private saveSvg(): void {
    if (!this.last) return;
    this.download(new Blob([this.last.svg], { type: 'image/svg+xml' }), `${this.baseName()}.svg`);
  }

  private saveDxf(): void {
    if (!this.last) return;
    const bytes = this.last.dxf();
    this.download(new Blob([bytes.buffer as ArrayBuffer], { type: 'application/dxf' }), `${this.baseName()}.dxf`);
  }

  /** Prints the sheet at its paper size; the browser's print dialog can save it as a PDF. */
  private print(): void {
    if (!this.last) return;
    const { svg, paper, landscape } = this.last;
    const frame = document.createElement('iframe');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    document.body.append(frame);
    const doc = frame.contentDocument!;
    doc.open();
    doc.write(`<!DOCTYPE html><html><head><title>${this.baseName()}</title><style>@page{size:${paper} ${landscape ? 'landscape' : 'portrait'};margin:0}html,body{margin:0;padding:0}svg{display:block}</style></head><body>${svg.replace(/^<\?xml[^>]*>\s*/, '')}</body></html>`);
    doc.close();
    const go = () => {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
      setTimeout(() => frame.remove(), 60000);
    };
    if (doc.readyState === 'complete') setTimeout(go, 100); else frame.addEventListener('load', go, { once: true });
  }
}
