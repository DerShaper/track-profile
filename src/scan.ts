import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { acceleratedRaycast, MeshBVH } from 'three-mesh-bvh';

export interface Scan {
  root: THREE.Group;
  bounds: THREE.Box3;
  fingerprint: string;
  filename: string;
  /** Last-modified time of the main scan file (ms since epoch), a hint for the scan date. */
  modified: number;
  heightAt: (x: number, z: number) => number | null;
  /** Hint for the user, e.g. when an OBJ's material file was not selected. */
  warning?: string;
}

/** Names of the material libraries an OBJ file refers to (`mtllib` lines). */
export function objMaterialLibraries(text: string): string[] {
  const names: string[] = [];
  for (const match of text.matchAll(/^[ \t]*mtllib[ \t]+(.+?)[ \t]*$/gm)) names.push(match[1]);
  return names;
}

function baseName(path: string): string {
  return decodeURIComponent(path.replace(/\\/g, '/').split('/').pop() || '').toLowerCase();
}

async function fingerprint(files: File[]): Promise<string> {
  const entries = await Promise.all(files.map(async (file) => {
    const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    const hex = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
    return `${file.name}:${file.size}:${hex}`;
  }));
  return entries.sort().join('|');
}

export async function loadScan(fileList: FileList | File[]): Promise<Scan> {
  const files = Array.from(fileList);
  const roots = files.filter((file) => /\.(glb|gltf|obj)$/i.test(file.name));
  if (roots.length !== 1) throw new Error('Wähle genau eine GLB-, glTF- oder OBJ-Datei und ggf. die zugehörigen Dateien.');
  const rootFile = roots[0];
  const byName = new Map<string, File>();
  for (const file of files) {
    const key = file.name.toLowerCase();
    if (byName.has(key)) throw new Error(`Doppelter Dateiname: ${file.name}. Wähle Dateien mit eindeutigen Namen.`);
    byName.set(key, file);
  }
  const isObj = /\.obj$/i.test(rootFile.name);
  const urls: string[] = [];
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => {
    if (url.startsWith('blob:') || url.startsWith('data:')) return url;
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url)) throw new Error(`Externe Dateiverweise werden nicht unterstützt: ${url}`);
    const file = byName.get(baseName(url));
    if (!file) throw new Error(`Zugehörige Datei fehlt: ${url}. Wähle sie zusammen mit der ${isObj ? 'OBJ' : 'glTF'}-Datei aus.`);
    const objectUrl = URL.createObjectURL(file);
    urls.push(objectUrl);
    return objectUrl;
  });
  try {
    let root: THREE.Group;
    let warning: string | undefined;
    if (isObj) ({ root, warning } = await parseObj(rootFile, byName, manager));
    else root = (await new GLTFLoader(manager).parseAsync(await rootFile.arrayBuffer(), '')).scene;
    root.updateMatrixWorld(true);
    let meshes = 0;
    root.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      meshes++;
      const geometry = object.geometry;
      if (!geometry.boundsTree) geometry.boundsTree = new MeshBVH(geometry);
      object.raycast = acceleratedRaycast;
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        material.side = THREE.DoubleSide;
      }
    });
    if (!meshes) throw new Error('Der Scan enthält kein Dreiecksnetz.');
    const bounds = new THREE.Box3().setFromObject(root);
    if (bounds.isEmpty() || !Number.isFinite(bounds.min.y) || !Number.isFinite(bounds.max.y)) {
      throw new Error('Der Scan hat ungültige oder leere Abmessungen.');
    }
    const raycaster = new THREE.Raycaster();
    raycaster.firstHitOnly = true;
    const top = bounds.max.y + Math.max(1, bounds.max.y - bounds.min.y);
    raycaster.far = top - bounds.min.y + 1;
    const direction = new THREE.Vector3(0, -1, 0);
    const heightAt = (x: number, z: number): number | null => {
      raycaster.set(new THREE.Vector3(x, top, z), direction);
      const hits = raycaster.intersectObject(root, true);
      return hits.length ? hits[0].point.y : null;
    };
    return { root, bounds, fingerprint: await fingerprint(files), filename: rootFile.name, modified: rootFile.lastModified, heightAt, warning };
  } finally {
    urls.forEach((url) => URL.revokeObjectURL(url));
  }
}

/**
 * Parse an OBJ file with its MTL material libraries and textures (when selected).
 * Like glTF, OBJ coordinates are taken as metres with Y up.
 */
async function parseObj(file: File, byName: Map<string, File>, manager: THREE.LoadingManager): Promise<{ root: THREE.Group; warning?: string }> {
  const text = await file.text();
  // Textures load asynchronously; wait for them before the file URLs are revoked.
  let started = false;
  let failed: string | null = null;
  const settled = new Promise<void>((resolve) => { manager.onLoad = () => resolve(); });
  manager.onStart = () => { started = true; };
  manager.onError = (url) => { failed = url; };
  const loader = new OBJLoader(manager);
  const missing: string[] = [];
  for (const name of objMaterialLibraries(text)) {
    const mtl = byName.get(baseName(name));
    if (!mtl) { missing.push(name); continue; }
    const materials = new MTLLoader(manager).parse(await mtl.text(), '');
    materials.preload();
    loader.setMaterials(materials);
  }
  const root = loader.parse(text);
  if (started) await settled;
  if (failed) throw new Error(`Textur konnte nicht gelesen werden: ${failed}`);
  const warning = missing.length
    ? `Materialdatei ${missing.join(', ')} nicht ausgewählt: Der Scan wird ohne Farben/Texturen angezeigt. Wähle sie zusammen mit der OBJ-Datei und den Texturbildern aus.`
    : undefined;
  return { root, warning };
}

export function disposeScan(scan: Scan): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  scan.root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    geometries.add(object.geometry);
    (Array.isArray(object.material) ? object.material : [object.material]).forEach((m) => materials.add(m));
  });
  geometries.forEach((geometry) => geometry.dispose());
  materials.forEach((material) => {
    Object.values(material).forEach((value) => { if (value instanceof THREE.Texture) value.dispose(); });
    material.dispose();
  });
}
