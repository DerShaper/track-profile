import { buildBlueprint, FEATURE_NAMES, formatNumber, PAPERS, SCALES, toDxf, toSvg, type BlueprintInput, type BlueprintOptions, type BlueprintRoute, type Paper, type PlanPoint, type SvgBackground } from './blueprint';
import { safeFileName, type SiteInfo } from './export';

/** What the track-map dialog needs from the app. Plan coordinates: x = model x, y = -model z. */
export interface BlueprintSource {
  /** Routes with recognised features (numbered later by the dialog), berms and areas. */
  input(settings: { defaultWidth: number; minHeight: number; allRoutes: boolean; areas: boolean }): Omit<BlueprintInput, 'contours' | 'zeroNote'>;
  /** Contour lines inside a plan rectangle (before rotation), every `interval` metres from the local zero. */
  contours(bounds: PlanBounds, interval: number): { level: number; index: boolean; points: PlanPoint[] }[];
  /** The scan seen straight from above for a plan rectangle (before rotation), as a light grey image. */
  background(bounds: PlanBounds): SvgBackground | null;
  site(): SiteInfo;
  zero(): number;
  fileName(): string;
}

export interface PlanBounds { minX: number; minY: number; maxX: number; maxY: number }

type Background = 'none' | 'scan' | 'contours' | 'both';

interface Settings extends BlueprintOptions {
  defaultWidth: number;
  minHeight: number;
  allRoutes: boolean;
  areas: boolean;
  background: Background;
  interval: number;
  zoom: number;
}

/** Name or hidden state of a recognised feature, chosen in the dialog. */
interface FeatureEdit { name?: string; hidden?: boolean }

const featureKey = (routeId: string, start: number) => `${routeId}:${Math.round(start)}`;

