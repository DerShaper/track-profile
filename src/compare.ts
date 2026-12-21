import * as THREE from 'three';

/**
 * Before/after comparison of two scans of the same place (for example the original and an edited version).
 *
 * Both scans get one relative morph target that moves every vertex straight up or down onto the other scan's
 * surface at the same x/z position. With the blend `t` (0 = original, 1 = edited), the original's vertices move
 * by `t` of their vertical difference and the edited scan's by `1 − t` of theirs, so both meshes lie on the same
 * linearly interpolated surface. The edited scan is drawn on top with opacity `t`, which fades the textures.
 */

export type HeightAt = (x: number, z: number) => number | null;

export interface MorphStats {
  /** Vertices that have a surface of the other scan above or below them. */
  covered: number;
  vertices: number;
  /** Largest upward (fill) and downward (cut) vertical move, in metres. */
  maxRaise: number;
  maxLower: number;
}

const BATCH = 20000;

/**
 * Terrain height shown at blend `t`: the linear blend of both scans. Where only one scan has a surface,
 * that scan's height (the edited one only once it is faded in).
 */
export function blendHeights(original: number | null, edited: number | null, t: number): number | null {
  if (t <= 0 || edited === null) return original;
  if (original === null) return edited;
  return original + t * (edited - original);
}

function meshesOf(root: THREE.Object3D): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  const seen = new Set<THREE.BufferGeometry>();
  root.updateMatrixWorld(true);
  root.traverse((object) => {
    // A geometry shared by several meshes can hold only one morph target; the first mesh defines it.
    if (object instanceof THREE.Mesh && !seen.has(object.geometry)) { seen.add(object.geometry); meshes.push(object); }
  });
  return meshes;
}

/** Normals of the geometry with the given positions, or null if the geometry has no normals. */
function normalsFor(geometry: THREE.BufferGeometry, positions: THREE.BufferAttribute): Float32Array | null {
  if (!geometry.getAttribute('normal')) return null;
  const temp = new THREE.BufferGeometry();
  temp.setAttribute('position', positions);
  if (geometry.index) temp.setIndex(geometry.index);
  temp.computeVertexNormals();
  return (temp.getAttribute('normal') as THREE.BufferAttribute).array as Float32Array;
}

/**
 * Add a morph target to every mesh under `root` that moves each vertex vertically (in world space) onto
 * the surface given by `heightAt`. Vertices without a surface of the other scan stay where they are.
 * Works in batches and yields to the browser between them; `onProgress` gets the finished fraction.
 */
export async function addHeightMorph(
  root: THREE.Object3D, heightAt: HeightAt, onProgress?: (fraction: number) => void, isCancelled?: () => boolean,
): Promise<MorphStats> {
  const meshes = meshesOf(root);
  const total = meshes.reduce((sum, mesh) => sum + (mesh.geometry.getAttribute('position')?.count ?? 0), 0);
  const stats: MorphStats = { covered: 0, vertices: total, maxRaise: 0, maxLower: 0 };
  const world = new THREE.Vector3();
  let done = 0;
  for (const mesh of meshes) {
    const geometry = mesh.geometry;
    const position = geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (!position) continue;
    // A world-space vertical move of 1 m expressed in the mesh's local coordinates.
    const inverse = new THREE.Matrix3().setFromMatrix4(mesh.matrixWorld).invert();
    const up = new THREE.Vector3(0, 1, 0).applyMatrix3(inverse);
    const delta = new Float32Array(position.count * 3);
    for (let i = 0; i < position.count; i++) {
      world.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
      const height = heightAt(world.x, world.z);
      if (height !== null && Number.isFinite(height)) {
        const dy = height - world.y;
        delta[i * 3] = up.x * dy; delta[i * 3 + 1] = up.y * dy; delta[i * 3 + 2] = up.z * dy;
        stats.covered++;
        if (dy > stats.maxRaise) stats.maxRaise = dy;
        if (-dy > stats.maxLower) stats.maxLower = -dy;
      }
      if (++done % BATCH === 0) {
        onProgress?.(done / total);
        await new Promise<void>((resolve) => setTimeout(resolve));
        if (isCancelled?.()) return stats;
      }
    }
    const morphed = new THREE.BufferAttribute(new Float32Array(position.count * 3), 3);
    for (let i = 0; i < position.count * 3; i++) morphed.array[i] = position.getComponent(Math.floor(i / 3), i % 3) + delta[i];
    geometry.morphAttributes.position = [new THREE.Float32BufferAttribute(delta, 3)];
    // Shading follows the moved surface: the normal change between the original and the moved shape.
    const before = normalsFor(geometry, position.clone());
    const after = normalsFor(geometry, morphed);
    if (before && after) {
      const normalDelta = new Float32Array(after.length);
      for (let i = 0; i < after.length; i++) normalDelta[i] = after[i] - before[i];
      geometry.morphAttributes.normal = [new THREE.Float32BufferAttribute(normalDelta, 3)];
    } else {
      delete geometry.morphAttributes.normal;
    }
    geometry.morphTargetsRelative = true;
    // Bounds include the morph target, so the moved surface is not culled.
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    mesh.updateMorphTargets();
    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) material.needsUpdate = true;
  }
  onProgress?.(1);
  return stats;
}

/** Remove the morph targets added by `addHeightMorph`. */
export function removeHeightMorph(root: THREE.Object3D): void {
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || !object.geometry.morphAttributes.position) return;
    object.geometry.morphAttributes = {};
    object.geometry.morphTargetsRelative = false;
    object.geometry.computeBoundingBox();
    object.geometry.computeBoundingSphere();
    object.updateMorphTargets();
    object.morphTargetInfluences = undefined;
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) material.needsUpdate = true;
  });
}

function setInfluence(root: THREE.Object3D, value: number): void {
  root.traverse((object) => {
    if (object instanceof THREE.Mesh && object.morphTargetInfluences?.length) object.morphTargetInfluences[0] = value;
  });
}

/**
 * Show the comparison at blend `t` (0 = original, 1 = edited): moves both surfaces and fades the edited
 * scan's textures in over the original. The edited scan is pulled slightly towards the camera so it wins
 * where both surfaces coincide.
 */
export function applyBlend(original: THREE.Object3D, edited: THREE.Object3D, t: number): void {
  const blend = Math.min(1, Math.max(0, t));
  setInfluence(original, blend);
  setInfluence(edited, 1 - blend);
  edited.visible = blend > 0;
  const opaque = blend >= 1;
  edited.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    object.renderOrder = 1;
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (material.transparent === opaque) material.needsUpdate = true;
      material.transparent = !opaque;
      material.opacity = blend;
      material.depthWrite = opaque;
      material.polygonOffset = true;
      material.polygonOffsetFactor = -2;
      material.polygonOffsetUnits = -2;
    }
  });
}
