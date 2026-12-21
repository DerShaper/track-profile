import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { dimensionText, formatMetres, KIND_LABELS, num, ProfileChart } from './chart';
import { ExportDialog, INSET_ASPECTS, type CameraChoice, type ExportRoutes, type InsetShape } from './export';
import { TopViewDialog, type TopViewSetting } from './topview';
import { BlueprintDialog, type BlueprintSourceRoute, type PlanBounds } from './blueprintDialog';
import { contours, detectBerms, detectFeatures, RoutePath, smoothGrid, withoutBerms, mergeFeatures, type DetectedFeature, type RoutePlan, type PlanFeature, FEATURE_KINDS, type Berm, type BlueprintRoute, type HeightGrid, type PlanPoint, type ProfileFeature } from './blueprint';
import { iconSvg } from './logo';
import {
  anchorDimension, controlPointDistances, curveLength, DIMENSION_KINDS, insertionIndex, measure, reanchorDimension, sampleRoute,
  type Anchor,
  type Dimension, type DimensionKind, type Point2, type Sample,
} from './profile';
import { disposeScan, loadScan, matchesScan, type Scan } from './scan';
import { addHeightMorph, applyBlend, blendHeights, removeHeightMorph } from './compare';
import { BUNDLE_EXTENSION, isBundle, readBundle, writeBundle } from './bundle';
import { showProgress, type Progress } from './progress';
import { canPickFiles, pickScanFiles, readRemembered, rememberedScan, rememberScan } from './scanStore';
import { AreaTool, parseAreas, parseFactors, type Area, type AreaProject } from './areas';
import type { EarthFactors } from './volume';
import { devSessionEnabled, loadDevScan, loadDevState, saveDevScan, saveDevState } from './devSession';

// ---------------------------------------------------------------- layout

const ICON_EYE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>';
const ICON_EYE_OFF = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 3l18 18M10.6 5.1A10.8 10.8 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6A17 17 0 0 0 2 12s3.6 7 10 7a10 10 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
const ICON_COPY = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>';
const ICON_TRASH = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';

// Browser tab icon: the RTC app icon.
const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]') ?? document.head.appendChild(Object.assign(document.createElement('link'), { rel: 'icon' }));
favicon.type = 'image/svg+xml';
favicon.href = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(iconSvg())}`;

const app = document.querySelector<HTMLDivElement>('#app');
if (!app) throw new Error('Application container not found.');
app.innerHTML = `
  <div class="app">
    <header class="header">
      <div class="brand"><span class="logo">${iconSvg()}</span><div>Track Profile<div class="subtitle">Dein Gelände im Profil</div></div></div>
      <div class="header-actions">
        <label class="file-button"><input id="project-file" type="file" accept=".trackprofile,.zip,.json,application/json">Projekt öffnen</label>
        <button id="cancel-project" disabled>Öffnen abbrechen</button>
        <button id="save-project" disabled>Projekt speichern</button>
        <button id="blueprint" disabled title="Strecke als maßstäblichen Plan von oben exportieren (SVG, PDF, DXF)">Streckenplan…</button>
        <button id="export" class="primary" disabled>Exportieren…</button>
      </div>
    </header>
    <div class="workspace">
      <aside class="sidebar">
        <div class="section"><h2>01 · Scan</h2>
          <label class="file-button primary"><input id="scan-file" type="file" multiple accept=".glb,.gltf,.obj,.mtl,.bin,.png,.jpg,.jpeg,.webp,.ktx2">＋ Scan-Dateien laden</label>
          <p>Bei glTF und OBJ auch die zugehörigen Dateien (z. B. .bin, .mtl, Texturen) auswählen. Alles bleibt auf deinem Gerät.</p>
          <button id="replace-scan" class="wide" disabled title="Anderen Scan laden und Routen, Bemaßungen und Flächen behalten">Scan austauschen…</button>
          <input id="replace-scan-file" type="file" multiple hidden accept=".glb,.gltf,.obj,.mtl,.bin,.png,.jpg,.jpeg,.webp,.ktx2">
          <button id="top-view-setup" class="wide" disabled>Draufsicht für Export festlegen…</button>
          <div id="compare" class="compare" hidden>
            <label class="file-button wide"><input id="compare-file" type="file" multiple accept=".glb,.gltf,.obj,.mtl,.bin,.png,.jpg,.jpeg,.webp,.ktx2">⇄ Bearbeitete Version vergleichen…</label>
            <div id="compare-controls" class="compare-controls" hidden>
              <div class="compare-name" id="compare-name"></div>
              <input id="compare-slider" type="range" min="0" max="1000" value="0" step="1" list="compare-ticks" aria-label="Überblenden zwischen Original und Bearbeitung"><datalist id="compare-ticks"></datalist>
              <div class="compare-labels"><span>Original</span><strong id="compare-value">0 %</strong><span>Bearbeitung</span></div>
              <button id="compare-remove" class="wide">Vergleich entfernen</button>
            </div>
          </div>
          <div id="status" class="status">Lade einen GLB-, glTF- oder OBJ-Scan, um zu beginnen.</div>
        </div>
        <div class="section"><h2>02 · Routen</h2>
          <div id="route-list" class="route-list"></div>
          <button id="add-route" class="wide" disabled>＋ Neue Route</button>
          <div class="row route-tools"><button id="route-loop" disabled title="Route als Rundkurs schließen: vom letzten zurück zum ersten Punkt">⟲ Rundkurs</button><button id="route-reverse" disabled title="Fahrtrichtung der Route umkehren">⇄ Richtung</button><button id="pick-finish" disabled title="Ziellinie für den Streckenplan im Höhenprofil wählen">🏁 Ziel wählen</button></div>
          <div class="row mode-row"><button id="navigate">Navigieren</button><button id="draw" disabled>Zeichnen</button></div>
          <p>Drehen (ziehen), Verschieben (Rechtsklick + ziehen) und Zoomen (Mausrad) gehen immer. Im Zeichenmodus: Klick setzt einen Punkt, Klick auf die Linie fügt einen ein, Ziehen verschiebt einen Punkt, Punkt anklicken und Entf löscht ihn.</p>
          <div class="row"><button id="undo" disabled>Rückgängig</button><button id="remove" disabled>Punkt löschen</button><button id="clear" disabled>Leeren</button></div>
          <div class="field"><label for="spacing">Abtastabstand (m)</label><input id="spacing" type="number" value="0.05" min="0.01" max="100" step="0.01"></div>
        </div>
        <div class="section"><h2>03 · Höhenbezug</h2>
          <div class="field"><label for="zero">Lokale Nullhöhe (m)</label><input id="zero" type="number" value="0" step="0.01"></div>
          <button id="pick-zero" disabled>Null im Profil wählen</button>
          <p>Null auf eine Modellhöhe setzen oder einen Punkt im Profil wählen. Das ist keine Höhe über dem Meeresspiegel.</p>
        </div>
        <div class="section"><h2>04 · Messen</h2>
          <button id="measure" disabled>Zwei Profilpunkte wählen</button>
          <button id="clear-measure" disabled>Auswahl aufheben</button>
          <p>Misst horizontale Distanz, Höhenunterschied, Oberflächenlänge und Steigung entlang der Route.</p>
          <div id="measurement" class="hint">Keine Punkte gewählt.</div>
        </div>
        <div class="section"><h2>05 · Volumen</h2>
          <div id="area-list" class="route-list"></div>
          <div id="area-details"></div>
          <div class="row"><button id="add-area" class="wide" disabled>＋ Fläche zeichnen</button><button id="cancel-area" hidden>Abbrechen</button></div>
          <p>Fläche um einen oder mehrere Hügel zeichnen: Klick setzt Eckpunkte, Klick auf den ersten Punkt, Doppelklick oder Enter schließt. Berechnet wird die Erde über der Basis. Ausgewählte Fläche: Eckpunkte ziehen verschiebt, Rechtsklick löscht.</p>
        </div>
        <div class="hint">Abgetastet wird die oberste Oberfläche des Scans, also auch Bäume oder Objekte. Maßstab und Genauigkeit hängen vom Scan ab.</div>
      </aside>
      <main class="main">
        <div id="viewport" class="viewport">
          <div class="viewport-top-left">
            <div class="overlay"><strong id="scan-title">3D-Scan</strong><span id="scan-info">Lade einen Scan, um zu starten</span></div>
            <div class="view-buttons" id="view-buttons" role="toolbar" aria-label="Kameraansichten">
              <button data-view="top" title="Draufsicht (7)">Oben</button>
              <button data-view="front" title="Vorderansicht (1)">Vorne</button>
              <button data-view="back" title="Rückansicht (9)">Hinten</button>
              <button data-view="left" title="Ansicht von links (4)">Links</button>
              <button data-view="right" title="Ansicht von rechts (3)">Rechts</button>
              <button data-view="iso" title="3D-Ansicht (5)">3D</button>
              <button data-view="route" title="Auf die aktive Route zoomen (F)">Route</button>
            </div>
          </div>
          <div class="viewport-help" id="viewport-help"></div>
          <div class="layers" id="layers">
            <button class="layers-toggle" id="layers-toggle" aria-expanded="true">Ebenen <span class="chevron">▾</span></button>
            <div class="layers-body" id="layers-body"></div>
          </div>
        </div>
        <div class="splitter" id="splitter" role="separator" aria-orientation="horizontal" aria-label="Trennlinie zwischen 3D-Ansicht und Höhenprofil verschieben" tabindex="0" title="Ziehen zum Verschieben · Doppelklick: Standard"></div>
        <section class="profile">
          <div class="profile-header">
            <div><h2><button id="profile-toggle" class="collapse-toggle" aria-expanded="true" title="Höhenprofil einklappen"><span class="chevron">▾</span></button>Höhenprofil <span id="profile-route" class="route-chip"></span></h2><p>Horizontale Distanz und relative Höhe · Maßstab 1:1</p></div>
            <div class="row">
              <button id="dim-tool" disabled title="Bemaßung zeichnen (D)">⟷ Bemaßen</button>
              <select id="dim-kind" title="Bemaßungsart"><option value="aligned">Ausgerichtet</option><option value="horizontal">Horizontal</option><option value="vertical">Vertikal</option><option value="angle">Winkel</option><option value="height">Höhenkote</option></select>
              <button id="dim-delete" disabled>Bemaßung löschen</button>
              <button id="fit">Profil einpassen</button>
            </div>
          </div>
          <div class="chart-wrap"><canvas id="chart" aria-label="Interaktives Höhenprofil"></canvas><div id="chart-empty" class="empty-chart">Setze mindestens zwei Punkte, um ein Profil zu erstellen</div></div>
          <div class="profile-footer"><span id="profile-length">Distanz <strong>—</strong></span><span id="profile-range">Höhenbereich <strong>—</strong></span><span id="hover-info">Mit der Maus über das Profil fahren, um Werte abzulesen</span><span id="chart-help"></span></div>
        </section>
      </main>
    </div>
  </div>`;

// Collapsible sidebar sections (state remembered per browser).
document.querySelectorAll<HTMLElement>('.sidebar .section').forEach((section, index) => {
  const heading = section.querySelector('h2');
  if (!heading) return;
  const body = document.createElement('div');
  body.className = 'section-body';
  while (heading.nextSibling) body.append(heading.nextSibling);
  section.append(body);
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'section-toggle';
  toggle.innerHTML = `<span>${heading.textContent}</span><span class="chevron">▾</span>`;
  heading.replaceChildren(toggle);
  const key = `track-profile-section-${index}`;
  const apply = (collapsed: boolean) => { section.classList.toggle('collapsed', collapsed); toggle.setAttribute('aria-expanded', String(!collapsed)); };
  try { apply(localStorage.getItem(key) === '1'); } catch { apply(false); }
  toggle.addEventListener('click', () => {
    const collapsed = !section.classList.contains('collapsed');
    apply(collapsed);
    try { localStorage.setItem(key, collapsed ? '1' : '0'); } catch { /* storage unavailable */ }
  });
});

// Draggable divider between the 3D view and the profile. Stores the profile height in pixels.
{
  const main = document.querySelector<HTMLElement>('.main')!;
  const splitter = document.getElementById('splitter')!;
  const key = 'track-profile-split';
  const MIN_VIEW = 160;
  const MIN_PROFILE = 150;
  const clamp = (h: number) => Math.round(Math.max(MIN_PROFILE, Math.min(h, main.clientHeight - MIN_VIEW - splitter.offsetHeight)));
  const apply = (h: number | null) => {
    if (h === null) main.style.removeProperty('--profile-h');
    else main.style.setProperty('--profile-h', `${clamp(h)}px`);
  };
  const store = (h: number | null) => { try { if (h === null) localStorage.removeItem(key); else localStorage.setItem(key, String(h)); } catch { /* storage unavailable */ } };
  const current = () => main.querySelector<HTMLElement>('.profile')!.offsetHeight;
  let stored: number | null = null;
  try { const v = Number(localStorage.getItem(key)); if (v > 0) stored = v; } catch { /* storage unavailable */ }
  apply(stored);

  // Collapse the profile to its title bar with the arrow in the header.
  const toggle = document.getElementById('profile-toggle')!;
  const collapseKey = 'track-profile-profile-collapsed';
  const setCollapsed = (collapsed: boolean) => {
    main.classList.toggle('profile-collapsed', collapsed);
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.title = collapsed ? 'Höhenprofil aufklappen' : 'Höhenprofil einklappen';
    try { localStorage.setItem(collapseKey, collapsed ? '1' : '0'); } catch { /* storage unavailable */ }
  };
  try { setCollapsed(localStorage.getItem(collapseKey) === '1'); } catch { setCollapsed(false); }
  toggle.addEventListener('click', () => setCollapsed(!main.classList.contains('profile-collapsed')));

  let dragOffset = 0;
  splitter.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    // Dragging the divider of a collapsed profile opens it again.
    if (main.classList.contains('profile-collapsed')) setCollapsed(false);
    splitter.setPointerCapture(event.pointerId);
    splitter.classList.add('dragging');
    // Distance from the pointer to the top edge of the profile, so the divider does not jump.
    dragOffset = main.getBoundingClientRect().bottom - event.clientY - current();
  });
  splitter.addEventListener('pointermove', (event) => {
    if (!splitter.hasPointerCapture(event.pointerId)) return;
    stored = clamp(main.getBoundingClientRect().bottom - event.clientY - dragOffset);
    apply(stored);
  });
  const end = (event: PointerEvent) => {
    if (!splitter.hasPointerCapture(event.pointerId)) return;
    splitter.releasePointerCapture(event.pointerId);
    splitter.classList.remove('dragging');
    store(stored);
  };
  splitter.addEventListener('pointerup', end);
  splitter.addEventListener('pointercancel', end);
  splitter.addEventListener('dblclick', () => { setCollapsed(false); stored = null; apply(null); store(null); });
  splitter.addEventListener('keydown', (event) => {
    const step = event.shiftKey ? 80 : 20;
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    if (main.classList.contains('profile-collapsed')) setCollapsed(false);
    stored = clamp(current() + (event.key === 'ArrowUp' ? step : -step));
    apply(stored);
    store(stored);
  });
  // Keep a stored height valid when the window gets smaller.
  window.addEventListener('resize', () => { if (stored !== null) apply(stored); });
}

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Missing element: ${id}`);
  return found as T;
}
const viewport = element<HTMLDivElement>('viewport');
const scanFile = element<HTMLInputElement>('scan-file');
const projectFile = element<HTMLInputElement>('project-file');
const spacingInput = element<HTMLInputElement>('spacing');
const zeroInput = element<HTMLInputElement>('zero');
const status = element<HTMLDivElement>('status');
const routeList = element<HTMLDivElement>('route-list');
const dimKind = element<HTMLSelectElement>('dim-kind');
const chart = new ProfileChart(element<HTMLCanvasElement>('chart'));

function setStatus(message: string, level: 'normal' | 'warn' | 'error' = 'normal'): void {
  status.textContent = message;
  status.className = `status ${level === 'normal' ? '' : level}`;
}
function report(error: unknown): void {
  console.error(error);
  setStatus(error instanceof Error ? error.message : String(error), 'error');
}
function on(id: string, callback: () => void): void {
  element<HTMLButtonElement>(id).addEventListener('click', () => { try { callback(); } catch (error) { report(error); } });
}

// ---------------------------------------------------------------- 3D scene

