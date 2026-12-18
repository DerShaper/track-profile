import { describe, expect, it } from 'vitest';
import { objMaterialLibraries } from '../src/scan';

describe('objMaterialLibraries', () => {
  it('finds mtllib lines, including names with spaces', () => {
    const text = '# scan\nmtllib textured_output.mtl\nv 0 0 0\n  mtllib  Mein Scan.mtl  \r\nusemtl a\n';
    expect(objMaterialLibraries(text)).toEqual(['textured_output.mtl', 'Mein Scan.mtl']);
  });
  it('returns nothing without material libraries', () => {
    expect(objMaterialLibraries('v 0 0 0\nf 1 2 3\n')).toEqual([]);
  });
});
