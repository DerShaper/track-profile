import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { acceleratedRaycast, MeshBVH } from 'three-mesh-bvh';

export interface Scan {
  root: THREE.Group;
  bounds: THREE.Box3;
  fingerprint: string;
  filename: string;
  /** Last-modified time of the main scan file (ms since epoch), a hint for the scan date. */
  modified: number;
  heightAt: (x: number, z: number) => number | null;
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
  const roots = files.filter((file) => /\.(glb|gltf)$/i.test(file.name));
  if (roots.length !== 1) throw new Error('Wähle genau eine GLB- oder glTF-Datei und ggf. die zugehörigen Dateien.');
  const rootFile = roots[0];
  const byName = new Map<string, File>();
  for (const file of files) {
    const key = file.name.toLowerCase();
    if (byName.has(key)) throw new Error(`Doppelter Dateiname: ${file.name}. Wähle Dateien mit eindeutigen Namen.`);
    byName.set(key, file);
  }
  const urls: string[] = [];
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => {
    if (url.startsWith('blob:') || url.startsWith('data:')) return url;
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url)) throw new Error(`Externe Dateiverweise werden nicht unterstützt: ${url}`);
    const filename = decodeURIComponent(url.replace(/\\/g, '/').split('/').pop() || '').toLowerCase();
    const file = byName.get(filename);
    if (!file) throw new Error(`Zugehörige Datei fehlt: ${url}. Wähle sie zusammen mit der glTF-Datei aus.`);
    const objectUrl = URL.createObjectURL(file);
    urls.push(objectUrl);
    return objectUrl;
  });
  try {
    const loader = new GLTFLoader(manager);
    const data = await rootFile.arrayBuffer();
    const gltf = await loader.parseAsync(data, '');
    const root = gltf.scene;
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
    return { root, bounds, fingerprint: await fingerprint(files), filename: rootFile.name, modified: rootFile.lastModified, heightAt };
  } finally {
    urls.forEach((url) => URL.revokeObjectURL(url));
  }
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