const scene = new THREE.Scene();
scene.background = new THREE.Color('#c6d4d9');
scene.add(new THREE.HemisphereLight(0xffffff, 0x6f8a92, 2));
const light = new THREE.DirectionalLight(0xffffff, 1.4);
light.position.set(1, 3, 2);
scene.add(light);
const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 100000);
camera.position.set(0, 100, 0.1);
const renderer = new THREE.WebGLRenderer({ antialias: true, stencil: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
viewport.prepend(renderer.domElement);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.zoomToCursor = true;
const routesRoot = new THREE.Group();
scene.add(routesRoot);
const areasRoot = new THREE.Group();
scene.add(areasRoot);
const raycaster = new THREE.Raycaster();

function circleTexture(): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.beginPath(); ctx.arc(32, 32, 27, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff'; ctx.fill();
  ctx.lineWidth = 6; ctx.strokeStyle = '#1b2a30'; ctx.stroke();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
const markerTexture = circleTexture();
const spriteMaterial = (color: string) => new THREE.SpriteMaterial({ map: markerTexture, color, sizeAttenuation: false, depthTest: false, transparent: true });
const selectedMaterial = spriteMaterial('#ffffff');
const hoverMarker = new THREE.Sprite(spriteMaterial('#ffd23f'));
hoverMarker.visible = false;
hoverMarker.renderOrder = 20;
hoverMarker.userData.px = 16;
scene.add(hoverMarker);

/** Sprite scale for a constant on-screen diameter in CSS pixels. */
function spriteScale(px: number): number {
  const height = renderer.getSize(new THREE.Vector2()).y || 1;
  return (px / height) * 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
}

// ---------------------------------------------------------------- state

const PALETTE = ['#f07c2a', '#e63e6d', '#f5c518', '#8e5cf0', '#22b8a6', '#166a82', '#6bbf3b', '#3a7bd5'];

interface Route {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  points: Point2[];
  dimensions: Dimension[];
  selected: number[];
  rev: number;
  /** Route state the dimension positions were last resolved against. */
  anchorKey?: string;
  /** Where the route name sits along the route in the export overview (0 = start, 1 = end). */
  labelAt?: number;
  /** Track width in metres, drawn as a translucent band along the route. 0 = no band. */
  width: number;
  /** Loop (Rundkurs): the spline runs from the last point back to the first. */
  closed?: boolean;
  /** Track-map settings: start straight or track, finish line, features set by hand. */
  plan?: RoutePlan;
}
interface RouteData { rev: number; spacing: number; maxSamples: number; samples: Sample[]; limited: boolean; effectiveSpacing: number; heights: (number | null)[] }
/** Route sampled on the original scan, plus the comparison scan's heights at the same places. */
interface RawRouteData extends RouteData {
  comparison: Scan | null;
  edited: (number | null)[] | null;
  editedHeights: (number | null)[] | null;
  /** Route data at other blends, derived from the two height sets without new raycasts. */
  blended: Map<number, RouteData>;
}
interface RouteGraphics { key: string; group: THREE.Group; line: LineSegments2 | null; band: THREE.Mesh | null; markers: THREE.Sprite[]; material: THREE.SpriteMaterial }
type Snapshot = { routes: Omit<Route, 'rev'>[]; activeId: string | null; areas: Area[] };

let scan: Scan | null = null;
/** An edited version of the loaded scan, morphed and faded in with the slider. */
let comparison: Scan | null = null;
/** Increased whenever a comparison starts or ends, so a slow preparation can notice it is outdated. */
let comparisonToken = 0;
/** Slider position between the original (0) and the edited version (1). */
let blendValue = 0;
/** True while the slider is being dragged. */
let blendMoving = false;
/** Current blend of the terrain: 0 without a comparison. */
const currentBlend = () => (comparison ? blendValue : 0);
/** Dimensions are shown only at the blend they were drawn at (within half a percent). */
const BLEND_TOLERANCE = 0.005;
const dimensionBlend = (d: Dimension) => d.blend ?? 0;
const dimensionShown = (d: Dimension) => Math.abs(dimensionBlend(d) - currentBlend()) < BLEND_TOLERANCE;

/**
 * Height of the terrain as shown in the 3D view. With a comparison, both scans are morphed onto the
 * linear blend of their heights; where only one scan exists, that scan's height is used.
 */
function surfaceHeight(x: number, z: number, t = currentBlend()): number | null {
  if (!scan) return null;
  const original = scan.heightAt(x, z);
  return comparison && t > 0 ? blendHeights(original, comparison.heightAt(x, z), t) : original;
}
let routes: Route[] = [];
let activeId: string | null = null;
let zero = 0;
let spacing = 0.05;
let mode: 'navigate' | 'draw' = 'draw';
let selectionMode: 'none' | 'zero' | 'measure' | 'finish' = 'none';
let dimensionTool = false;
let history: Snapshot[] = [];
let selectedPoint: number | null = null;
let hoverPoint: number | null = null;
let lastFocus: '3d' | 'chart' = '3d';
let showPoints = true;
/** In navigate mode, the active route's points are shown only after clicking the route; clicking elsewhere hides them. */
let routeRevealed = false;
const pointsVisible = () => showPoints && (mode === 'draw' || routeRevealed);
let showCursorMarker = true;
let showRider = true;

/** Facility name, address and scan date, shown under the title in exports and saved with the project. */
interface SiteInfo { name: string; address: string; scanDate: string; showScanDate?: boolean }
let site: SiteInfo = { name: '', address: '', scanDate: '' };

/** The export's top-view overview as set up after loading the scan: centre, camera height and format. */
let topView: TopViewSetting | null = null;
function isoDate(ms: number): string {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
let revCounter = 0;
let routeCounter = 0;
const dataCache = new Map<string, RawRouteData>();
const graphics = new Map<string, RouteGraphics>();
const PREVIEW_SAMPLES = 2500;
const FULL_SAMPLES = 20000;

const areaTool = new AreaTool({
  root: areasRoot,
  scan: () => scan,
  heightAt: (x, z) => surfaceHeight(x, z),
  terrainMoving: () => blendMoving,
  terrainKey: () => `${comparisonToken}|${!!comparison}|${currentBlend()}`,
  zero: () => zero,
  pickGround: (x, y) => pickGround(x, y),
  toScreen: (x, y, z) => toScreen(x, y, z),
  remember: () => remember(),
  changed: () => updateUI(),
  setStatus: (message, level) => setStatus(message, level),
  spriteMaterial,
  selectedMaterial,
});

/** Loops: metres along the spline (from the first point) where the profile begins, i.e. the finish line. */
const loopStart = (route: Route) => (route.closed && route.points.length > 2 ? route.plan?.finishAt ?? 0 : 0);
const activeRoute = (): Route | null => routes.find((r) => r.id === activeId) ?? null;
const bump = (route: Route) => { route.rev = ++revCounter; };
const newId = () => `route-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

function createRoute(name?: string): Route {
  routeCounter++;
  const used = new Set(routes.map((r) => r.color));
  const color = PALETTE.find((c) => !used.has(c)) ?? PALETTE[routes.length % PALETTE.length];
  const route: Route = { id: newId(), name: name ?? `Route ${routeCounter}`, color, visible: true, points: [], dimensions: [], selected: [], rev: 0, width: 0 };
  bump(route);
  return route;
}

/** The route's samples on the terrain at the given blend (default: the slider's current blend). */
function routeData(route: Route, preview = false, blend = currentBlend()): RouteData {
  if (!scan) throw new Error('No scan loaded.');
  const maxSamples = preview ? PREVIEW_SAMPLES : FULL_SAMPLES;
  let raw = dataCache.get(route.id);
  if (!raw || raw.rev !== route.rev || raw.spacing !== spacing || raw.maxSamples < maxSamples || raw.comparison !== comparison) {
    const result = sampleRoute(route.points, spacing, scan.heightAt, maxSamples, !!route.closed, loopStart(route));
    const other = comparison;
    raw = {
      rev: route.rev, spacing, maxSamples, samples: result.samples, limited: result.limited && !preview,
      effectiveSpacing: result.spacing, heights: route.points.map((p) => scan!.heightAt(p.x, p.z)),
      comparison: other,
      edited: other ? result.samples.map((s) => other.heightAt(s.x, s.z)) : null,
      editedHeights: other ? route.points.map((p) => other.heightAt(p.x, p.z)) : null,
      blended: new Map(),
    };
    dataCache.set(route.id, raw);
  }
  if (!raw.edited || !raw.editedHeights || blend <= 0) return raw;
  let data = raw.blended.get(blend);
  if (!data) {
    const edited = raw.edited;
    const editedHeights = raw.editedHeights;
    data = {
      ...raw,
      samples: raw.samples.map((s, i) => ({ ...s, height: blendHeights(s.height, edited[i], blend) })),
      heights: raw.heights.map((h, i) => blendHeights(h, editedHeights[i], blend)),
    };
    // Dragging the slider visits many blends; keep only a few besides the dimensions' ones.
    if (raw.blended.size > 24) raw.blended.clear();
    raw.blended.set(blend, data);
  }
  return data;
}

function snapshot(): Snapshot {
  return {
    activeId,
    areas: areaTool.snapshot(),
    routes: routes.map((r) => ({
      id: r.id, name: r.name, color: r.color, visible: r.visible, labelAt: r.labelAt, width: r.width,
      closed: r.closed, plan: r.plan ? structuredClone(r.plan) : undefined,
      points: r.points.map((p) => ({ ...p })),
      dimensions: r.dimensions.map((d) => ({ ...d, a: { ...d.a }, b: { ...d.b }, at: { ...d.at } })),
      selected: [...r.selected],
    })),
  };
}
function remember(): void {
  history.push(snapshot());
  if (history.length > 100) history.shift();
}
/** Record undo state, apply a change to the route's points, and invalidate derived data. */
function editPoints(route: Route, change: () => void): void {
  remember();
  change();
  route.selected = [];
  bump(route);
}

// ---------------------------------------------------------------- 3D route graphics

let lineWidthScale = 1;

function disposeGraphics(gfx: RouteGraphics): void {
  routesRoot.remove(gfx.group);
  if (gfx.line) { gfx.line.geometry.dispose(); (gfx.line.material as LineMaterial).dispose(); }
  if (gfx.band) { gfx.band.geometry.dispose(); (gfx.band.material as THREE.Material).dispose(); }
  gfx.group.traverse((object) => {
    if (object.userData.finish && object instanceof THREE.Mesh) { object.geometry.dispose(); (object.material as THREE.Material).dispose(); }
  });
  gfx.material.dispose();
}

function buildGraphics(route: Route, active: boolean, key: string): RouteGraphics {
  const group = new THREE.Group();
  const material = spriteMaterial(route.color);
  const gfx: RouteGraphics = { key, group, line: null, band: null, markers: [], material };
  if (!scan || !route.visible) return gfx;
  const data = routeData(route, !!drag?.moved && active);
  const size = scan.bounds.getSize(new THREE.Vector3());
  const lift = Math.max(Math.max(size.x, size.z) * 0.0004, 0.03);
  const positions: number[] = [];
  const s = data.samples;
  for (let i = 1; i < s.length; i++) {
    if (s[i - 1].height === null || s[i].height === null) continue;
    positions.push(s[i - 1].x, s[i - 1].height! + lift, s[i - 1].z, s[i].x, s[i].height! + lift, s[i].z);
  }
  if (positions.length) {
    const geometry = new LineSegmentsGeometry();
    geometry.setPositions(positions);
    const lineMaterial = new LineMaterial({ color: new THREE.Color(route.color), linewidth: (active ? 4 : 3) * lineWidthScale, depthTest: false, transparent: true, opacity: active ? 1 : 0.85 });
    lineMaterial.userData.base = active ? 4 : 3;
    const line = new LineSegments2(geometry, lineMaterial);
    line.renderOrder = active ? 6 : 4;
    group.add(line);
    gfx.line = line;
  }
  if (route.width > 0) {
    gfx.band = buildBand(route, s, lift, routes.indexOf(route) % 250 + 1);
    if (gfx.band) group.add(gfx.band);
  }
  const finish = finishMesh(route, s, lift);
  if (finish) group.add(finish);
  if (active && pointsVisible()) {
    route.points.forEach((point, index) => {
      const height = data.heights[index];
      if (height === null || height === undefined) return;
      const sprite = new THREE.Sprite(material);
      sprite.position.set(point.x, height + lift, point.z);
      sprite.renderOrder = 10;
      sprite.userData.index = index;
      group.add(sprite);
      gfx.markers.push(sprite);
    });
  }
  routesRoot.add(group);
  return gfx;
}

/** Where the finish line is shown: a loop's profile begins there; open routes only once it is set. */
function finishDistance(route: Route): number | null {
  if (route.plan?.role === 'start') return null;
  if (route.closed && route.points.length > 2) return 0;
  return route.plan?.finishAt ?? null;
}

/** Chequered band across the track at the finish line, draped on the terrain. */
function finishMesh(route: Route, samples: Sample[], lift: number): THREE.Mesh | null {
  const at = finishDistance(route);
  if (at === null || samples.length < 2) return null;
  // Position and direction of travel at the finish line.
  let i = samples.findIndex((s) => s.distance >= at);
  if (i < 0) i = samples.length - 1;
  const a = samples[Math.max(0, i - 3)];
  const b = samples[Math.min(samples.length - 1, Math.max(i, 1) + 3)];
  const len = Math.hypot(b.x - a.x, b.z - a.z);
  if (len < 1e-6) return null;
  const tx = (b.x - a.x) / len;
  const tz = (b.z - a.z) / len;
  const c = samples[i];
  const width = route.width > 0 ? route.width : 3;
  const cells = Math.max(4, Math.round(width / 0.4));
  const cell = width / cells;
  const positions: number[] = [];
  const colors: number[] = [];
  const point = (across: number, along: number) => {
    const x = c.x + tz * across + tx * along;
    const z = c.z - tx * across + tz * along;
    const h = surfaceHeight(x, z) ?? c.height ?? 0;
    return [x, h + lift * 1.5, z];
  };
  for (let row = 0; row < 2; row++) {
    for (let k = 0; k < cells; k++) {
      const u0 = -width / 2 + k * cell;
      const v0 = (row - 1) * cell;
      const p00 = point(u0, v0); const p10 = point(u0 + cell, v0); const p11 = point(u0 + cell, v0 + cell); const p01 = point(u0, v0 + cell);
      positions.push(...p00, ...p10, ...p11, ...p00, ...p11, ...p01);
      const shade = (k + row) % 2 ? 1 : 0.05;
      for (let n = 0; n < 6; n++) colors.push(shade, shade, shade);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, depthTest: false, transparent: true }));
  mesh.renderOrder = 7;
  mesh.userData.finish = true;
  return mesh;
}

const BAND_MAX_STEPS = 4000;

/**
 * Translucent band of the route's width, draped on the terrain: both edges are sampled on the scan.
 * Drawn on top like the line; the stencil keeps overlapping parts (tight turns) from looking darker.
 */
function buildBand(route: Route, samples: Sample[], lift: number, stencilRef: number): THREE.Mesh | null {
  if (!scan || samples.length < 2) return null;
  const half = route.width / 2;
  const stride = Math.max(1, Math.ceil(samples.length / BAND_MAX_STEPS));
  const picked: Sample[] = [];
  for (let i = 0; i < samples.length; i += stride) picked.push(samples[i]);
  if (picked[picked.length - 1] !== samples[samples.length - 1]) picked.push(samples[samples.length - 1]);
  const positions: number[] = [];
  const index: number[] = [];
  let prevOk = false;
  for (let i = 0; i < picked.length; i++) {
    const p = picked[i];
    const a = picked[Math.max(0, i - 1)];
    const b = picked[Math.min(picked.length - 1, i + 1)];
    let dx = b.x - a.x, dz = b.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    dx /= len; dz /= len;
    // Perpendicular in the horizontal plane.
    const nx = -dz * half, nz = dx * half;
    const ok = p.height !== null;
    const centre = p.height ?? 0;
    const lh = surfaceHeight(p.x + nx, p.z + nz) ?? centre;
    const rh = surfaceHeight(p.x - nx, p.z - nz) ?? centre;
    positions.push(p.x + nx, lh + lift, p.z + nz, p.x - nx, rh + lift, p.z - nz);
    if (i > 0 && ok && prevOk) {
      const v = i * 2;
      index.push(v - 2, v - 1, v, v - 1, v + 1, v);
    }
    prevOk = ok;
  }
  if (!index.length) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(index);
  const material = new THREE.MeshBasicMaterial({
    color: new THREE.Color(route.color), transparent: true, opacity: 0.3, side: THREE.DoubleSide,
    depthTest: false, depthWrite: false,
    stencilWrite: true, stencilRef, stencilFunc: THREE.NotEqualStencilFunc,
    stencilZPass: THREE.ReplaceStencilOp, stencilZFail: THREE.ReplaceStencilOp, stencilFail: THREE.KeepStencilOp,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = 3;
  return mesh;
}

function refreshGraphics(): void {
  const ids = new Set(routes.map((r) => r.id));
  for (const [id, gfx] of graphics) if (!ids.has(id)) { disposeGraphics(gfx); graphics.delete(id); dataCache.delete(id); }
  for (const route of routes) {
    const active = route.id === activeId;
    const key = `${route.rev}|${route.color}|${route.visible}|${active}|${spacing}|${active && !!drag?.moved}|${pointsVisible()}|${route.width}|${currentBlend()}|${route.plan?.finishAt}|${route.plan?.role}`;
    const existing = graphics.get(route.id);
    if (existing?.key === key) continue;
    if (existing) disposeGraphics(existing);
    graphics.set(route.id, buildGraphics(route, active, key));
  }
  updateMarkerStyles();
}

function updateMarkerStyles(): void {
  const gfx = activeId ? graphics.get(activeId) : undefined;
  if (!gfx) return;
  for (const sprite of gfx.markers) {
    const index = sprite.userData.index as number;
    const isSelected = index === selectedPoint;
    sprite.material = isSelected ? selectedMaterial : gfx.material;
    sprite.userData.px = isSelected ? 17 : index === hoverPoint ? 19 : index === 0 ? 15 : 13;
  }
}

function setLineWidthScale(scale: number): void {
  lineWidthScale = scale;
  for (const gfx of graphics.values()) {
    if (gfx.line) { const m = gfx.line.material as LineMaterial; m.linewidth = (m.userData.base as number) * scale; }
  }
}

// ---------------------------------------------------------------- UI rendering

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

function routeMeta(route: Route): string {
  if (!scan || route.points.length < 2) return `${route.points.length} Punkt${route.points.length === 1 ? '' : 'e'}`;
  const samples = routeData(route).samples;
  return `${formatMetres(samples.length ? samples[samples.length - 1].distance : 0)} · ${route.points.length} Punkte`;
}

function renderRouteList(): void {
  routeList.innerHTML = routes.length ? routes.map((route) => `
    <div class="route-item ${route.id === activeId ? 'active' : ''} ${route.visible ? '' : 'hidden-route'}" data-id="${route.id}">
      <label class="swatch" style="--swatch:${route.color}" title="Farbe ändern"><input type="color" value="${route.color}" data-action="color"></label>
      <div class="route-text">
        <input class="route-name" value="${escapeHtml(route.name)}" data-action="name" aria-label="Routenname" spellcheck="false">
        <span class="route-meta" data-meta="${route.id}">${routeMeta(route)}</span>
      </div>
      <label class="route-width" title="Routenbreite in Metern (0 = keine Fläche)"><input type="number" min="0" max="100" step="0.1" value="${route.width || ''}" placeholder="0" data-action="width" aria-label="Routenbreite in Metern"><span>m</span></label>
      <button class="icon-button" data-action="visible" title="Route ${route.visible ? 'ausblenden' : 'einblenden'}">${route.visible ? ICON_EYE : ICON_EYE_OFF}</button>
      <button class="icon-button" data-action="duplicate" title="Route duplizieren">${ICON_COPY}</button>
      <button class="icon-button" data-action="delete" title="Route löschen">${ICON_TRASH}</button>
    </div>`).join('') : '<div class="hint">Noch keine Routen.</div>';
}

routeList.addEventListener('click', (event) => {
  const target = event.target as HTMLElement;
  const item = target.closest<HTMLElement>('.route-item');
  const route = routes.find((r) => r.id === item?.dataset.id);
  if (!route) return;
  const action = target.closest<HTMLElement>('[data-action]')?.dataset.action;
  try {
    if (action === 'visible') {
      route.visible = !route.visible;
      if (!route.visible && route.id === activeId) selectedPoint = null;
    } else if (action === 'duplicate') {
      remember();
      const copy = createRoute(`${route.name} (Kopie)`);
      Object.assign(copy, {
        visible: true, width: route.width, labelAt: route.labelAt, closed: route.closed,
        plan: route.plan ? structuredClone(route.plan) : undefined,
        points: route.points.map((p) => ({ ...p })),
        dimensions: route.dimensions.map((d) => ({ ...structuredClone(d), id: `dim-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}` })),
      });
      routes.splice(routes.indexOf(route) + 1, 0, copy);
      setActive(copy.id, false);
      setStatus(`„${route.name}“ dupliziert.`);
      refreshAll();
      routeList.querySelector<HTMLInputElement>(`[data-id="${copy.id}"] .route-name`)?.select();
      return;
    } else if (action === 'delete') {
      remember();
      routes = routes.filter((r) => r !== route);
      if (activeId === route.id) setActive(routes[0]?.id ?? null, false);
      setStatus(`„${route.name}“ gelöscht. Mit „Rückgängig“ wiederherstellen.`);
    } else {
      if (route.id !== activeId) setActive(route.id, false);
      if (mode === 'navigate') routeRevealed = true;
      if (action === 'name' || action === 'color' || action === 'width') {
        // Keep the focused input alive: update classes instead of re-rendering the list.
        routeList.querySelectorAll<HTMLElement>('.route-item').forEach((el) => el.classList.toggle('active', el.dataset.id === activeId));
        return void refreshAll(false);
      }
    }
    refreshAll();
  } catch (error) { report(error); }
});
routeList.addEventListener('input', (event) => {
  const target = event.target as HTMLInputElement;
  const route = routes.find((r) => r.id === target.closest<HTMLElement>('.route-item')?.dataset.id);
  if (!route) return;
  if (target.dataset.action === 'name') {
    route.name = target.value;
    updateUI();
  } else if (target.dataset.action === 'width') {
    const value = target.value.trim() === '' ? 0 : Number(target.value.replace(',', '.'));
    if (!Number.isFinite(value) || value < 0) return;
    if (!widthEditing) { remember(); widthEditing = true; }
    route.width = Math.min(value, 100);
    refreshGraphics();
  } else if (target.dataset.action === 'color') {
    route.color = target.value;
    target.parentElement!.style.setProperty('--swatch', route.color);
    refreshGraphics();
    updateUI();
  }
});
/** One undo step per width edit, not per keystroke. */
let widthEditing = false;
routeList.addEventListener('change', (event) => {
  if ((event.target as HTMLElement).dataset.action === 'width') widthEditing = false;
});
routeList.addEventListener('keydown', (event) => {
  const target = event.target as HTMLInputElement;
  if (target.dataset.action === 'width' && event.key === 'Enter') target.blur();
  if (target.dataset.action === 'name' && (event.key === 'Enter' || event.key === 'Escape')) target.blur();
});
routeList.addEventListener('focusout', (event) => {
  const target = event.target as HTMLInputElement;
  const route = routes.find((r) => r.id === target.closest<HTMLElement>('.route-item')?.dataset.id);
  if (route && target.dataset.action === 'name' && !route.name.trim()) { route.name = 'Unbenannte Route'; renderRouteList(); updateUI(); }
});

/** Shifts the stations of features set by hand (loops: wrapping round). */
function shiftFeatures(route: Route, by: number, length: number): void {
  if (!route.plan?.features?.length || !by) return;
  const wrap = (d: number) => ((d % length) + length) % length;
  route.plan = {
    ...route.plan,
    features: route.plan.features.map((f) => {
      const start = wrap(f.start + by);
      return { ...f, start, end: start + (f.end - f.start) };
    }),
  };
}

/**
 * Sets the finish line at `distance` metres along the profile. On a loop the profile then begins at the
 * finish line: the stations of features set by hand move along so they stay in place.
 */
function setFinish(route: Route, distance: number | undefined): void {
  if (route.closed && route.points.length > 2) {
    const length = curveLength(route.points, true);
    if (distance === undefined || !length) return;
    const old = loopStart(route);
    const next = (((old + distance) % length) + length) % length;
    shiftFeatures(route, -distance, length);
    route.plan = { ...route.plan, finishAt: next };
    route.selected = [];
    bump(route);
  } else {
    route.plan = { ...route.plan, finishAt: distance };
  }
  refreshAll();
  if (distance !== undefined) setStatus(`Ziellinie von „${route.name}“ gesetzt${route.closed ? '; das Profil des Rundkurses beginnt jetzt dort' : ` bei ${formatMetres(distance)}`}.`);
}

/** Rundkurs on or off: the spline joins the last point back to the first. */
function setRouteClosed(route: Route, closed: boolean): void {
  if (!!route.closed === closed || (closed && route.points.length < 3)) return;
  remember();
  // A loop's profile begins at the finish line; an open route's at its first point.
  const finish = route.plan?.finishAt;
  if (finish !== undefined) {
    const length = curveLength(route.points, true);
    if (closed) shiftFeatures(route, -finish, length);
    else shiftFeatures(route, finish, length);
  }
  route.closed = closed || undefined;
  route.selected = [];
  bump(route);
  refreshAll();
  setStatus(closed ? `„${route.name}“ ist jetzt ein Rundkurs.` : `„${route.name}“ ist wieder eine offene Strecke.`);
}

/**
 * Reverses the direction of travel. The start stays where it is on a loop; finish line and features set
 * by hand move along so they stay at the same places on the terrain.
 */
function reverseRoute(route: Route): void {
  if (route.points.length < 2) return;
  remember();
  const samples = scan ? routeData(route).samples : [];
  const length = samples.length ? samples[samples.length - 1].distance : 0;
  const loop = !!route.closed && route.points.length > 2;
  route.points = loop ? [route.points[0], ...route.points.slice(1).reverse()] : [...route.points].reverse();
  const mirror = (d: number) => (loop ? (length - d + length) % length : length - d);
  if (route.plan) {
    const plan = route.plan;
    route.plan = {
      ...plan,
      finishAt: plan.finishAt !== undefined ? mirror(plan.finishAt) : undefined,
      // Left and right swap with the direction of travel.
      edges: plan.edges ? { left: plan.edges.right, right: plan.edges.left } : undefined,
      features: plan.features?.map((f) => {
        const a = mirror(f.end);
        const b = mirror(f.start);
        return { ...f, start: Math.min(a, b), end: Math.max(a, b) };
      }),
    };
  }
  if (route.labelAt !== undefined) route.labelAt = 1 - route.labelAt;
  route.selected = [];
  selectedPoint = null;
  bump(route);
  refreshAll();
  setStatus(`Fahrtrichtung von „${route.name}“ umgekehrt.`);
}

// ---------------------------------------------------------------- layers panel (3D viewport)

const layersBody = element<HTMLDivElement>('layers-body');
const DIM_ICONS: Record<string, string> = { aligned: '⤢', horizontal: '↔', vertical: '↕', angle: '∠', height: '▼' };

function renderLayers(): void {
  const focused = document.activeElement;
  // Keep a select or a name being edited alive.
  if (focused && layersBody.contains(focused) && (focused.tagName === 'SELECT' || focused.tagName === 'INPUT' && (focused as HTMLInputElement).type === 'text')) return;
  const route = activeRoute();
  const selectedDim = chart.selectedDimension()?.id;
  const routeRows = routes.map((r) => `
    <div class="layer-row ${r.id === activeId ? 'active' : ''} ${r.visible ? '' : 'off'}" data-route="${r.id}" title="Klicken, um das Profil dieser Route anzuzeigen · Doppelklick auf den Namen zum Umbenennen">
      <button class="icon-button" data-layer="route-visible" title="${r.visible ? 'Ausblenden' : 'Einblenden'}">${r.visible ? ICON_EYE : ICON_EYE_OFF}</button>
      <span class="dot" style="background:${r.color}"></span><span class="layer-name">${escapeHtml(r.name)}</span>
    </div>`).join('') || '<div class="layer-empty">Noch keine Routen.</div>';
  const areas = areaTool.areas;
  const areaRows = areas.map((a) => `
    <div class="layer-row ${a.id === areaTool.selectedId ? 'active' : ''} ${a.visible ? '' : 'off'}" data-area-layer="${a.id}" title="Klicken, um die Fläche auszuwählen · Doppelklick auf den Namen zum Umbenennen">
      <button class="icon-button" data-layer="area-visible" title="${a.visible ? 'Ausblenden' : 'Einblenden'}">${a.visible ? ICON_EYE : ICON_EYE_OFF}</button>
      <span class="dot" style="background:${a.color}"></span><span class="layer-name">${escapeHtml(a.name)}</span><span class="layer-value">${areaTool.volumeText(a)}</span>
    </div>`).join('') || '<div class="layer-empty">Noch keine Flächen. Unter „05 · Volumen“ zeichnen.</div>';
  const anyArea = areas.some((a) => a.visible);
  const dims = route?.dimensions ?? [];
  const anyVisible = dims.some((d) => !d.hidden);
  const dimRows = dims.map((d) => {
    const kinds = d.kind === 'height' ? ['height'] : DIMENSION_KINDS.filter((k) => k !== 'height');
    return `
    <div class="layer-row dim ${d.id === selectedDim ? 'selected' : ''} ${d.hidden || !dimensionShown(d) ? 'off' : ''}" data-dim="${d.id}" title="${dimensionShown(d) ? 'Klicken, um im Profil auszuwählen und zu bearbeiten' : `Eingetragen bei ${blendLabel(dimensionBlend(d))}, nur dort sichtbar. Klicken stellt den Regler darauf.`}">
      <button class="icon-button" data-layer="dim-visible" title="${d.hidden ? 'Einblenden' : 'Ausblenden'}">${d.hidden ? ICON_EYE_OFF : ICON_EYE}</button>
      <span class="dim-icon">${DIM_ICONS[d.kind]}</span><span class="layer-name">${dimensionText(d, zero)}${comparison || dimensionBlend(d) > 0 ? `<span class="dim-blend">${blendLabel(dimensionBlend(d))}</span>` : ''}</span>
      <select data-layer="dim-kind" ${kinds.length === 1 ? 'disabled' : ''}>${kinds.map((k) => `<option value="${k}" ${k === d.kind ? 'selected' : ''}>${KIND_LABELS[k as keyof typeof KIND_LABELS]}</option>`).join('')}</select>
      <button class="icon-button" data-layer="dim-delete" title="Löschen">${ICON_TRASH}</button>
    </div>`;
  }).join('') || '<div class="layer-empty">Keine Bemaßungen. Im Profil mit ⟷ Bemaßen anlegen.</div>';
  const section = (id: string, title: string, extra: string, content: string) => `
    <div class="layers-section ${collapsedLayers.has(id) ? 'collapsed' : ''}">
      <div class="layers-title" data-layer-section="${id}" role="button" tabindex="0" aria-expanded="${!collapsedLayers.has(id)}"><span><span class="chevron">▾</span> ${title}</span>${extra}</div>
      <div class="layers-content">${content}</div>
    </div>`;
  layersBody.innerHTML =
    section('routes', `Routen <span class="count">${routes.length}</span>`, '', routeRows) +
    section('areas', `Flächen <span class="count">${areas.length}</span>`,
      areas.length ? `<button class="icon-button" data-layer="areas-all" title="${anyArea ? 'Alle ausblenden' : 'Alle einblenden'}">${anyArea ? ICON_EYE : ICON_EYE_OFF}</button>` : '', areaRows) +
    section('display', 'Anzeige', '', `
      <label class="layer-check"><input type="checkbox" data-layer="points" ${showPoints ? 'checked' : ''}> Routenpunkte</label>
      <label class="layer-check"><input type="checkbox" data-layer="cursor" ${showCursorMarker ? 'checked' : ''}> Positionsmarker aus dem Profil</label>
      <label class="layer-check"><input type="checkbox" data-layer="area-labels" ${areaTool.showLabels ? 'checked' : ''}> Volumen-Beschriftung der Flächen</label>
      <label class="layer-check"><input type="checkbox" data-layer="area-base" ${areaTool.showBase ? 'checked' : ''}> Basis der gewählten Fläche</label>
      <label class="layer-check"><input type="checkbox" data-layer="rider" ${showRider ? 'checked' : ''}> Fahrer-Silhouette im Profil (1,80 m)</label>`) +
    section('dims', `Bemaßungen <span class="count">${dims.length}</span>${route ? ` · ${escapeHtml(route.name)}` : ''}`,
      dims.length ? `<button class="icon-button" data-layer="dims-all" title="${anyVisible ? 'Alle ausblenden' : 'Alle einblenden'}">${anyVisible ? ICON_EYE : ICON_EYE_OFF}</button>` : '', dimRows);
}

const collapsedLayers = new Set<string>();
try { (JSON.parse(localStorage.getItem('track-profile-layers') ?? '[]') as string[]).forEach((id) => collapsedLayers.add(id)); } catch { /* storage unavailable */ }
function toggleLayerSection(id: string): void {
  if (collapsedLayers.has(id)) collapsedLayers.delete(id); else collapsedLayers.add(id);
  try { localStorage.setItem('track-profile-layers', JSON.stringify([...collapsedLayers])); } catch { /* storage unavailable */ }
  renderLayers();
}

function setDimensions(change: (dims: Dimension[]) => Dimension[]): void {
  const route = activeRoute();
  if (!route) return;
  remember();
  route.dimensions = change(route.dimensions);
  updateUI();
}

layersBody.addEventListener('click', (event) => {
  const target = event.target as HTMLElement;
  const nameEl = target.closest<HTMLElement>('.layer-name');
  if (event.detail === 2 && nameEl) { startRename(nameEl); return; }
  const action = target.closest<HTMLElement>('[data-layer]')?.dataset.layer;
  const routeId = target.closest<HTMLElement>('[data-route]')?.dataset.route;
  const dimId = target.closest<HTMLElement>('[data-dim]')?.dataset.dim;
  const areaId = target.closest<HTMLElement>('[data-area-layer]')?.dataset.areaLayer;
  const sectionId = target.closest<HTMLElement>('[data-layer-section]')?.dataset.layerSection;
  try {
    if (sectionId && !action) {
      toggleLayerSection(sectionId);
    } else if (action === 'route-visible' && routeId) {
      const route = routes.find((r) => r.id === routeId);
      if (route) { route.visible = !route.visible; if (!route.visible && route.id === activeId) selectedPoint = null; refreshAll(); }
    } else if (routeId && !action) {
      setActive(routeId);
    } else if (action === 'areas-all') {
      areaTool.setVisible(!areaTool.areas.some((a) => a.visible));
    } else if (action === 'area-visible' && areaId) {
      const area = areaTool.areas.find((a) => a.id === areaId);
      if (area) areaTool.setVisible(!area.visible, areaId);
    } else if (areaId && !action) {
      areaTool.select(areaId);
    } else if (action === 'dims-all') {
      const route = activeRoute();
      const hide = !!route?.dimensions.some((d) => !d.hidden);
      setDimensions((dims) => dims.map((d) => ({ ...d, hidden: hide })));
    } else if (action === 'dim-visible' && dimId) {
      setDimensions((dims) => dims.map((d) => d.id === dimId ? { ...d, hidden: !d.hidden } : d));
    } else if (action === 'dim-delete' && dimId) {
      setDimensions((dims) => dims.filter((d) => d.id !== dimId));
    } else if (dimId && !action) {
      const dim = activeRoute()?.dimensions.find((d) => d.id === dimId);
      if (dim && !dimensionShown(dim)) {
        if (!comparison) { setStatus(`Diese Bemaßung wurde bei ${blendLabel(dimensionBlend(dim))} zwischen Original und Bearbeitung eingetragen. Lade die bearbeitete Version, um sie zu sehen.`, 'warn'); return; }
        setBlend(dimensionBlend(dim));
      }
      if (dim?.hidden) setDimensions((dims) => dims.map((d) => d.id === dimId ? { ...d, hidden: false } : d));
      lastFocus = 'chart';
      chart.selectDimension(dimId);
      updateUI();
    }
  } catch (error) { report(error); }
});
/**
 * Rename a route or area in place (double-click on its name). Triggered from the second click rather than
 * 'dblclick', because the first click may re-render the panel (activating the route) and replace the element.
 */
function startRename(nameEl: HTMLElement): void {
  const row = nameEl.closest<HTMLElement>('[data-route], [data-area-layer]');
  if (!row) return;
  const route = routes.find((r) => r.id === row.dataset.route);
  const area = areaTool.areas.find((a) => a.id === row.dataset.areaLayer);
  const item = route ?? area;
  if (!item) return;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'layer-rename';
  input.value = item.name;
  input.spellcheck = false;
  input.setAttribute('aria-label', route ? 'Routenname' : 'Flächenname');
  nameEl.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const finish = (save: boolean) => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    if (save && name && name !== item.name) {
      remember();
      item.name = name.slice(0, 200);
    }
    input.blur();
    if (route) { renderRouteList(); updateUI(); } else areaTool.refresh();
    renderLayers();
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') finish(true);
    else if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('click', (e) => e.stopPropagation());
}
layersBody.addEventListener('keydown', (event) => {
  const id = (event.target as HTMLElement).dataset.layerSection;
  if (id && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); toggleLayerSection(id); }
});
layersBody.addEventListener('change', (event) => {
  const target = event.target as HTMLInputElement | HTMLSelectElement;
  const action = target.dataset.layer;
  if (action === 'points') { showPoints = (target as HTMLInputElement).checked; if (!showPoints) { selectedPoint = null; hoverPoint = null; } refreshAll(false); }
  else if (action === 'cursor') { showCursorMarker = (target as HTMLInputElement).checked; if (!showCursorMarker) hoverMarker.visible = false; }
  else if (action === 'rider') { showRider = (target as HTMLInputElement).checked; updateUI(); }
  else if (action === 'area-base') { areaTool.showBase = (target as HTMLInputElement).checked; areaTool.refresh(false); }
  else if (action === 'area-labels') { areaTool.showLabels = (target as HTMLInputElement).checked; areaTool.refresh(false); }
  else if (action === 'dim-kind') {
    const dimId = target.closest<HTMLElement>('[data-dim]')?.dataset.dim;
    target.blur();
    if (dimId) chart.changeKind(dimId, target.value as DimensionKind);
    updateUI();
  }
});
element<HTMLButtonElement>('layers-toggle').addEventListener('click', () => {
  const layers = element<HTMLDivElement>('layers');
  const collapsed = layers.classList.toggle('collapsed');
  element<HTMLButtonElement>('layers-toggle').setAttribute('aria-expanded', String(!collapsed));
});

function setActive(id: string | null, refresh = true): void {
  if (activeId === id) return;
  activeId = id;
  selectedPoint = null;
  hoverPoint = null;
  selectionMode = 'none';
  chart.cancel();
  chart.resetView();
  if (refresh) refreshAll();
}

function updateHelp(): void {
  element<HTMLElement>('viewport-help').textContent = areaTool.drawing
    ? `${areaTool.drawingHole ? 'Aussparung zeichnen' : 'Fläche zeichnen'} · Klick setzt Eckpunkt · Doppelklick, Enter oder Klick auf ersten Punkt schließt · Rechtsklick auf Punkt löscht ihn · Rücktaste entfernt letzten Punkt · Esc bricht ab`
    : mode === 'draw'
    ? 'Zeichnen · Klick setzt Punkt · Klick auf Linie fügt ein · Punkt ziehen verschiebt · Entf oder Rechtsklick auf Punkt löscht · ziehen dreht · Rechtsklick + ziehen verschiebt · Mausrad zoomt'
    : 'Navigieren · ziehen dreht · Rechtsklick + ziehen verschiebt · Mausrad zoomt zum Mauszeiger';
  element<HTMLElement>('chart-help').textContent = selectionMode !== 'none' ? 'Einen Punkt im Profil anklicken'
    : dimensionTool && chart.dimensionKind === 'height' ? 'Höhenkote: Punkt anklicken, dann Beschriftung platzieren · Alt: ohne Einrasten · Esc bricht ab · D beendet'
    : dimensionTool && chart.dimensionKind === 'angle' ? 'Winkel: zwei Punkte auf der Rampe anklicken (z. B. kurz vor der Kante und die Kante), dann den Bogen platzieren · der Bogen sitzt am näheren Punkt · Alt: ohne Einrasten · Esc bricht ab · D beendet'
    : dimensionTool ? 'Start, Ende, dann Maßlinie anklicken · Shift: waagerecht/senkrecht · Alt: ohne Einrasten · Esc bricht ab · D beendet'
    : 'Mausrad zoomt zum Mauszeiger · ziehen verschiebt · Bemaßung anklicken zum Verschieben · Rechtsklick zum Bearbeiten';
}

/** Keep dimensions on the same places of the terrain when the route's samples change. */
function syncDimensions(route: Route, samples: Sample[], preview: boolean): void {
  const key = `${route.rev}|${spacing}|${preview}|${comparisonToken}|${!!comparison}`;
  if (route.anchorKey === key || samples.length < 2) return;
  route.anchorKey = key;
  // Each dimension follows the terrain as it was at its own blend, so its values do not change with the slider.
  route.dimensions = route.dimensions.map((d) => {
    const own = routeData(route, preview, dimensionBlend(d)).samples;
    if (own.length < 2) return d;
    return d.anchors ? reanchorDimension(own, d) : anchorDimension(own, d);
  });
}

function updateUI(): void {
  const route = activeRoute();
  let samples: Sample[] = [];
  if (scan && route) {
    samples = routeData(route, !!drag?.moved).samples;
    syncDimensions(route, samples, !!drag?.moved);
  }
  const valid = samples.filter((s): s is Sample & { height: number } => s.height !== null);
  element<HTMLButtonElement>('draw').disabled = !scan;
  element<HTMLButtonElement>('add-route').disabled = !scan;
  element<HTMLButtonElement>('top-view-setup').disabled = !scan;
  element<HTMLElement>('compare').hidden = !scan;
  element<HTMLButtonElement>('replace-scan').disabled = !scan;
  element<HTMLButtonElement>('undo').disabled = !history.length;
  element<HTMLButtonElement>('remove').disabled = !route?.points.length;
  element<HTMLButtonElement>('clear').disabled = !route?.points.length;
  element<HTMLButtonElement>('pick-zero').disabled = !valid.length;
  element<HTMLButtonElement>('measure').disabled = !valid.length;
  element<HTMLButtonElement>('clear-measure').disabled = !route?.selected.length;
  element<HTMLButtonElement>('pick-zero').classList.toggle('active', selectionMode === 'zero');
  element<HTMLButtonElement>('measure').classList.toggle('active', selectionMode === 'measure');
  element<HTMLButtonElement>('navigate').classList.toggle('active', mode === 'navigate');
  element<HTMLButtonElement>('draw').classList.toggle('active', mode === 'draw');
  element<HTMLButtonElement>('dim-tool').disabled = !valid.length;
  element<HTMLButtonElement>('dim-tool').classList.toggle('active', dimensionTool && selectionMode === 'none');
  element<HTMLButtonElement>('dim-delete').disabled = !chart.selectedDimension();
  element<HTMLButtonElement>('save-project').disabled = !scan;
  element<HTMLButtonElement>('export').disabled = !valid.length;
  element<HTMLButtonElement>('blueprint').disabled = !valid.length;
  element<HTMLButtonElement>('route-loop').disabled = !route || route.points.length < 3;
  element<HTMLButtonElement>('route-loop').classList.toggle('active', !!route?.closed);
  element<HTMLButtonElement>('route-reverse').disabled = !route || route.points.length < 2;
  element<HTMLButtonElement>('pick-finish').disabled = !valid.length;
  element<HTMLButtonElement>('pick-finish').classList.toggle('active', selectionMode === 'finish');
  dimKind.value = chart.dimensionKind;
  element<HTMLDivElement>('chart-empty').style.display = samples.length ? 'none' : 'grid';
  const chip = element<HTMLElement>('profile-route');
  chip.textContent = route ? route.name : '';
  chip.style.setProperty('--chip', route?.color ?? 'transparent');
  chip.hidden = !route;
  element<HTMLElement>('profile-length').innerHTML = `Distanz <strong>${samples.length ? formatMetres(samples[samples.length - 1].distance) : '—'}</strong>`;
  let min = Infinity; let max = -Infinity;
  valid.forEach((s) => { min = Math.min(min, s.height - zero); max = Math.max(max, s.height - zero); });
  element<HTMLElement>('profile-range').innerHTML = `Höhenbereich <strong>${valid.length ? `${num(min)} bis ${num(max)} m` : '—'}</strong>`;
  const selected = route?.selected ?? [];
  const value = selected.length === 2 ? measure(samples, selected[0], selected[1]) : null;
  element<HTMLElement>('measurement').textContent = selected.length < 2 ? (selected.length ? 'Punkt A gewählt, jetzt Punkt B wählen.' : 'Keine Punkte gewählt.') :
    value ? `A → B (entlang der Route): ${num(value.horizontal)} m horizontal · ${value.height >= 0 ? '+' : ''}${num(value.height)} m Höhe · ${num(value.surface)} m Oberfläche · ${value.gradient === null ? 'Steigung nicht definiert' : num(value.gradient, 1) + ' % Steigung'}` :
    'Messung nicht möglich: Die Auswahl überquert eine Lücke im Scan.';
  for (const r of routes) {
    const meta = routeList.querySelector<HTMLElement>(`[data-meta="${r.id}"]`);
    if (meta && !(r.id === activeId && drag?.moved)) meta.textContent = routeMeta(r);
  }
  chart.setTool(selectionMode !== 'none' ? 'pick' : dimensionTool ? 'dimension' : 'pan');
  chart.setState({ samples, zero, selected, dimensions: route?.dimensions ?? [], color: route?.color ?? '#166a82', showRider, showDimension: dimensionShown });
  dimKind.value = chart.dimensionKind;
  renderLayers();
  updateBlendTicks();
  updateHelp();
  areaTool.syncZero();
}

function updateStatus(): void {
  const route = activeRoute();
  if (!scan) return;
  if (!route) { setStatus(`${scan.filename} geladen. Lege eine Route an, um zu zeichnen.`); return; }
  const data = routeData(route);
  const gaps = data.samples.filter((s) => s.height === null).length;
  const warnings: string[] = [];
  if (gaps) warnings.push(`${gaps} Abtastpunkte haben keine Oberfläche, das Profil hat Lücken.`);
  if (data.limited) warnings.push(`Maximale Punktzahl erreicht, tatsächlicher Abstand ${num(data.effectiveSpacing)} m.`);
  setStatus(warnings.length ? warnings.join(' ') : `${scan.filename} geladen. ${data.samples.length ? `„${route.name}“ wird etwa alle ${num(data.effectiveSpacing)} m abgetastet.` : `Klicke auf den Scan, um „${route.name}“ zu zeichnen.`}`, warnings.length ? 'warn' : 'normal');
}

/** Rebuild everything derived from the route state. */
function refreshAll(list = true): void {
  if (selectedPoint !== null && selectedPoint >= (activeRoute()?.points.length ?? 0)) selectedPoint = null;
  if (scan) refreshGraphics();
  if (list) renderRouteList();
  updateUI();
  if (!drag?.moved) updateStatus();
}

// ---------------------------------------------------------------- 3D interaction

function frameScan(bounds: THREE.Box3): void {
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());
  const distance = Math.max(size.x, size.z, size.y, 1) * 1.4;
  controls.target.copy(center);
  camera.position.set(center.x, center.y + distance, center.z + distance * 0.001);
  camera.near = Math.max(distance / 100000, 0.001);
  camera.far = distance * 20;
  camera.updateProjectionMatrix();
  controls.update();
}

type CameraView = 'top' | 'front' | 'back' | 'left' | 'right' | 'iso' | 'route';
const VIEW_DIRECTIONS: Record<Exclude<CameraView, 'route'>, [number, number, number]> = {
  top: [0, 1, 0.0005], front: [0, 0, 1], back: [0, 0, -1], left: [-1, 0, 0], right: [1, 0, 0], iso: [1, 0.85, 1],
};

/** Keyboard shortcuts for the views (number-pad layout as in common 3D tools). */
const VIEW_KEYS: Record<string, CameraView> = { '7': 'top', '1': 'front', '9': 'back', '4': 'left', '3': 'right', '5': 'iso', f: 'route' };

/** Jump the 3D camera to a standard view of the scan, or frame the active route from the current direction. */
function setCameraView(view: CameraView): void {
  if (!scan) return;
  let box = scan.bounds.clone();
  let dir: THREE.Vector3;
  if (view === 'route') {
    const route = activeRoute();
    const routeBox = new THREE.Box3();
    if (route) for (const s of routeData(route).samples) if (s.height !== null) routeBox.expandByPoint(new THREE.Vector3(s.x, s.height, s.z));
    if (!routeBox.isEmpty()) box = routeBox.expandByScalar(Math.max(routeBox.getSize(new THREE.Vector3()).length() * 0.08, 1));
    dir = camera.position.clone().sub(controls.target).normalize();
  } else {
    dir = new THREE.Vector3(...VIEW_DIRECTIONS[view]).normalize();
  }
  const center = box.getCenter(new THREE.Vector3());
  // Distance at which every corner of the box fits in the view.
  camera.up.set(0, 1, 0);
  camera.position.copy(center).add(dir);
  camera.lookAt(center);
  const inverse = camera.quaternion.clone().invert();
  const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const tanH = tanV * camera.aspect;
  let distance = 1;
  for (let i = 0; i < 8; i++) {
    const corner = new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
    const v = corner.sub(center).applyQuaternion(inverse);
    distance = Math.max(distance, Math.abs(v.x) / tanH + v.z, Math.abs(v.y) / tanV + v.z);
  }
  distance *= 1.04;
  camera.position.copy(center).addScaledVector(dir, distance);
  camera.far = Math.max(camera.far, distance * 20);
  camera.updateProjectionMatrix();
  controls.target.copy(center);
  controls.update();
}

element<HTMLDivElement>('view-buttons').addEventListener('click', (event) => {
  const view = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-view]')?.dataset.view as CameraView | undefined;
  if (view) setCameraView(view);
});

function setRay(clientX: number, clientY: number, cam: THREE.Camera = camera): void {
  const rect = renderer.domElement.getBoundingClientRect();
  raycaster.setFromCamera(new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1), cam);
}
function pickGround(clientX: number, clientY: number): Point2 | null {
  if (!scan) return null;
  setRay(clientX, clientY);
  const hit = raycaster.intersectObject(scan.root, true)[0];
  if (!hit) return null;
  if (!comparison || currentBlend() <= 0) return { x: hit.point.x, z: hit.point.z };
  // The visible surface is morphed; follow the view ray from the original hit to where it meets the blended terrain.
  const ray = raycaster.ray;
  let point = hit.point.clone();
  if (Math.abs(ray.direction.y) > 0.05) {
    for (let i = 0; i < 8; i++) {
      const height = surfaceHeight(point.x, point.z);
      if (height === null) break;
      const s = (height - ray.origin.y) / ray.direction.y;
      if (s <= 0) break;
      const next = ray.at(s, new THREE.Vector3());
      const moved = next.distanceTo(point);
      point = next;
      if (moved < 1e-3) break;
    }
  }
  return { x: point.x, z: point.z };
}
function toScreen(x: number, y: number, z: number): { x: number; y: number; behind: boolean } {
  const rect = renderer.domElement.getBoundingClientRect();
  const p = new THREE.Vector3(x, y, z).project(camera);
  return { x: rect.left + (p.x + 1) * rect.width / 2, y: rect.top + (1 - p.y) * rect.height / 2, behind: p.z > 1 };
}
/** Nearest control point of the active route within the hit radius (pixels). */
function pickControl(clientX: number, clientY: number, radius = 15): number | null {
  const route = activeRoute();
  if (!scan || !route || !route.visible || !pointsVisible()) return null;
  const heights = routeData(route, true).heights;
  let nearest: number | null = null;
  let best = radius;
  route.points.forEach((point, index) => {
    const height = heights[index];
    if (height === null || height === undefined) return;
    const s = toScreen(point.x, height, point.z);
    if (s.behind) return;
    const distance = Math.hypot(clientX - s.x, clientY - s.y);
    if (distance < best) { nearest = index; best = distance; }
  });
  return nearest;
}
/** The visible route whose line (or width band) is under the cursor, nearest first. */
function pickRoute(clientX: number, clientY: number): Route | null {
  if (!scan) return null;
  let best: Route | null = null;
  let bestDistance = Infinity;
  for (const route of routes) {
    if (!route.visible || route.points.length < 2) continue;
    const samples = routeData(route, true).samples;
    const step = Math.max(1, Math.floor(samples.length / 2500));
    for (let i = 0; i < samples.length; i += step) {
      const sample = samples[i];
      if (sample.height === null) continue;
      const s = toScreen(sample.x, sample.height, sample.z);
      if (s.behind) continue;
      const distance = Math.hypot(clientX - s.x, clientY - s.y);
      if (distance < bestDistance) { bestDistance = distance; best = route; }
    }
  }
  if (!best) return null;
  // Hit radius: the line, or the band if the route has a width.
  let radius = 10;
  if (best.width > 0) {
    const target = best.points[0];
    const h = routeData(best, true).heights[0] ?? 0;
    const a = toScreen(target.x, h, target.z);
    const b = toScreen(target.x + best.width / 2, h, target.z);
    radius = Math.max(radius, Math.hypot(a.x - b.x, a.y - b.y));
  }
  return bestDistance <= radius ? best : null;
}

/** If the cursor is on the active route's line, the index to insert a new point at. */
function lineInsertIndex(clientX: number, clientY: number): number | null {
  const route = activeRoute();
  if (!scan || !route || route.points.length < 2) return null;
  const samples = routeData(route).samples;
  let best = 9;
  let bestSample: Sample | null = null;
  for (const sample of samples) {
    if (sample.height === null) continue;
    const s = toScreen(sample.x, sample.height, sample.z);
    if (s.behind) continue;
    const distance = Math.hypot(clientX - s.x, clientY - s.y);
    if (distance < best) { best = distance; bestSample = sample; }
  }
  if (!bestSample) return null;
  const total = samples[samples.length - 1].distance;
  if (!route.closed && (bestSample.distance < 1e-6 || bestSample.distance > total - 1e-6)) return null;
  const closed = !!route.closed && route.points.length > 2;
  const controlDistances = controlPointDistances(route.points, closed);
  const scale = total / ((closed ? curveLength(route.points, true) : controlDistances[controlDistances.length - 1]) || 1);
  // On a loop the profile begins at the finish line; control point distances count from the first point.
  const along = closed ? (bestSample.distance + loopStart(route)) % total : bestSample.distance;
  return insertionIndex(controlDistances.map((d) => d * scale), along, closed);
}

let drag: { index: number; startX: number; startY: number; x: number; y: number; moved: boolean } | null = null;
let press: { x: number; y: number } | null = null;
/** Right button press on the 3D view: a right-click without moving on a route point deletes it. */
let rightPress: { x: number; y: number } | null = null;
/** Last left click while drawing an area, to recognise a double click. */
let lastAreaClick: { t: number; x: number; y: number } | null = null;
let dragFrame = 0;

function applyDrag(final: boolean): void {
  dragFrame = 0;
  const route = activeRoute();
  if (!drag || !route) return;
  const point = pickGround(drag.x, drag.y);
  if (point) {
    route.points[drag.index] = point;
    route.selected = [];
    bump(route);
  }
  if (final) drag = null;
  try { refreshAll(false); } catch (error) { report(error); }
}

// Capture phase: runs before OrbitControls so grabbing a point never starts an orbit.
viewport.addEventListener('pointerdown', (event) => {
  if (event.target !== renderer.domElement) return;
  lastFocus = '3d';
  (document.activeElement as HTMLElement | null)?.blur?.();
  press = event.button === 0 ? { x: event.clientX, y: event.clientY } : null;
  rightPress = event.button === 2 ? { x: event.clientX, y: event.clientY } : null;
  if (event.button !== 0 || !scan || areaTool.drawing) return;
  // Corners of the selected volume area can be dragged in either mode.
  if (areaTool.pointerDown(event)) {
    controls.enabled = false;
    renderer.domElement.setPointerCapture(event.pointerId);
    renderer.domElement.style.cursor = 'grabbing';
    return;
  }
  if (mode !== 'draw' && !routeRevealed) return;
  const index = pickControl(event.clientX, event.clientY);
  if (index === null) return;
  // Clicking a point of a route shown in navigate mode switches to draw mode, so it can be edited right away.
  if (mode !== 'draw') { mode = 'draw'; updateUI(); }
  controls.enabled = false;
  drag = { index, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, moved: false };
  selectedPoint = index;
  updateMarkerStyles();
  renderer.domElement.setPointerCapture(event.pointerId);
  renderer.domElement.style.cursor = 'grabbing';
}, { capture: true });

window.addEventListener('pointermove', (event) => {
  if (!drag && (event.target === renderer.domElement || areaTool.dragging) && areaTool.pointerMove(event)) return;
  if (drag) {
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (!drag.moved) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 3) return;
      remember();
      drag.moved = true;
    }
    if (!dragFrame) dragFrame = requestAnimationFrame(() => applyDrag(false));
    return;
  }
  if (event.target !== renderer.domElement || event.buttons !== 0) return;
  const next = mode === 'draw' || routeRevealed ? pickControl(event.clientX, event.clientY) : null;
  if (next !== hoverPoint) { hoverPoint = next; updateMarkerStyles(); }
  renderer.domElement.style.cursor = areaTool.drawing ? 'crosshair' : areaTool.hovering ? 'grab'
    : mode !== 'draw' ? (next !== null ? 'pointer' : 'grab') : next !== null ? 'grab' : 'crosshair';
});

window.addEventListener('pointerup', (event) => {
  if (areaTool.dragging) {
    controls.enabled = true;
    areaTool.endDrag();
    press = null;
    renderer.domElement.style.cursor = 'grab';
    return;
  }
  if (drag) {
    controls.enabled = true;
    if (dragFrame) cancelAnimationFrame(dragFrame);
    if (drag.moved) applyDrag(true);
    drag = null;
    press = null;
    renderer.domElement.style.cursor = 'grab';
    return;
  }
  const right = rightPress;
  rightPress = null;
  if (right && event.button === 2 && scan && Math.hypot(event.clientX - right.x, event.clientY - right.y) < 5) {
    if (areaTool.rightClick(event.clientX, event.clientY)) return;
    const index = pickControl(event.clientX, event.clientY);
    if (index !== null) {
      selectedPoint = index;
      try { removeSelectedPoint(); } catch (error) { report(error); }
    }
    return;
  }
  const start = press;
  press = null;
  if (!start || event.button !== 0 || event.target !== renderer.domElement || !scan) return;
  if (Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 5) return;
  if (areaTool.drawing) {
    // Pointer events carry no click count, so detect a double click here.
    const now = performance.now();
    const double = !!lastAreaClick && now - lastAreaClick.t < 450 && Math.hypot(event.clientX - lastAreaClick.x, event.clientY - lastAreaClick.y) < 8;
    lastAreaClick = double ? null : { t: now, x: event.clientX, y: event.clientY };
    areaTool.click(event.clientX, event.clientY, double ? 2 : 1);
    return;
  }
  if (mode === 'navigate') {
    // Click on a route shows its points (and makes it active); click elsewhere hides them.
    // Without a route, a click inside a volume area selects it.
    const route = pickRoute(event.clientX, event.clientY);
    if (route) setActive(route.id, false);
    routeRevealed = !!route;
    if (!route) selectedPoint = null;
    if (route) areaTool.select(null); else areaTool.selectAt(event.clientX, event.clientY);
    try { refreshAll(); } catch (error) { report(error); }
    return;
  }
  try { addPointAt(event.clientX, event.clientY); } catch (error) { report(error); }
});

function addPointAt(clientX: number, clientY: number): void {
  let route = activeRoute();
  if (!route) {
    remember();
    route = createRoute();
    routes.push(route);
    activeId = route.id;
  }
  if (!route.visible) { setStatus(`„${route.name}“ ist ausgeblendet. Blende sie ein, um ihre Punkte zu bearbeiten.`, 'warn'); return; }
  const point = pickGround(clientX, clientY);
  if (!point) { setStatus('Klicke auf einen sichtbaren Teil des Scans, um einen Punkt zu setzen.', 'warn'); return; }
  const insertAt = lineInsertIndex(clientX, clientY);
  const target = route;
  editPoints(target, () => {
    if (insertAt !== null) { target.points.splice(insertAt, 0, point); selectedPoint = insertAt; }
    else { target.points.push(point); selectedPoint = target.points.length - 1; }
  });
  refreshAll();
}

function removeSelectedPoint(): void {
  const route = activeRoute();
  if (!route || !route.points.length) return;
  const index = selectedPoint ?? route.points.length - 1;
  editPoints(route, () => route.points.splice(index, 1));
  selectedPoint = route.points.length ? Math.min(index, route.points.length - 1) : null;
  refreshAll();
}

// ---------------------------------------------------------------- chart interaction

element<HTMLCanvasElement>('chart').addEventListener('pointerdown', () => { lastFocus = 'chart'; (document.activeElement as HTMLElement | null)?.blur?.(); });

chart.onHover = (index) => {
  const info = element<HTMLElement>('hover-info');
  const route = activeRoute();
  const samples = route && scan ? routeData(route, true).samples : [];
  if (index === null || !samples[index] || samples[index].height === null) {
    hoverMarker.visible = false;
    info.textContent = index === null ? 'Mit der Maus über das Profil fahren, um Werte abzulesen' : 'An dieser Stelle gibt es keine Scan-Oberfläche';
    return;
  }
  const sample = samples[index];
  hoverMarker.position.set(sample.x, sample.height!, sample.z);
  hoverMarker.visible = showCursorMarker;
  info.textContent = `${num(sample.distance)} m entlang der Route · ${num(sample.height! - zero)} m relative Höhe`;
};
chart.onSelect = (index) => {
  const route = activeRoute();
  if (!route) return;
  const samples = routeData(route).samples;
  if (selectionMode === 'zero') {
    zero = samples[index].height!;
    zeroInput.value = zero.toFixed(3);
    selectionMode = 'none';
  } else if (selectionMode === 'finish') {
    setFinish(route, samples[index].distance);
    selectionMode = 'none';
  } else if (selectionMode === 'measure') {
    if (route.selected.length === 2) route.selected = [];
    route.selected.push(index);
    if (route.selected.length === 2) selectionMode = 'none';
  }
  updateUI();
};
chart.onEditStart = () => remember();
chart.onDimensionsChange = (dimensions) => {
  const route = activeRoute();
  if (route && scan) {
    // Re-anchor only the dimensions that were drawn or edited.
    const samples = routeData(route, !!drag?.moved).samples;
    const previous = new Set(route.dimensions);
    // New dimensions belong to the terrain state they are drawn on.
    route.dimensions = dimensions.map((d) => previous.has(d) && d.anchors ? d
      : anchorDimension(samples, { ...d, blend: d.blend ?? (currentBlend() || undefined) }));
  }
  updateUI();
};
chart.onDimensionSelect = () => updateUI();

// Right-click menu for dimensions in the profile.
const dimMenu = document.createElement('div');
dimMenu.className = 'context-menu';
dimMenu.hidden = true;
dimMenu.setAttribute('role', 'menu');
document.body.append(dimMenu);
let menuDimId: string | null = null;

function closeDimMenu(): void {
  dimMenu.hidden = true;
  menuDimId = null;
}

chart.onContextMenu = (dim, clientX, clientY) => {
  lastFocus = 'chart';
  menuDimId = dim.id;
  const kinds = dim.kind === 'height' ? [] : DIMENSION_KINDS.filter((k) => k !== 'height');
  dimMenu.innerHTML = `
    <div class="menu-title">${DIM_ICONS[dim.kind]} ${dimensionText(dim, zero)}</div>
    ${kinds.map((k) => `<button role="menuitemradio" aria-checked="${k === dim.kind}" data-kind="${k}"><span class="check">${k === dim.kind ? '✓' : ''}</span>${KIND_LABELS[k]}</button>`).join('')}
    ${kinds.length ? '<div class="menu-sep"></div>' : ''}
    <button role="menuitem" data-menu="hide"><span class="check"></span>Ausblenden</button>
    <button role="menuitem" data-menu="delete" class="danger"><span class="check"></span>Löschen</button>`;
  dimMenu.hidden = false;
  const rect = dimMenu.getBoundingClientRect();
  dimMenu.style.left = `${Math.min(clientX, window.innerWidth - rect.width - 8)}px`;
  dimMenu.style.top = `${Math.min(clientY, window.innerHeight - rect.height - 8)}px`;
};
dimMenu.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
  const id = menuDimId;
  if (!button || !id) return;
  closeDimMenu();
  if (button.dataset.kind) { chart.changeKind(id, button.dataset.kind as DimensionKind); updateUI(); }
  else if (button.dataset.menu === 'hide') setDimensions((dims) => dims.map((d) => d.id === id ? { ...d, hidden: true } : d));
  else if (button.dataset.menu === 'delete') setDimensions((dims) => dims.filter((d) => d.id !== id));
});
dimMenu.addEventListener('contextmenu', (event) => event.preventDefault());
window.addEventListener('pointerdown', (event) => { if (!dimMenu.hidden && !dimMenu.contains(event.target as Node)) closeDimMenu(); }, { capture: true });
window.addEventListener('blur', closeDimMenu);
window.addEventListener('resize', closeDimMenu);
dimKind.addEventListener('change', () => { chart.setDimensionKind(dimKind.value as DimensionKind); updateUI(); });

// ---------------------------------------------------------------- buttons & keys

function undo(): void {
  const previous = history.pop();
  if (!previous) return;
  routes = previous.routes.map((r) => ({ ...r, rev: 0 }));
  routes.forEach(bump);
  areaTool.restore(previous.areas);
  if (activeId !== previous.activeId) { activeId = previous.activeId; chart.resetView(); }
  selectedPoint = null;
  refreshAll();
}

on('navigate', () => { mode = 'navigate'; routeRevealed = false; hoverPoint = null; selectedPoint = null; refreshAll(false); });
on('draw', () => { mode = 'draw'; refreshAll(false); });
on('add-route', () => {
  remember();
  const route = createRoute();
  routes.push(route);
  setActive(route.id, false);
  mode = 'draw';
  refreshAll();
  routeList.querySelector<HTMLInputElement>(`[data-id="${route.id}"] .route-name`)?.select();
});
on('undo', undo);
on('remove', removeSelectedPoint);
on('clear', () => { const route = activeRoute(); if (route?.points.length) { editPoints(route, () => { route.points = []; }); selectedPoint = null; refreshAll(); } });
on('pick-finish', () => { selectionMode = selectionMode === 'finish' ? 'none' : 'finish'; updateUI(); });
on('route-loop', () => { const route = activeRoute(); if (route) setRouteClosed(route, !route.closed); });
on('route-reverse', () => { const route = activeRoute(); if (route) reverseRoute(route); });
on('pick-zero', () => { selectionMode = selectionMode === 'zero' ? 'none' : 'zero'; updateUI(); });
on('measure', () => { const route = activeRoute(); selectionMode = selectionMode === 'measure' ? 'none' : 'measure'; if (route) route.selected = []; updateUI(); });
on('clear-measure', () => { const route = activeRoute(); if (route) route.selected = []; selectionMode = 'none'; updateUI(); });
on('dim-tool', () => { dimensionTool = !dimensionTool; selectionMode = 'none'; updateUI(); });
on('dim-delete', () => { chart.deleteSelectedDimension(); updateUI(); });
on('fit', () => chart.resetView());

window.addEventListener('keydown', (event) => {
  const target = event.target as HTMLElement;
  if (!dimMenu.hidden && event.key === 'Escape') { closeDimMenu(); return; }
  if (exportDialog.isOpen || topViewDialog.isOpen || blueprintDialog.isOpen || target.matches('input, select, textarea')) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); undo(); return; }
  if ((areaTool.drawing || lastFocus === '3d') && areaTool.key(event)) { event.preventDefault(); return; }
  if (event.key === 'Delete' || event.key === 'Backspace') {
    if (lastFocus === 'chart') { if (chart.deleteSelectedDimension()) updateUI(); }
    else if (selectedPoint !== null) removeSelectedPoint();
    event.preventDefault();
  } else if (event.key === 'Escape') {
    if (selectionMode !== 'none') selectionMode = 'none';
    else if (!chart.cancel()) { if (dimensionTool) dimensionTool = false; else selectedPoint = null; }
    updateMarkerStyles();
    updateUI();
  } else if (!event.ctrlKey && !event.metaKey && !event.altKey && VIEW_KEYS[event.key.toLowerCase()]) {
    setCameraView(VIEW_KEYS[event.key.toLowerCase()]);
  } else if (event.key.toLowerCase() === 'd' && !event.ctrlKey && !event.metaKey && !element<HTMLButtonElement>('dim-tool').disabled) {
    dimensionTool = !dimensionTool;
    selectionMode = 'none';
    updateUI();
  }
});

zeroInput.addEventListener('change', () => {
  const value = Number(zeroInput.value);
  if (!zeroInput.value.trim() || !Number.isFinite(value)) { zeroInput.value = String(zero); setStatus('Bitte eine gültige Nullhöhe eingeben.', 'error'); return; }
  zero = value; updateUI();
});
spacingInput.addEventListener('change', () => {
  const value = Number(spacingInput.value);
  if (!spacingInput.value.trim() || !Number.isFinite(value) || value < 0.01 || value > 100) {
    spacingInput.value = String(spacing);
    setStatus('Der Abtastabstand muss zwischen 0,01 und 100 m liegen.', 'error');
    return;
  }
  spacing = value;
  routes.forEach((r) => { r.selected = []; });
  try { refreshAll(); } catch (error) { report(error); }
});

// ---------------------------------------------------------------- projects

interface ProjectRoute { name: string; color: string; visible: boolean; points: Point2[]; dimensions: Dimension[]; selected: number[]; labelAt?: number; width?: number; closed?: boolean; plan?: RoutePlan }
interface Project {
  version: 2;
  scanName: string;
  fingerprint: string;
  zero: number;
  spacing: number;
  routes: ProjectRoute[];
  areas?: AreaProject[];
  areaFactors?: EarthFactors;
  activeIndex: number;
  site?: SiteInfo;
  topView?: TopViewSetting;
  /** Edited version loaded for the before/after comparison, and the slider position. */
  comparison?: ProjectComparison;
}
interface ProjectComparison { scanName: string; fingerprint: string; blend: number }
let pendingProject: Project | null = null;
/** Comparison of the opened project that still has to be loaded. */
let pendingComparison: ProjectComparison | null = null;
/** Files of the project's comparison, read right after opening the project (while the browser still allows asking). */
let prefetchedComparison: { files: File[]; handles: FileSystemFileHandle[] } | null = null;

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
function profilePoint(value: unknown): { d: number; h: number } {
  const p = value as Record<string, unknown> | null;
  if (!p || !isNumber(p.d) || !isNumber(p.h)) throw new Error('Ungültige Bemaßung im Projekt.');
  return { d: p.d, h: p.h };
}
/** Saved dimension anchors; invalid or missing anchors are recreated from the profile positions. */
function dimensionAnchors(value: unknown): Dimension['anchors'] {
  const v = value as Record<string, unknown> | null;
  const anchor = (x: unknown): Anchor | null => {
    const p = x as Record<string, unknown> | null;
    if (!p || !isNumber(p.x) || !isNumber(p.z) || !isNumber(p.h) || !(p.dh === null || isNumber(p.dh))) return null;
    return { x: p.x, z: p.z, h: p.h, dh: p.dh as number | null };
  };
  const at = v?.at as Record<string, unknown> | undefined;
  const a = anchor(v?.a);
  const b = anchor(v?.b);
  if (!a || !b || !at || !isNumber(at.dd) || !isNumber(at.dh)) return undefined;
  return { a, b, at: { dd: at.dd, dh: at.dh } };
}

function routePoints(value: unknown): Point2[] {
  if (!Array.isArray(value) || value.length > 10000) throw new Error('Ungültige Route im Projekt.');
  return value.map((item: unknown) => {
    const point = item as Record<string, unknown> | null;
    if (!point || !isNumber(point.x) || !isNumber(point.z)) throw new Error('Ungültiger Routenpunkt im Projekt.');
    return { x: point.x, z: point.z };
  });
}
function selection(value: unknown): number[] {
  if (!Array.isArray(value) || value.length > 2 || !value.every((n) => Number.isInteger(n) && n >= 0 && n < FULL_SAMPLES)) throw new Error('Ungültige Messauswahl im Projekt.');
  return value as number[];
}

function projectFrom(value: unknown): Project {
  if (!value || typeof value !== 'object') throw new Error('Ungültige Projektdatei.');
  const p = value as Record<string, unknown>;
  if ((p.version !== 1 && p.version !== 2) || typeof p.scanName !== 'string' || typeof p.fingerprint !== 'string' ||
      !isNumber(p.zero) || !isNumber(p.spacing) || p.spacing < 0.01 || p.spacing > 100) {
    throw new Error('Ungültige oder nicht unterstützte Projektdatei.');
  }
  if (p.version === 1) {
    return {
      version: 2, scanName: p.scanName, fingerprint: p.fingerprint, zero: p.zero, spacing: p.spacing, activeIndex: 0,
      routes: [{ name: 'Route 1', color: PALETTE[0], visible: true, points: routePoints(p.points), dimensions: [], selected: selection(p.selected) }],
    };
  }
  if (!Array.isArray(p.routes) || p.routes.length > 200) throw new Error('Ungültige Routen im Projekt.');
  const projectRoutes = p.routes.map((item: unknown): ProjectRoute => {
    const r = item as Record<string, unknown> | null;
    if (!r || typeof r.name !== 'string' || typeof r.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(r.color) || typeof r.visible !== 'boolean' || !Array.isArray(r.dimensions) || r.dimensions.length > 1000) {
      throw new Error('Ungültige Route im Projekt.');
    }
    const dimensions = r.dimensions.map((value: unknown, index): Dimension => {
      const d = value as Record<string, unknown> | null;
      if (!d || !DIMENSION_KINDS.includes(d.kind as DimensionKind)) throw new Error('Ungültige Bemaßung im Projekt.');
      const a = profilePoint(d.a);
      return {
        id: `dim-${index}-${Math.random().toString(36).slice(2, 7)}`, kind: d.kind as DimensionKind,
        a, b: d.kind === 'height' ? a : profilePoint(d.b), at: profilePoint(d.at), hidden: d.hidden === true,
        anchors: dimensionAnchors(d.anchors),
        blend: isNumber(d.blend) && d.blend > 0 ? Math.min(1, d.blend) : undefined,
      };
    });
    const labelAt = isNumber(r.labelAt) ? Math.min(1, Math.max(0, r.labelAt)) : undefined;
    const width = isNumber(r.width) && r.width > 0 ? Math.min(r.width, 100) : undefined;
    return { name: r.name.slice(0, 200), color: r.color, visible: r.visible, points: routePoints(r.points), dimensions, selected: selection(r.selected), labelAt, width, closed: r.closed === true || undefined, plan: parsePlan(r.plan) };
  });
  const activeIndex = Number.isInteger(p.activeIndex) ? Math.max(0, Math.min(projectRoutes.length - 1, p.activeIndex as number)) : 0;
  const s = p.site as Record<string, unknown> | undefined;
  const savedSite = s && typeof s.name === 'string' && typeof s.scanDate === 'string' && (s.scanDate === '' || /^\d{4}-\d{2}-\d{2}$/.test(s.scanDate))
    ? { name: s.name.slice(0, 200), address: typeof s.address === 'string' ? s.address.slice(0, 300) : '', scanDate: s.scanDate, showScanDate: s.showScanDate === true } : undefined;
  const t = p.topView as Record<string, unknown> | undefined;
  const savedTopView = t && isNumber(t.x) && isNumber(t.z) && isNumber(t.height) && t.height > 0 && typeof t.shape === 'string' && t.shape in INSET_ASPECTS
    ? { x: t.x, z: t.z, height: t.height, shape: t.shape as InsetShape } : undefined;
  return { version: 2, scanName: p.scanName, fingerprint: p.fingerprint, zero: p.zero, spacing: p.spacing, routes: projectRoutes, activeIndex, site: savedSite, topView: savedTopView, areas: parseAreas(p.areas, routePoints), areaFactors: parseFactors(p.areaFactors), comparison: parseComparison(p.comparison) };
}
function parseComparison(value: unknown): ProjectComparison | undefined {
  const c = value as Record<string, unknown> | null | undefined;
  if (!c || typeof c.scanName !== 'string' || typeof c.fingerprint !== 'string' || !isNumber(c.blend)) return undefined;
  return { scanName: c.scanName.slice(0, 500), fingerprint: c.fingerprint, blend: Math.min(1, Math.max(0, c.blend)) };
}

/** Track-map settings of a route from a project file; anything invalid is left out. */
function parsePlan(value: unknown): RoutePlan | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const v = value as Record<string, unknown>;
  const plan: RoutePlan = {};
  if (v.role === 'start') plan.role = 'start';
  if (isNumber(v.finishAt) && v.finishAt >= 0) plan.finishAt = v.finishAt;
  const edge = (value: unknown) => Array.isArray(value) && value.length > 1 ? routePoints(value) : undefined;
  const e = v.edges as Record<string, unknown> | undefined;
  if (e && typeof e === 'object' && (edge(e.left) || edge(e.right))) plan.edges = { left: edge(e.left), right: edge(e.right) };
  if (Array.isArray(v.features)) {
    plan.features = v.features.slice(0, 500).flatMap((item: unknown): PlanFeature[] => {
      const f = item as Record<string, unknown> | null;
      if (!f || !FEATURE_KINDS.includes(f.kind as PlanFeature['kind']) || !isNumber(f.start) || !isNumber(f.end) || !isNumber(f.height)) return [];
      return [{
        id: typeof f.id === 'string' ? f.id.slice(0, 60) : `pf-${Math.random().toString(36).slice(2, 9)}`,
        kind: f.kind as PlanFeature['kind'], start: f.start, end: f.end, height: Math.max(0, Math.min(f.height, 50)),
        name: typeof f.name === 'string' && f.name ? f.name.slice(0, 80) : undefined,
        hidden: f.hidden === true || undefined,
        count: isNumber(f.count) && f.count >= 1 ? Math.min(Math.round(f.count), 50) : undefined,
        from: FEATURE_KINDS.includes(f.from as PlanFeature['kind']) ? f.from as PlanFeature['kind'] : undefined,
      }];
    });
  }
  return Object.keys(plan).length ? plan : undefined;
}
function applyProject(project: Project): void {
  if (!scan || !matchesScan(project.fingerprint, scan)) throw new Error(`Der Scan passt nicht zum Projekt. Wähle den originalen Scan „${project.scanName}“ und seine zugehörigen Dateien.`);
  spacing = project.spacing;
  spacingInput.value = String(spacing);
  zero = project.zero;
  zeroInput.value = String(zero);
  routeCounter = 0;
  routes = project.routes.map((r) => {
    const route = createRoute(r.name);
    Object.assign(route, { color: r.color, visible: r.visible, points: r.points, dimensions: r.dimensions, selected: [], labelAt: r.labelAt, width: r.width ?? 0, closed: r.closed, plan: r.plan });
    const samples = routeData(route).samples;
    if (r.selected.every((i) => i < samples.length && samples[i].height !== null)) route.selected = r.selected;
    return route;
  });
  activeId = routes[project.activeIndex]?.id ?? null;
  site = project.site ? { ...project.site } : { name: '', address: '', scanDate: isoDate(scan.modified) };
  topView = project.topView ? { ...project.topView } : null;
  areaTool.load(project.areas ?? [], project.areaFactors);
  history = [];
  selectedPoint = null;
  pendingProject = null;
  element<HTMLButtonElement>('cancel-project').disabled = true;
  chart.resetView();
  refreshAll();
  setStatus(`Projekt mit ${routes.length} Route${routes.length === 1 ? '' : 'n'} geöffnet. ${status.textContent}`, status.classList.contains('warn') ? 'warn' : 'normal');
  pendingComparison = project.comparison ?? null;
  if (!pendingComparison) prefetchedComparison = null;
  void restoreComparison();
}

/** Load the opened project's comparison scan by itself where the browser remembers it; otherwise ask for it. */
async function restoreComparison(): Promise<void> {
  const wanted = pendingComparison;
  if (!wanted || !scan) return;
  if (comparison?.fingerprint === wanted.fingerprint) { pendingComparison = null; setBlend(wanted.blend); return; }
  let found = prefetchedComparison;
  prefetchedComparison = null;
  if (!found) {
    const handles = await rememberedScan(wanted.fingerprint);
    const files = handles ? await readRemembered(handles) : null;
    if (handles && files) found = { files, handles };
  }
  if (found && await openComparison(found.files, found.handles)) return;
  if (pendingComparison !== wanted) return;
  setStatus(`Das Projekt enthält einen Vergleich mit „${wanted.scanName}“. Wähle die Datei über „Bearbeitete Version vergleichen…“, dann stellt sich der Regler auf ${blendLabel(wanted.blend)}.`, 'warn');
}

/** Ask for read access to the remembered comparison files while the project is being opened. */
async function prefetchComparison(project: Project): Promise<void> {
  prefetchedComparison = null;
  if (!project.comparison) return;
  const handles = await rememberedScan(project.comparison.fingerprint);
  const files = handles ? await readRemembered(handles) : null;
  if (handles && files) prefetchedComparison = { files, handles };
}

on('cancel-project', () => {
  pendingProject = null;
  pendingComparison = null;
  prefetchedComparison = null;
  element<HTMLButtonElement>('cancel-project').disabled = true;
  setStatus(scan ? `${scan.filename} bleibt geöffnet.` : 'Lade einen GLB-, glTF- oder OBJ-Scan, um zu beginnen.');
});
function currentProject(): Project | null {
  if (!scan) return null;
  return {
    version: 2, scanName: scan.filename, fingerprint: scan.fingerprint, zero, spacing, site, topView: topView ?? undefined,
    activeIndex: Math.max(0, routes.findIndex((r) => r.id === activeId)),
    areas: areaTool.areas.length ? areaTool.toProject() : undefined,
    areaFactors: areaTool.areas.length ? { ...areaTool.factors } : undefined,
    routes: routes.map((r) => ({ name: r.name, color: r.color, visible: r.visible, points: r.points, dimensions: r.dimensions, selected: r.selected, labelAt: r.labelAt, width: r.width || undefined, closed: r.closed || undefined, plan: r.plan })),
    comparison: comparison ? { scanName: comparison.filename, fingerprint: comparison.fingerprint, blend: blendValue }
      : pendingComparison ?? undefined,
  };
}
/** File name for a saved project: the facility name, or else the scan's name. */
function projectFileName(): string {
  const base = (site.name.trim() || scan?.filename.replace(/\.[^.]+$/, '') || 'track-profile').replace(/[\\/:*?"<>|]+/g, '_');
  return base + BUNDLE_EXTENSION;
}
on('save-project', () => { void saveProject(); });
async function saveProject(): Promise<void> {
  const project = currentProject();
  if (!project || !scan) return;
  const progress = showProgress('Projekt wird gespeichert');
  try {
    await progress.step('Scan wird ins Projekt gepackt', 0);
    const blob = await writeBundle({ ...project, scanModified: scan.modified }, scan.files, (f) => progress.step('Scans werden ins Projekt gepackt', f), comparison?.files ?? []);
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = projectFileName(); link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    setStatus(`Projekt mit Scan gespeichert (${num(blob.size / 1048576, 1)} MB). Es lässt sich ohne erneute Scan-Auswahl öffnen.`);
  } catch (error) { report(error); }
  finally { progress.close(); }
}
projectFile.addEventListener('change', async () => {
  try {
    const file = projectFile.files?.[0];
    if (!file) return;
    if (await isBundle(file)) {
      const progress = showProgress('Projekt wird geöffnet');
      try {
        await progress.step('Projektdatei wird gelesen', 0);
        const bundle = await readBundle(file, (f) => progress.step('Projektdatei wird gelesen', f));
        pendingProject = projectFrom(bundle.project);
        element<HTMLButtonElement>('cancel-project').disabled = false;
        // The edited version for the comparison travels in the bundle too.
        prefetchedComparison = bundle.compareFiles.length ? { files: bundle.compareFiles, handles: [] } : null;
        if (scan && matchesScan(pendingProject.fingerprint, scan)) { applyProject(pendingProject); return; }
        if (bundle.files.length) { await openScan(bundle.files, undefined, false, progress); return; }
      } catch (error) {
        pendingProject = null;
        element<HTMLButtonElement>('cancel-project').disabled = true;
        throw error;
      } finally { progress.close(); }
      setStatus(`Die Projektdatei enthält keinen Scan. Wähle den Scan „${pendingProject.scanName}“ und seine zugehörigen Dateien, um das Projekt zu öffnen.`, 'warn');
      return;
    }
    pendingProject = projectFrom(JSON.parse(await file.text()));
    element<HTMLButtonElement>('cancel-project').disabled = false;
    if (scan && matchesScan(pendingProject.fingerprint, scan)) { await prefetchComparison(pendingProject); applyProject(pendingProject); return; }
    // Reopen the scan from where it was loaded before, if the browser remembers it and it has not moved.
    const handles = await rememberedScan(pendingProject.fingerprint);
    // Ask for access to the comparison right away too, while the browser still counts this as the user's action.
    if (handles) await readRemembered(handles);
    await prefetchComparison(pendingProject);
    if (handles) {
      setStatus(`„${pendingProject.scanName}“ wird geöffnet…`);
      const files = await readRemembered(handles);
      if (files) {
        const opened = await openScan(files, handles, true);
        if (opened) return;
      }
    }
    setStatus(`Wähle den originalen Scan „${pendingProject.scanName}“ und seine zugehörigen Dateien, um das Projekt zu öffnen${handles ? ' (die Datei wurde verschoben oder der Zugriff nicht erlaubt)' : ''}.`, 'warn');
  } catch (error) { report(error); }
  finally { projectFile.value = ''; }
});

// With the File System Access API, remember the scan's files so projects can reopen it later.
scanFile.closest('label')!.addEventListener('click', async (event) => {
  if (!canPickFiles) return;
  event.preventDefault();
  try {
    const handles = await pickScanFiles();
    if (handles?.length) await openScan(await Promise.all(handles.map((h) => h.getFile())), handles);
  } catch (error) { report(error); }
});
// Replace the scan but keep routes, dimensions and areas (they stay at their model coordinates).
async function replaceScan(files: File[], handles?: FileSystemFileHandle[]): Promise<void> {
  const project = currentProject();
  if (!project) return;
  // Keep the comparison: it is loaded again against the new scan.
  if (comparison) prefetchedComparison = { files: comparison.files, handles: [] };
  pendingProject = { ...project, fingerprint: '', scanName: '' };
  replacingScan = true;
  try {
    if (await openScan(files, handles) && scan) setStatus(`Scan durch „${scan.filename}“ ersetzt. Routen, Bemaßungen und Flächen wurden übernommen.${scan.warning ? ` ${scan.warning}` : ''}`, scan.warning ? 'warn' : 'normal');
  } finally {
    replacingScan = false;
    if (pendingProject?.fingerprint === '') pendingProject = null;
  }
}
const replaceScanFile = element<HTMLInputElement>('replace-scan-file');
on('replace-scan', () => {
  if (!canPickFiles) { replaceScanFile.click(); return; }
  void (async () => {
    try {
      const handles = await pickScanFiles();
      if (handles?.length) await replaceScan(await Promise.all(handles.map((h) => h.getFile())), handles);
    } catch (error) { report(error); }
  })();
});
replaceScanFile.addEventListener('change', async () => {
  if (!replaceScanFile.files?.length) return;
  try { await replaceScan(Array.from(replaceScanFile.files)); } finally { replaceScanFile.value = ''; }
});

scanFile.addEventListener('change', async () => {
  if (!scanFile.files?.length) return;
  try { await openScan(Array.from(scanFile.files)); } finally { scanFile.value = ''; }
});

/** True while the dev server restores the last scan and project after a reload. */
let restoringDevSession = false;
/** True while "Scan austauschen" loads a new scan for the open project. */
let replacingScan = false;

/** Load scan files. With `quiet`, a fingerprint mismatch returns false instead of reporting an error. */
async function openScan(files: File[], handles?: FileSystemFileHandle[], quiet = false, sharedProgress?: Progress): Promise<boolean> {
  const progress = sharedProgress ?? showProgress(pendingProject ? 'Projekt wird geöffnet' : 'Scan wird geladen');
  try {
    setStatus('Scan wird geladen und aufbereitet…');
    const loaded = await loadScan(files, (label, fraction) => progress.step(label, fraction));
    if (pendingProject && !replacingScan && !matchesScan(pendingProject.fingerprint, loaded)) {
      if (quiet) { disposeScan(loaded); return false; }
      progress.close();
      const ok = window.confirm(`Der gewählte Scan „${loaded.filename}“ ist nicht der, mit dem das Projekt gespeichert wurde („${pendingProject.scanName}“).\n\nTrotzdem verwenden? Routen, Bemaßungen und Flächen bleiben an ihren Koordinaten im Modell.`);
      if (!ok) {
        disposeScan(loaded);
        setStatus(`Wähle den Scan „${pendingProject.scanName}“ und seine zugehörigen Dateien, oder „Öffnen abbrechen“.`, 'warn');
        return false;
      }
    }
    if (!pendingProject) { pendingComparison = null; prefetchedComparison = null; }
    if (pendingProject) pendingProject = { ...pendingProject, fingerprint: loaded.fingerprint, scanName: loaded.filename };
    await progress.step('Projekt wird aufgebaut', null);
    clearComparison();
    if (scan) { scene.remove(scan.root); disposeScan(scan); }
    for (const gfx of graphics.values()) disposeGraphics(gfx);
    graphics.clear();
    dataCache.clear();
    scan = loaded;
    scene.add(scan.root);
    routeCounter = 0;
    routes = [createRoute()];
    activeId = routes[0].id;
    history = []; selectedPoint = null; zero = 0; zeroInput.value = '0';
    areaTool.reset();
    frameScan(scan.bounds);
    const size = scan.bounds.getSize(new THREE.Vector3());
    element<HTMLElement>('scan-title').textContent = scan.filename;
    element<HTMLElement>('scan-info').textContent = `${num(size.x, 1)} × ${num(size.z, 1)} m · lokale Einheiten`;
    mode = 'draw';
    chart.resetView();
    if (handles) void rememberScan(loaded.fingerprint, handles);
    site = { name: '', address: '', scanDate: isoDate(loaded.modified) };
    topView = null;
    if (pendingProject) applyProject(pendingProject); else refreshAll();
    if (loaded.warning) setStatus(`${status.textContent} ${loaded.warning}`, 'warn');
    if (!restoringDevSession) void saveDevScan(files);
    // Set up the export's top view right away, unless the project already has one.
    if (!topView && !restoringDevSession) { progress.close(); topViewDialog.open(); }
    return true;
  } catch (error) { report(error); return false; }
  finally { if (!sharedProgress) progress.close(); }
}

// ---------------------------------------------------------------- before/after comparison

const compareFile = element<HTMLInputElement>('compare-file');
const compareSlider = element<HTMLInputElement>('compare-slider');

function blendLabel(blend: number): string {
  return blend <= 0 ? 'Original' : blend >= 1 ? 'Bearbeitung' : `${num(blend * 100, 0)} %`;
}

/** Move the slider and everything that depends on it: both scans, routes, profile and dimensions shown. */
function setBlend(blend: number, final = true): void {
  blendValue = Math.min(1, Math.max(0, blend));
  blendMoving = !final;
  compareSlider.value = String(Math.round(blendValue * 1000));
  if (!scan || !comparison) return;
  applyBlend(scan.root, comparison.root, blendValue);
  element<HTMLElement>('compare-value').textContent = `${num(blendValue * 100, 0)} %`;
  refreshGraphics();
  // Volumes follow the terrain: a coarse preview while the slider moves, the full result when it is released.
  areaTool.refresh(false, !final);
  updateUI();
}

/** Tick marks on the slider where the active route has dimensions. */
function updateBlendTicks(): void {
  const blends = new Set((activeRoute()?.dimensions ?? []).filter((d) => !d.hidden).map((d) => Math.round(dimensionBlend(d) * 1000)));
  const list = element<HTMLDataListElement>('compare-ticks');
  const html = [...blends].sort((a, b) => a - b).map((v) => `<option value="${v}"></option>`).join('');
  if (list.innerHTML !== html) list.innerHTML = html;
}

function clearComparison(): void {
  comparisonToken++;
  const had = !!comparison;
  if (comparison) { scene.remove(comparison.root); disposeScan(comparison); comparison = null; }
  if (scan) removeHeightMorph(scan.root);
  element<HTMLElement>('compare-controls').hidden = true;
  if (had && scan) refreshAll(false);
}

/** Load the edited version and prepare both scans so the slider can move between them. */
async function openComparison(files: File[], handles?: FileSystemFileHandle[]): Promise<boolean> {
  if (!scan) return false;
  clearComparison();
  const token = comparisonToken;
  const base = scan;
  const outdated = () => token !== comparisonToken || scan !== base;
  let edited: Scan | null = null;
  try {
    setStatus('Bearbeitete Version wird geladen…');
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    edited = await loadScan(files);
    if (outdated()) { disposeScan(edited); return false; }
    if (!base.bounds.intersectsBox(edited.bounds)) {
      throw new Error('Die beiden Scans überlappen nicht. Beide Versionen müssen im selben Koordinatensystem exportiert sein (gleicher Ausschnitt, gleiche Lage).');
    }
    const progress = (offset: number) => (fraction: number) => setStatus(`Höhenunterschiede werden berechnet… ${Math.round((offset + fraction) * 50)} %`);
    const there = await addHeightMorph(base.root, edited.heightAt, progress(0), outdated);
    if (outdated()) { disposeScan(edited); return false; }
    const back = await addHeightMorph(edited.root, base.heightAt, progress(1), outdated);
    if (outdated()) { disposeScan(edited); return false; }
    comparison = edited;
    edited = null;
    scene.add(comparison.root);
    element<HTMLElement>('compare-name').textContent = comparison.filename;
    element<HTMLElement>('compare-controls').hidden = false;
    if (handles) void rememberScan(comparison.fingerprint, handles);
    // A project's comparison brings back its slider position.
    const wanted = pendingComparison;
    pendingComparison = null;
    setBlend(wanted && wanted.fingerprint === comparison.fingerprint ? wanted.blend : blendValue);
    const coverage = there.vertices ? there.covered / there.vertices : 0;
    const raise = Math.max(there.maxRaise, back.maxLower);
    const lower = Math.max(there.maxLower, back.maxRaise);
    const summary = `Vergleich mit ${comparison.filename}: bis zu ${num(raise)} m aufgetragen und ${num(lower)} m abgetragen. Mit dem Regler zwischen Original und Bearbeitung wechseln; Routen und Höhenprofil folgen dem Zwischenstand.`;
    if (coverage < 0.5) setStatus(`${summary} Achtung: nur ${Math.round(coverage * 100)} % des Originals liegen unter oder über der Bearbeitung. Prüfe, ob beide Scans dieselbe Lage haben.`, 'warn');
    else if (wanted && wanted.fingerprint !== comparison.fingerprint) setStatus(`${summary} Hinweis: Das ist nicht die Datei „${wanted.scanName}“, mit der das Projekt gespeichert wurde.`, 'warn');
    else setStatus(summary);
    return true;
  } catch (error) {
    if (edited) disposeScan(edited);
    if (scan === base && token === comparisonToken) removeHeightMorph(base.root);
    report(error);
    return false;
  }
}

// With the File System Access API, remember the comparison's files so projects can reopen it later.
compareFile.closest('label')!.addEventListener('click', async (event) => {
  if (!canPickFiles) return;
  event.preventDefault();
  try {
    const handles = await pickScanFiles();
    if (handles?.length) await openComparison(await Promise.all(handles.map((h) => h.getFile())), handles);
  } catch (error) { report(error); }
});
compareFile.addEventListener('change', async () => {
  if (!compareFile.files?.length) return;
  try { await openComparison(Array.from(compareFile.files)); } finally { compareFile.value = ''; }
});
let blendFrame = 0;
compareSlider.addEventListener('input', () => {
  // Update at most once per frame while dragging.
  if (blendFrame) return;
  blendFrame = requestAnimationFrame(() => {
    blendFrame = 0;
    // Snap to the blends of the route's dimensions, so they are easy to find again.
    let value = Number(compareSlider.value) / 1000;
    for (const d of activeRoute()?.dimensions ?? []) if (!d.hidden && Math.abs(dimensionBlend(d) - value) < 0.012) value = dimensionBlend(d);
    setBlend(value, false);
  });
});
compareSlider.addEventListener('change', () => {
  cancelAnimationFrame(blendFrame);
  blendFrame = 0;
  let value = Number(compareSlider.value) / 1000;
  for (const d of activeRoute()?.dimensions ?? []) if (!d.hidden && Math.abs(dimensionBlend(d) - value) < 0.012) value = dimensionBlend(d);
  setBlend(value);
});
on('compare-remove', () => {
  clearComparison();
  blendValue = 0;
  compareSlider.value = '0';
  if (scan) setStatus(`Vergleich entfernt. ${scan.filename} bleibt geöffnet.`);
});

// ---------------------------------------------------------------- export

function createExportCamera(choice: CameraChoice): { camera: THREE.PerspectiveCamera; target: THREE.Vector3 } {
  if (choice === 'current') return { camera: camera.clone(), target: controls.target.clone() };
  const aspect = viewport.clientWidth / Math.max(viewport.clientHeight, 1);
  const cam = topCamera(aspect);
  return { camera: cam, target: cam.userData.target as THREE.Vector3 };
}

/** Camera looking straight down; frames the visible routes (or the whole scan), times `margin`. */
function topCamera(aspect: number, wholeScan = false, margin = 1.25): THREE.PerspectiveCamera {
  const cam = camera.clone();
  const route = activeRoute();
  const box = new THREE.Box3();
  if (!wholeScan) {
    for (const r of routes) {
      if (!r.visible && r !== route) continue;
      for (const s of routeData(r).samples) if (s.height !== null) box.expandByPoint(new THREE.Vector3(s.x, s.height, s.z));
    }
  }
  if (box.isEmpty() && scan) box.copy(scan.bounds);
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const tan = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
  const distance = Math.max(size.z / 2 / tan, size.x / 2 / tan / aspect, 5) * margin + size.y / 2;
  cam.position.set(center.x, box.max.y + distance, center.z + distance * 0.001);
  cam.up.set(0, 1, 0);
  cam.lookAt(center.x, center.y, center.z);
  cam.near = Math.max(distance / 10000, 0.001);
  cam.far = distance * 20;
  cam.userData.target = center.clone();
  return cam;
}

/**
 * 3D view for the export, without intermediate route points. 'active': only the profiled route with
 * labelled start and end. 'all': every route as an overview, each labelled with its name, plus a legend.
 */
function capture3D(width: number, height: number, cam: THREE.PerspectiveCamera, k: number, mode: ExportRoutes = 'active', distances = false): HTMLCanvasElement {
  const viewportWidth = renderer.getSize(new THREE.Vector2()).x;
  const out = capture3DPlain(width, height, cam, () => setLineWidthScale(Math.max(width / Math.max(viewportWidth, 1), 0.7)), mode);
  const ctx = out.getContext('2d')!;
  if (mode === 'all') {
    exportLabels = { camera: cam, width, height, hits: [] };
    for (const route of routes) drawRouteEnds(ctx, cam, width, height, k, route, 'name');
    drawRouteLegend(ctx, height, k);
  } else {
    const route = activeRoute();
    if (route) drawRouteEnds(ctx, cam, width, height, k, route, distances ? 'start-end' : 'dots');
  }
  return out;
}

/** Route-name labels of the last overview capture (in that image's pixels), for dragging them in the preview. */
let exportLabels: { camera: THREE.PerspectiveCamera; width: number; height: number; hits: { routeId: string; x: number; y: number; w: number; h: number; ax: number; ay: number }[] } | null = null;

/** The route-name label at a point of the export's 3D image, with the route point it is attached to. */
function labelHit(x: number, y: number): { routeId: string; ax: number; ay: number } | null {
  const pad = 4;
  const hit = [...(exportLabels?.hits ?? [])].reverse().find((b) => x >= b.x - pad && x <= b.x + b.w + pad && y >= b.y - pad && y <= b.y + b.h + pad);
  return hit ? { routeId: hit.routeId, ax: hit.ax, ay: hit.ay } : null;
}

/** Move a route's name label to the point of the route nearest to (x, y) in the export's 3D image. */
function moveLabel(routeId: string, x: number, y: number): void {
  const route = routes.find((r) => r.id === routeId);
  if (!route || !exportLabels) return;
  const { camera: cam, width, height } = exportLabels;
  const samples = routeData(route).samples.filter((s) => s.height !== null);
  let best = Infinity;
  let index = 0;
  const v = new THREE.Vector3();
  samples.forEach((s, i) => {
    v.set(s.x, s.height!, s.z).project(cam);
    if (v.z > 1) return;
    const d = Math.hypot((v.x + 1) * width / 2 - x, (1 - v.y) * height / 2 - y);
    if (d < best) { best = d; index = i; }
  });
  route.labelAt = samples.length > 1 ? index / (samples.length - 1) : 0;
}

/** Visible start/end samples of a route, or null if it has no profile. */
function routeEnds(route: Route): [Sample, Sample] | null {
  const samples = scan ? routeData(route).samples.filter((s) => s.height !== null) : [];
  return samples.length > 1 ? [samples[0], samples[samples.length - 1]] : null;
}

/** Start/end markers of a route: plain dots, "Start"/"Ende" labels, or the route name at the start. */
function drawRouteEnds(ctx: CanvasRenderingContext2D, cam: THREE.Camera, width: number, height: number, k: number, route: Route, labels: 'dots' | 'start-end' | 'name'): void {
  const ends = routeEnds(route);
  if (!ends) return;
  const project = (sample: Sample) => {
    const p = new THREE.Vector3(sample.x, sample.height!, sample.z).project(cam);
    if (p.z > 1 || Math.abs(p.x) > 1.05 || Math.abs(p.y) > 1.05) return null;
    return { x: (p.x + 1) * width / 2, y: (1 - p.y) * height / 2 };
  };
  const dot = (x: number, y: number, r: number) => {
    ctx.fillStyle = route.color;
    ctx.beginPath(); ctx.arc(x, y, r * k, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = (r > 4 ? 2 : 1.5) * k; ctx.stroke();
  };
  const pill = (x: number, y: number, text: string, accent: boolean) => {
    ctx.font = `600 ${Math.round(14 * k)}px system-ui, sans-serif`;
    const w = ctx.measureText(text).width + (accent ? 24 : 16) * k;
    const h = 24 * k;
    const left = x - w / 2;
    ctx.fillStyle = '#10242b';
    ctx.globalAlpha = 0.85;
    ctx.fillRect(left, y - h - 12 * k, w, h);
    ctx.globalAlpha = 1;
    if (accent) { ctx.fillStyle = route.color; ctx.fillRect(left, y - h - 12 * k, 5 * k, h); }
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + (accent ? 3 * k : 0), y - h / 2 - 12 * k);
    return { x: left, y: y - h - 12 * k, w, h };
  };
  const start = project(ends[0]);
  const end = project(ends[1]);
  if (labels === 'dots') {
    if (start) dot(start.x, start.y, 4);
    if (end) dot(end.x, end.y, 4);
  } else if (labels === 'start-end') {
    if (start) { pill(start.x, start.y, 'Start · 0,00 m', false); dot(start.x, start.y, 6); }
    if (end) { pill(end.x, end.y, `Ende · ${formatMetres(ends[1].distance)}`, false); dot(end.x, end.y, 6); }
  } else {
    if (end) dot(end.x, end.y, 4);
    if (start) dot(start.x, start.y, 6);
    // The name can sit anywhere along the route (dragged in the export preview).
    const visible = routeData(route).samples.filter((s) => s.height !== null);
    const at = project(visible[Math.round((route.labelAt ?? 0) * (visible.length - 1))]);
    if (at) {
      const box = pill(at.x, at.y, route.name, true);
      if ((route.labelAt ?? 0) > 0) dot(at.x, at.y, 4);
      exportLabels?.hits.push({ routeId: route.id, x: box.x, y: box.y, w: box.w, h: box.h, ax: at.x, ay: at.y });
    }
  }
}

/** Legend of all routes with their lengths, bottom left of the 3D view. */
function drawRouteLegend(ctx: CanvasRenderingContext2D, height: number, k: number): void {
  const rows = routes.map((r) => ({ route: r, ends: routeEnds(r) })).filter((row) => row.ends);
  if (!rows.length) return;
  const pad = 12 * k;
  const line = 22 * k;
  ctx.font = `600 ${Math.round(13 * k)}px system-ui, sans-serif`;
  const texts = rows.map((row) => `${row.route.name}  ·  ${formatMetres(row.ends![1].distance)}`);
  const w = Math.max(...texts.map((t) => ctx.measureText(t).width)) + 46 * k;
  const h = rows.length * line + 2 * pad - 4 * k + 20 * k;
  const x = 14 * k;
  const y = height - h - 14 * k;
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = '#4f6a73';
  ctx.font = `700 ${Math.round(11 * k)}px system-ui, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('ROUTENÜBERSICHT', x + pad, y + pad + 6 * k);
  ctx.font = `600 ${Math.round(13 * k)}px system-ui, sans-serif`;
  rows.forEach((row, i) => {
    const cy = y + pad + 20 * k + i * line + line / 2;
    ctx.fillStyle = row.route.color;
    ctx.fillRect(x + pad, cy - 2.5 * k, 20 * k, 5 * k);
    ctx.fillStyle = '#10242b';
    ctx.fillText(texts[i], x + pad + 28 * k, cy);
  });
}

/** Camera for the export's top-view overview: the saved setting, else the route with surroundings, else the scan. */
function createTopCamera(aspect: number, setting: TopViewSetting | null = topView): { camera: THREE.PerspectiveCamera; target: THREE.Vector3 } {
  if (setting && scan) {
    const cam = camera.clone();
    const groundY = scan.bounds.getCenter(new THREE.Vector3()).y;
    const target = new THREE.Vector3(setting.x, groundY, setting.z);
    cam.up.set(0, 1, 0);
    cam.position.set(setting.x, groundY + setting.height, setting.z + setting.height * 0.0005);
    cam.lookAt(target);
    cam.near = Math.max(setting.height / 10000, 0.001);
    cam.far = setting.height * 20 + scan.bounds.getSize(new THREE.Vector3()).length();
    cam.aspect = aspect;
    cam.updateProjectionMatrix();
    return { camera: cam, target };
  }
  const route = activeRoute();
  const hasRoute = !!route && routeData(route).samples.length > 1;
  const cam = topCamera(aspect, !hasRoute, hasRoute ? 2 : 1.05);
  return { camera: cam, target: cam.userData.target as THREE.Vector3 };
}

const topViewDialog = new TopViewDialog({
  cameraFor: (setting, aspect) => createTopCamera(aspect, setting),
  capture: (width, height, cam) => captureTop(width, height, cam, Math.max(1, width / 600)),
  current: () => topView,
  save: (setting) => { topView = { ...setting }; setStatus('Draufsicht für den Export gespeichert. Speichere das Projekt, um sie zu behalten.'); },
});
on('top-view-setup', () => topViewDialog.open());

/** Top-down overview, used as an inset in the export. */
function captureTop(width: number, height: number, cam: THREE.PerspectiveCamera, k: number, mode: ExportRoutes = 'active'): HTMLCanvasElement {
  const out = capture3DPlain(width, height, cam, () => setLineWidthScale(0.8), mode);
  const ctx = out.getContext('2d')!;
  for (const route of mode === 'all' ? routes : [activeRoute()].filter((r): r is Route => !!r)) drawRouteEnds(ctx, cam, width, height, k, route, 'dots');
  return out;
}

/**
 * Render the scene from `cam` without labels or route points. 'active' shows only the profiled route,
 * 'all' every route (hidden ones included) in the same line style.
 */
function capture3DPlain(width: number, height: number, cam: THREE.PerspectiveCamera, prepare: () => void, mode: ExportRoutes = 'active'): HTMLCanvasElement {
  const size = renderer.getSize(new THREE.Vector2());
  const ratio = renderer.getPixelRatio();
  const hoverVisible = hoverMarker.visible;
  hoverMarker.visible = false;
  // Route selection for the image; hidden routes get their lines built temporarily for the overview.
  const savedVisibility = routes.map((r) => r.visible);
  if (mode === 'all' && routes.some((r) => !r.visible)) { routes.forEach((r) => { r.visible = true; }); refreshGraphics(); }
  const savedGroups = [...graphics.entries()].map(([id, gfx]) => ({ gfx, visible: gfx.group.visible, id }));
  const savedLines: { material: LineMaterial; base: number; opacity: number }[] = [];
  for (const { gfx, id } of savedGroups) {
    gfx.group.visible = mode === 'all' || id === activeId;
    if (mode === 'all' && gfx.line) {
      const material = gfx.line.material as LineMaterial;
      savedLines.push({ material, base: material.userData.base as number, opacity: material.opacity });
      material.userData.base = 4;
      material.opacity = 1;
    }
  }
  const restoreRoutes = () => {
    for (const { gfx, visible } of savedGroups) gfx.group.visible = visible;
    for (const { material, base, opacity } of savedLines) { material.userData.base = base; material.opacity = opacity; }
    if (routes.some((r, i) => r.visible !== savedVisibility[i])) { routes.forEach((r, i) => { r.visible = savedVisibility[i]; }); refreshGraphics(); }
  };
  const areasVisible = areasRoot.visible;
  areasRoot.visible = false;
  const markers = [...graphics.values()].flatMap((gfx) => gfx.markers);
  markers.forEach((sprite) => { sprite.visible = false; });
  prepare();
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  cam.aspect = width / height;
  cam.updateProjectionMatrix();
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  try {
    renderer.render(scene, cam);
    out.getContext('2d')!.drawImage(renderer.domElement, 0, 0);
  } finally {
    renderer.setPixelRatio(ratio);
    renderer.setSize(size.x, size.y, false);
    hoverMarker.visible = hoverVisible;
    areasRoot.visible = areasVisible;
    markers.forEach((sprite) => { sprite.visible = true; });
    restoreRoutes();
    setLineWidthScale(1);
    renderer.render(scene, camera);
  }
  return out;
}

const exportDialog = new ExportDialog({
  viewportAspect: () => viewport.clientHeight / Math.max(viewport.clientWidth, 1),
  profileAspect: () => chart.aspect(),
  createCamera: createExportCamera,
  capture3D,
  createTopCamera,
  captureTop,
  labelHit,
  moveLabel,
  defaultInsetShape: () => topView?.shape ?? null,
  site: () => ({ ...site }),
  setSite: (next) => { site = { ...next }; },
  profileView: (choice) => (choice === 'current' ? chart.getViewRect() : null) ?? 'fit',
  renderProfile: (ctx, width, height, k, view, textScale) => chart.renderTo(ctx, width, height, k, view, textScale),
  info: () => {
    const route = activeRoute();
    const samples = route ? routeData(route).samples : [];
    const lines: string[] = [];
    if (route && samples.length) {
      lines.push(`${route.name} · route length ${formatMetres(samples[samples.length - 1].distance)} (horizontal) · zero at local height ${zero.toFixed(2)} m · sampled every ${routeData(route).effectiveSpacing.toFixed(2)} m`);
      if (route.selected.length === 2) {
        const value = measure(samples, route.selected[0], route.selected[1]);
        lines.push(value
          ? `A–B: ${value.horizontal.toFixed(2)} m horizontal · Δh ${value.height >= 0 ? '+' : ''}${value.height.toFixed(2)} m · surface ${value.surface.toFixed(2)} m · gradient ${value.gradient === null ? '—' : value.gradient.toFixed(1) + ' %'}`
          : 'A–B measurement unavailable across a scan gap');
      }
    }
    return {
      title: route ? route.name : 'Höhenprofil',
      fileName: route?.name.trim() || 'Höhenprofil',
      lines,
      length: samples.length ? samples[samples.length - 1].distance : null,
      routes: routes.filter((r) => r.visible).map((r) => ({ name: r.name, color: r.color, active: r.id === activeId })),
    };
  },
});
on('export', () => exportDialog.open());

// ---------------------------------------------------------------- track map (blueprint)

/** Recognised features and berms per route, kept while the route, terrain and settings stay the same. */
const blueprintCache = new Map<string, { key: string; features: ProfileFeature[]; berms: Berm[] }>();

/** Terrain height at a plan point (x = model x, y = -model z), as shown with the comparison slider. */
const planHeight = (p: PlanPoint) => surfaceHeight(p.x, -p.y);

/** A route for the track map: geometry, settings and its recognised plus hand-set features. */
function blueprintRoute(route: Route, defaultWidth: number, minHeight: number): BlueprintSourceRoute | null {
  const data = routeData(route);
  if (data.samples.length < 2) return null;
  const width = route.width > 0 ? route.width : defaultWidth;
  const points = data.samples.map((s) => ({ x: s.x, y: -s.z, distance: s.distance }));
  const key = `${route.rev}|${spacing}|${comparisonToken}|${currentBlend()}|${width}|${minHeight}`;
  let cached = blueprintCache.get(route.id);
  if (!cached || cached.key !== key) {
    const berms = detectBerms(new RoutePath(points), width, planHeight);
    const features = withoutBerms(detectFeatures(data.samples, { minHeight }), berms);
    cached = { key, features, berms };
    blueprintCache.set(route.id, cached);
  }
  const detected: DetectedFeature[] = [
    ...cached.features.map((f) => ({ kind: f.kind, start: f.start, end: f.end, height: f.height, count: f.kind === 'whoops' || f.kind === 'rhythm' ? f.crests : 0 })),
    ...cached.berms.map((b) => ({ kind: 'berm' as const, start: b.start, end: b.end, height: Math.tan((b.angle * Math.PI) / 180) * width, count: 0 })),
  ];
  return {
    id: route.id, name: route.name, width, points, closed: !!route.closed && route.points.length > 2,
    // A loop's profile (and so its stations) begins at the finish line.
    role: route.plan?.role ?? 'track', finishAt: route.closed && route.points.length > 2 ? 0 : route.plan?.finishAt,
    edges: route.plan?.edges ? {
      left: route.plan.edges.left?.map((p) => ({ x: p.x, y: -p.z })),
      right: route.plan.edges.right?.map((p) => ({ x: p.x, y: -p.z })),
    } : undefined,
    merged: mergeFeatures(detected, route.plan?.features ?? []),
  };
}

/** Height of a feature set by hand: the highest point between its ends above the line joining them. */
function profileHeight(route: Route, start: number, end: number): number {
  const samples = routeData(route).samples.filter((s) => s.height !== null && s.distance >= start && s.distance <= end);
  if (samples.length < 2) return 1;
  const a = samples[0];
  const b = samples[samples.length - 1];
  let best = 0;
  for (const s of samples) {
    const t = (s.distance - a.distance) / Math.max(b.distance - a.distance, 1e-6);
    best = Math.max(best, s.height! - (a.height! + (b.height! - a.height!) * t));
  }
  return best;
}

/** Heights on a regular grid over a plan rectangle, for contour lines (at most about 90,000 rays). */
function heightGrid(bounds: PlanBounds): HeightGrid {
  const w = bounds.maxX - bounds.minX;
  const d = bounds.maxY - bounds.minY;
  const cell = Math.max(0.25, Math.sqrt((w * d) / 90000));
  const nx = Math.max(2, Math.ceil(w / cell) + 1);
  const nz = Math.max(2, Math.ceil(d / cell) + 1);
  const x0 = bounds.minX;
  const z0 = -bounds.maxY;
  const h = new Float32Array(nx * nz);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) h[j * nx + i] = surfaceHeight(x0 + i * cell, z0 + j * cell) ?? NaN;
  }
  return { x0, z0, cell, nx, nz, h };
}

