import * as ir from './index.ts';
import { matOf, vecOf } from './typeNodes.ts';
import { isScalar } from './typing.ts';

// Each family follows its contiguous range of IR kinds. The printer indexes
// these arrays directly. Only readers need the reverse lookup.
export const sampledNames = [
  'texture_1d',
  'texture_2d',
  'texture_2d_array',
  'texture_3d',
  'texture_cube',
  'texture_cube_array',
  'texture_multisampled_2d',
];

export const depthNames = [
  'texture_depth_2d',
  'texture_depth_2d_array',
  'texture_depth_cube',
  'texture_depth_cube_array',
  'texture_depth_multisampled_2d',
  'texture_external',
];

export const storageNames = [
  'texture_storage_1d',
  'texture_storage_2d',
  'texture_storage_2d_array',
  'texture_storage_3d',
];

function kinds(names: string[], first: number) {
  return Object.fromEntries(names.map((name, index) => [name, first + index]));
}

export const simple = /* @__PURE__ */ (() => ({
  bool: ir.bool,
  f32: ir.f32,
  f16: ir.f16,
  u32: ir.u32,
  i32: ir.i32,
  sampler: ir.sampler,
  sampler_comparison: ir.samplerComparison,
  ...kinds(depthNames, ir.textureDepth2d),
}))() as Record<string, ir.TypeNode>;

export const textures: Record<string, number> = /* @__PURE__ */ (() => ({
  ...kinds(sampledNames, ir.texture1dKind),
  ...kinds(storageNames, ir.textureStorage1dKind),
}))();

export function composite(name: string, basis: ir.TypeNode): ir.TypeNode | undefined {
  const match = /^(?:vec([234])([fiuh]?)|mat([234])x([234])([fh]?))$/.exec(name);
  if (!match) return;
  const suffix = match[2] ?? match[5];
  const component = suffix === 'h' ? ir.f16 : suffix ? simple[suffix + '32'] : basis;
  if (component === undefined || !isScalar(component)) return;
  if (match[1]) return vecOf(Number(match[1]) as 2 | 3 | 4, component);
  if (component === ir.f32 || component === ir.f16 || component === ir.abstractFloat)
    return matOf(Number(match[3]) as 2 | 3 | 4, Number(match[4]) as 2 | 3 | 4, component);
}