/** Export dialog for the track map: options, live preview, feature list and the SVG / PDF / DXF downloads. */
export class BlueprintDialog {
  private root: HTMLDivElement;
  private preview: HTMLDivElement;
  private list: HTMLDivElement;
  private info: HTMLSpanElement;
  private edits = new Map<string, FeatureEdit>();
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
            <div class="preview blueprint-preview" data-preview></div>
            <span class="preview-size" data-info></span>
            <div class="blueprint-features">
              <h3>Erkannte Features</h3>
              <p class="hint">Aus dem Höhenprofil jeder Route erkannt: Bereiche, die über dem umgebenden Gelände liegen, mit einer Kante überall dort, wo sich die Neigung ändert. Namen lassen sich ändern, Einträge ausblenden.</p>
              <div data-list></div>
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
              <label class="check"><input name="dimensions" type="checkbox" checked> Maßketten (gerade Abschnitte)</label>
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
              <label class="opt"><span>Unter der Strecke</span><select name="background"><option value="none">Nichts (reiner Plan)</option><option value="scan">Scan, hell in Graustufen</option><option value="contours">Höhenlinien</option><option value="both">Scan und Höhenlinien</option></select></label>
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
    this.info = this.root.querySelector('[data-info]')!;
    const form = this.form();
    form.addEventListener('input', (event) => {
      if ((event.target as HTMLElement).getAttribute('name') === 'title') this.titleTouched = true;
      this.schedule();
    });
    form.addEventListener('submit', (event) => event.preventDefault());
    this.root.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => this.close()));
    this.root.addEventListener('pointerdown', (event) => { if (event.target === this.root) this.close(); });
    window.addEventListener('keydown', (event) => { if (!this.root.hidden && event.key === 'Escape') this.close(); });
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
    const base = this.source.input({ defaultWidth: s.defaultWidth, minHeight: s.minHeight, allRoutes: s.allRoutes, areas: s.areas });
    // Apply names and hidden states, then number the features through all routes.
    let no = 0;
    const all: { route: BlueprintRoute; key: string; feature: BlueprintRoute['features'][number]; hidden: boolean }[] = [];
    const routes: BlueprintRoute[] = base.routes.map((route) => {
      const features = route.features.map((f) => {
        const key = featureKey(route.id, f.start);
        const edit = this.edits.get(key) ?? {};
        const feature = { ...f, name: edit.name?.trim() || FEATURE_NAMES[f.kind], no: edit.hidden ? 0 : ++no };
        all.push({ route, key, feature, hidden: !!edit.hidden });
        return feature;
      });
      return { ...route, features: features.filter((f) => f.no > 0) };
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
      if (s.background === 'scan' || s.background === 'both') {
        if (this.bgCache?.key !== key) this.bgCache = { key, value: this.source.background(bounds) };
        background = this.bgCache.value;
      }
      if (s.background === 'contours' || s.background === 'both') {
        const ckey = `${key}|${s.interval}`;
        if (this.contourCache?.key !== ckey) this.contourCache = { key: ckey, value: this.source.contours(bounds, s.interval) };
        input.contours = this.contourCache.value;
        bp = buildBlueprint(input, s);
      }
    }
    const svg = toSvg(bp, background);
    const title = s.title;
    this.last = { svg, dxf: () => toDxf(bp, title), paper: s.paper, landscape: s.orientation === 'landscape' };
    this.preview.innerHTML = svg.replace(/^<\?xml[^>]*>\s*/, '');
    const shown = this.preview.querySelector('svg');
    if (shown) {
      // Whole sheet: fit into the preview; zoomed: wider than the preview, scroll to look around.
      if (s.zoom > 1) { shown.style.width = `${s.zoom * 100}%`; shown.style.height = 'auto'; shown.style.maxWidth = 'none'; }
      else { shown.style.width = 'auto'; shown.style.height = 'calc(62vh - 24px)'; shown.style.maxWidth = '100%'; }
    }
    this.info.textContent = routes.length
      ? `${s.paper} ${s.orientation === 'landscape' ? 'quer' : 'hoch'} · Maßstab 1:${bp.scale} · ${routes.length} ${routes.length === 1 ? 'Route' : 'Routen'} · ${no} Features`
      : 'Keine Route mit mindestens zwei Punkten.';
    (this.root.querySelector('[data-filename]') as HTMLElement).textContent = `${this.baseName()}.svg / .dxf`;
    this.renderList(all);
  }

  private renderList(items: { route: BlueprintRoute; key: string; feature: BlueprintRoute['features'][number]; hidden: boolean }[]): void {
    const focused = document.activeElement as HTMLElement | null;
    const focusKey = focused?.closest<HTMLElement>('[data-key]')?.dataset.key;
    if (focusKey && this.list.contains(focused)) return; // do not rebuild while typing a name
    if (!items.length) { this.list.innerHTML = '<p class="hint">Keine Features erkannt. Mindesthöhe verringern oder Routen über die Sprünge legen.</p>'; return; }
    this.list.innerHTML = `<table class="feature-table"><thead><tr><th></th><th>Nr</th><th>Name</th><th>Route</th><th>Station</th><th>Länge</th><th>Höhe</th></tr></thead><tbody>${items.map(({ route, key, feature, hidden }) => `
      <tr data-key="${key}"${hidden ? ' class="off"' : ''}>
        <td><input type="checkbox" data-show ${hidden ? '' : 'checked'} title="Im Plan zeigen"></td>
        <td>${hidden ? '–' : feature.no}</td>
        <td><input type="text" data-name value="${feature.name.replace(/"/g, '&quot;')}" placeholder="${FEATURE_NAMES[feature.kind]}"></td>
        <td>${route.name.replace(/</g, '&lt;')}</td>
        <td>${formatNumber(feature.start, 1)} m</td>
        <td>${formatNumber(feature.end - feature.start, 1)} m</td>
        <td>${formatNumber(feature.height, 2)} m</td>
      </tr>`).join('')}</tbody></table>`;
    this.list.querySelectorAll<HTMLTableRowElement>('tr[data-key]').forEach((row) => {
      const key = row.dataset.key!;
      row.querySelector<HTMLInputElement>('[data-show]')!.addEventListener('change', (event) => {
        this.edits.set(key, { ...this.edits.get(key), hidden: !(event.target as HTMLInputElement).checked });
        this.render();
      });
      const name = row.querySelector<HTMLInputElement>('[data-name]')!;
      name.addEventListener('input', () => { this.edits.set(key, { ...this.edits.get(key), name: name.value }); this.schedule(); });
      name.addEventListener('change', () => { name.blur(); this.render(); });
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