/** The scan straight from above (orthographic) over a plan rectangle, as a light grey JPEG. */
function scanFromAbove(bounds: PlanBounds, color = false): { href: string; topLeft: PlanPoint; topRight: PlanPoint; bottomLeft: PlanPoint; opacity: number } | null {
  if (!scan) return null;
  const w = bounds.maxX - bounds.minX;
  const d = bounds.maxY - bounds.minY;
  if (!(w > 0 && d > 0)) return null;
  const long = 2400;
  const width = Math.max(16, Math.round(w >= d ? long : (long * w) / d));
  const height = Math.max(16, Math.round(w >= d ? (long * d) / w : long));
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cz = -(bounds.minY + bounds.maxY) / 2;
  const top = scan.bounds.max.y + 10;
  const depth = scan.bounds.max.y - scan.bounds.min.y + 20;
  const cam = new THREE.OrthographicCamera(-w / 2, w / 2, d / 2, -d / 2, 0.01, depth + 10);
  // Looking down with -z at the top of the image, like the plan.
  cam.up.set(0, 0, -1);
  cam.position.set(cx, top, cz);
  cam.lookAt(cx, top - 1, cz);
  cam.updateProjectionMatrix();
  const size = renderer.getSize(new THREE.Vector2());
  const ratio = renderer.getPixelRatio();
  const saved = { routes: routesRoot.visible, areas: areasRoot.visible, hover: hoverMarker.visible, background: scene.background };
  // White where there is no scan.
  scene.background = new THREE.Color('#ffffff');
  routesRoot.visible = false;
  areasRoot.visible = false;
  hoverMarker.visible = false;
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  try {
    renderer.setPixelRatio(1);
    renderer.setSize(width, height, false);
    renderer.render(scene, cam);
    out.getContext('2d')!.drawImage(renderer.domElement, 0, 0);
  } finally {
    renderer.setPixelRatio(ratio);
    renderer.setSize(size.x, size.y, false);
    routesRoot.visible = saved.routes;
    areasRoot.visible = saved.areas;
    hoverMarker.visible = saved.hover;
    scene.background = saved.background;
    renderer.render(scene, camera);
  }
  // Grey and light, so the drawing stays readable on top of it (unless the colours are wanted for drawing edges).
  const ctx = out.getContext('2d')!;
  const image = ctx.getImageData(0, 0, width, height);
  const px = image.data;
  for (let i = 0; !color && i < px.length; i += 4) {
    const grey = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    const light = 255 - (255 - grey) * 0.45;
    px[i] = px[i + 1] = px[i + 2] = light;
  }
  ctx.putImageData(image, 0, 0);
  return {
    href: out.toDataURL('image/jpeg', 0.85),
    topLeft: { x: bounds.minX, y: bounds.maxY },
    topRight: { x: bounds.maxX, y: bounds.maxY },
    bottomLeft: { x: bounds.minX, y: bounds.minY },
    opacity: 1,
  };
}

