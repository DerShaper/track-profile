import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { addHeightMorph, applyBlend, blendHeights, removeHeightMorph } from '../src/compare';

/** Flat 10 × 10 m plane at height 0, rotated so that its local Z axis points up (like a Z-up export). */
function plane(): { root: THREE.Group; mesh: THREE.Mesh } {
  const geometry = new THREE.PlaneGeometry(10, 10, 10, 10);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
  mesh.rotation.x = -Math.PI / 2;
  mesh.scale.setScalar(2);
  const root = new THREE.Group();
  root.add(mesh);
  root.updateMatrixWorld(true);
  return { root, mesh };
}

function worldHeights(mesh: THREE.Mesh, influence: number): number[] {
  const position = mesh.geometry.getAttribute('position');
  const delta = mesh.geometry.morphAttributes.position[0];
  const v = new THREE.Vector3();
  const d = new THREE.Vector3();
  return Array.from({ length: position.count }, (_, i) => {
    v.fromBufferAttribute(position, i).add(d.fromBufferAttribute(delta, i).multiplyScalar(influence));
    return v.applyMatrix4(mesh.matrixWorld).y;
  });
}

describe('comparison morph', () => {
  it('blends route heights like the morphed surface', () => {
    expect(blendHeights(2, 4, 0)).toBe(2);
    expect(blendHeights(2, 4, 0.25)).toBe(2.5);
    expect(blendHeights(2, 4, 1)).toBe(4);
    expect(blendHeights(2, null, 0.5)).toBe(2);
    expect(blendHeights(null, 4, 0.5)).toBe(4);
    expect(blendHeights(null, 4, 0)).toBeNull();
  });

  it('moves every vertex vertically onto the other surface, linearly with the blend', async () => {
    const { root, mesh } = plane();
    // Edited surface: a 1 m fill for x > 0, a 0.5 m cut elsewhere, nothing beyond z > 8.
    const stats = await addHeightMorph(root, (x, z) => (z > 8 ? null : x > 0 ? 1 : -0.5));
    expect(stats.maxRaise).toBeCloseTo(1);
    expect(stats.maxLower).toBeCloseTo(0.5);
    expect(stats.covered).toBeLessThan(stats.vertices);
    const position = mesh.geometry.getAttribute('position');
    const half = worldHeights(mesh, 0.5);
    const full = worldHeights(mesh, 1);
    const v = new THREE.Vector3();
    for (let i = 0; i < position.count; i++) {
      v.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
      const target = v.z > 8 ? 0 : v.x > 0 ? 1 : -0.5;
      expect(full[i]).toBeCloseTo(target, 5);
      expect(half[i]).toBeCloseTo(target / 2, 5);
    }
  });

  it('fades the edited scan in and removes the morph again', async () => {
    const a = plane();
    const b = plane();
    await addHeightMorph(a.root, () => 1);
    await addHeightMorph(b.root, () => 0);
    applyBlend(a.root, b.root, 0.25);
    expect(a.mesh.morphTargetInfluences?.[0]).toBe(0.25);
    expect(b.mesh.morphTargetInfluences?.[0]).toBe(0.75);
    const material = b.mesh.material as THREE.Material;
    expect(material.transparent).toBe(true);
    expect(material.opacity).toBe(0.25);
    applyBlend(a.root, b.root, 0);
    expect(b.root.visible).toBe(false);
    applyBlend(a.root, b.root, 1);
    expect(material.transparent).toBe(false);
    removeHeightMorph(a.root);
    expect(a.mesh.geometry.morphAttributes.position).toBeUndefined();
  });
});
