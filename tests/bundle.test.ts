import { describe, expect, it } from 'vitest';
import { isBundle, readBundle, writeBundle } from '../src/bundle';
import { matchesScan } from '../src/scan';

describe('project bundle', () => {
  it('round-trips the project and the scan files', async () => {
    const big = new Uint8Array(300_000).map((_, i) => (i * 7) % 251);
    const files = [new File([big], 'Hang Scan.glb'), new File(['newmtl a\n'], 'Hang Scan.mtl')];
    const project = { version: 2, scanName: 'Hang Scan.glb', routes: [], scanModified: 1700000000000 };
    const fractions: number[] = [];
    const blob = await writeBundle(project, files, (f) => { fractions.push(f); });
    expect(fractions.at(-1)).toBe(1);
    const file = new File([blob], 'Projekt.trackprofile');
    expect(await isBundle(file)).toBe(true);
    expect(await isBundle(new File(['{"version":2}'], 'p.json'))).toBe(false);
    const read = await readBundle(file);
    expect(read.project).toEqual(project);
    expect(read.files.map((f) => f.name).sort()).toEqual(['Hang Scan.glb', 'Hang Scan.mtl']);
    const glb = read.files.find((f) => f.name.endsWith('.glb'))!;
    expect(new Uint8Array(await glb.arrayBuffer())).toEqual(big);
    expect(glb.lastModified).toBe(1700000000000);
  });

  it('keeps the comparison scan apart from the main scan', async () => {
    const blob = await writeBundle({ version: 2 }, [new File(['a'], 'scan.glb')], undefined, [new File(['bb'], 'scan.glb')]);
    const read = await readBundle(new File([blob], 'p.trackprofile'));
    expect(read.files.map((f) => f.size)).toEqual([1]);
    expect(read.compareFiles.map((f) => [f.name, f.size])).toEqual([['scan.glb', 2]]);
  });
});

describe('matchesScan', () => {
  it('accepts the same files or the same main file', () => {
    const scan = { fingerprint: 'a.gltf:1:aa|a.bin:2:bb', rootEntry: 'a.gltf:1:aa' };
    expect(matchesScan('a.gltf:1:aa|a.bin:2:bb', scan)).toBe(true);
    expect(matchesScan('a.gltf:1:aa|a.bin:2:bb|extra.png:3:cc', scan)).toBe(true);
    expect(matchesScan('b.glb:1:dd', scan)).toBe(false);
  });
});