const blueprintDialog = new BlueprintDialog({
  input: ({ defaultWidth, minHeight, allRoutes, areas }) => ({
    routes: routes.filter((r) => allRoutes || r.visible).map((r) => blueprintRoute(r, defaultWidth, minHeight)).filter((r): r is BlueprintSourceRoute => !!r),
    areas: areas ? areaTool.areas.map((a) => ({ name: a.name, points: a.points.map((p) => ({ x: p.x, y: -p.z })) })) : [],
  }),
  contours: (bounds, interval) => {
    const grid = smoothGrid(heightGrid(bounds));
    const step = Math.round(interval * 1000);
    return contours(grid, interval, zero).map((c) => ({
      level: c.level,
      // Every fifth line (counted from the local zero) is a main contour.
      index: Math.round((c.level - zero) * 1000 / step) % 5 === 0,
      points: c.points.map((p) => ({ x: p.x, y: -p.z })),
    }));
  },
  background: (bounds, color) => scanFromAbove(bounds, color),
  changePlan: (routeId, change) => {
    const route = routes.find((r) => r.id === routeId);
    if (!route) return;
    route.plan = change(structuredClone(route.plan ?? {}));
  },
  setFinish: (routeId, distance) => { const route = routes.find((r) => r.id === routeId); if (route) setFinish(route, distance); },
  setClosed: (routeId, closed) => { const route = routes.find((r) => r.id === routeId); if (route) setRouteClosed(route, closed); },
  reverse: (routeId) => { const route = routes.find((r) => r.id === routeId); if (route) reverseRoute(route); },
  profileHeight: (routeId, start, end) => { const route = routes.find((r) => r.id === routeId); return route ? profileHeight(route, start, end) : 1; },
  site: () => ({ ...site }),
  zero: () => zero,
  fileName: () => site.name.trim() || scan?.filename.replace(/\.[^.]+$/, '') || 'Streckenplan',
});
on('blueprint', () => blueprintDialog.open());

