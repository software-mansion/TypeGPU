import * as ir from './index.ts';
import { matOf, vecOf } from './typeNodes.ts';
import { isScalar } from './typing.ts';

// Shared by the WGSL parser and the shell signature reader.
export const simple: Record<string, ir.TypeNode> = {
  bool: ir.bool,
  f32: ir.f32,
  f16: ir.f16,
  u32: ir.u32,
  i32: ir.i32,
  sampler: ir.sampler,
  sampler_comparison: ir.samplerComparison,
  texture_depth_2d: ir.textureDepth2d,
  texture_depth_2d_array: ir.textureDepth2dArray,
  texture_depth_cube: ir.textureDepthCube,
  texture_depth_cube_array: ir.textureDepthCubeArray,
  texture_depth_multisampled_2d: ir.textureDepthMultisampled2d,
  texture_external: ir.textureExternal,
};

export const textures: Record<string, number> = {
  texture_1d: ir.texture1dKind,
  texture_2d: ir.texture2dKind,
  texture_2d_array: ir.texture2dArrayKind,
  texture_3d: ir.texture3dKind,
  texture_cube: ir.textureCubeKind,
  texture_cube_array: ir.textureCubeArrayKind,
  texture_multisampled_2d: ir.textureMultisampled2dKind,
  texture_storage_1d: ir.textureStorage1dKind,
  texture_storage_2d: ir.textureStorage2dKind,
  texture_storage_2d_array: ir.textureStorage2dArrayKind,
  texture_storage_3d: ir.textureStorage3dKind,
};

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