// ---------------------------------------------------------------- render loop

new ResizeObserver(() => {
  const width = viewport.clientWidth;
  const height = viewport.clientHeight;
  if (!width || !height) return;
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.setSize(width, height);
}).observe(viewport);

function animate(): void {
  controls.update();
  for (const gfx of graphics.values()) for (const sprite of gfx.markers) sprite.scale.setScalar(spriteScale(sprite.userData.px as number));
  hoverMarker.scale.setScalar(spriteScale(hoverMarker.userData.px as number));
  areaTool.update(spriteScale);
  renderer.render(scene, camera);
  requestAnimationFrame(animate);
}
renderRouteList();
updateUI();
animate();

// ---------------------------------------------------------------- dev: keep scan and project across reloads

if (devSessionEnabled) {
  const saveState = () => {
    const project = currentProject();
    if (!project) return;
    saveDevState({ project, camera: camera.position.toArray(), target: controls.target.toArray() });
  };
  window.addEventListener('pagehide', saveState);
  window.addEventListener('beforeunload', saveState);
  void (async () => {
    const files = await loadDevScan();
    if (!files?.length || scan) return;
    const state = loadDevState() as { project?: unknown; camera?: number[]; target?: number[] } | null;
    restoringDevSession = true;
    try {
      try { pendingProject = state?.project ? projectFrom(state.project) : null; } catch { pendingProject = null; }
      const ok = await openScan(files, undefined, true);
      if (!ok && pendingProject) { pendingProject = null; await openScan(files); }
      const restored = scan as Scan | null; // set by openScan
      if (restored && state?.camera?.length === 3 && state.target?.length === 3) {
        camera.position.fromArray(state.camera);
        controls.target.fromArray(state.target);
        controls.update();
      }
      if (restored) setStatus(`[Entwicklung] ${restored.filename} und Projektstand nach dem Neuladen wiederhergestellt.`);
    } finally { restoringDevSession = false; }
  })();
}
