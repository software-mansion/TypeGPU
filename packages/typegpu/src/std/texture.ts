import {
  type WgslExternalTexture,
  type WgslStorageTexture,
  type WgslTexture,
} from '../data/texture.ts';
import { builtin, MissingCpuImplError } from '../core/function/dualImpl.ts';
import { WgslTypeError } from '../errors.ts';
import * as ir from '../wgsir/index.ts';
import { vecOf } from '../wgsir/typeNodes.ts';
import { bestConversion, type Signature } from '../wgsir/typing.ts';
import {
  type v2f,
  type v2i,
  type v2u,
  type v3f,
  type v3i,
  type v3u,
  type v4f,
  type v4i,
  type v4u,
} from '../data/wgslTypes.ts';
import { type StorageTextureFormats, type TextureFormats } from '../core/texture/textureFormats.ts';
import type { $internal, $repr } from '../shared/symbols.ts';
import type {
  texture1d,
  texture2d,
  texture2dArray,
  texture3d,
  textureCube,
  textureCubeArray,
  textureDepth2d,
  textureDepth2dArray,
  textureDepthCube,
  textureDepthCubeArray,
  textureDepthMultisampled2d,
  textureExternal,
  textureMultisampled2d,
  textureStorage1d,
  textureStorage2d,
  textureStorage2dArray,
  textureStorage3d,
} from '../data/texture.ts';
import type { comparisonSampler, sampler } from '../data/sampler.ts';
import { returns } from './signatures.ts';

const sampleCompareSignature = /* @__PURE__ */ returns(ir.f32);
const sampleColorSignature = /* @__PURE__ */ returns(/* @__PURE__ */ vecOf(4, ir.f32));
const textureCountSignature = /* @__PURE__ */ returns(ir.u32);

function sampleSignature(...argTypes: ir.TypeNode[]): Signature {
  // Depth textures are bare types. Sampled textures carry their component type.
  const texture = argTypes[0] as ir.TextureTypeNode;
  return { argTypes, returnType: typeof texture === 'number' ? ir.f32 : vecOf(4, ir.f32) };
}

function loadSignature(...argTypes: ir.TypeNode[]): Signature {
  const texture = argTypes[0] as ir.TextureTypeNode;
  if (typeof texture === 'number') {
    return { argTypes, returnType: texture === ir.textureExternal ? vecOf(4, ir.f32) : ir.f32 };
  }
  const format = texture[1];
  const component =
    typeof format === 'number'
      ? format
      : format.endsWith('uint')
        ? ir.u32
        : format.endsWith('sint')
          ? ir.i32
          : ir.f32;
  return { argTypes, returnType: vecOf(4, component) };
}

function dimensionsSignature(...argTypes: ir.TypeNode[]): Signature {
  const kind = ir.kindOf(argTypes[0] as ir.TypeNode);
  const returnType =
    kind === ir.texture1dKind || kind === ir.textureStorage1dKind
      ? ir.u32
      : vecOf(kind === ir.texture3dKind || kind === ir.textureStorage3dKind ? 3 : 2, ir.u32);
  return { argTypes, returnType };
}

function gatherSignature(...argTypes: ir.TypeNode[]): Signature {
  // Only the color overload takes a component before the texture.
  const depth =
    typeof argTypes[0] === 'number' &&
    argTypes[0] >= ir.textureDepth2d &&
    argTypes[0] <= ir.textureDepthMultisampled2d;
  const texture = argTypes[depth ? 0 : 1] as ir.DepthTextureTypeNode | ir.SampledTextureTypeNode;
  const kind = ir.kindOf(texture);
  if (!depth) {
    argTypes[0] = gatherIndex(argTypes[0] as ir.TypeNode);
  }
  if (
    kind === ir.texture2dArrayKind ||
    kind === ir.textureCubeArrayKind ||
    kind === ir.textureDepth2dArray ||
    kind === ir.textureDepthCubeArray
  ) {
    const index = depth ? 3 : 4;
    argTypes[index] = gatherIndex(argTypes[index] as ir.TypeNode);
  }
  return { argTypes, returnType: vecOf(4, typeof texture === 'number' ? ir.f32 : texture[1]) };
}

function gatherIndex(type: ir.TypeNode): ir.TypeNode {
  return bestConversion([type], [ir.u32, ir.i32])?.targetType ?? ir.u32;
}

function sampleCpu<T extends texture1d>(texture: T, sampler: sampler, coords: number): v4f;
function sampleCpu<T extends texture2d>(
  texture: T,
  sampler: sampler,
  coords: v2f,
  offset?: v2i,
): v4f;
function sampleCpu<T extends texture2dArray>(
  texture: T,
  sampler: sampler,
  coords: v2f,
  arrayIndex: number,
  offset?: v2i,
): v4f;
function sampleCpu<T extends texture3d | textureCube>(
  texture: T,
  sampler: sampler,
  coords: v3f,
): v4f;
function sampleCpu<T extends texture3d>(
  texture: T,
  sampler: sampler,
  coords: v3f,
  offset: v3i,
): v4f;
function sampleCpu<T extends textureCubeArray>(
  texture: T,
  sampler: sampler,
  coords: v3f,
  arrayIndex: number,
): v4f;
function sampleCpu<T extends textureDepth2d>(
  texture: T,
  sampler: sampler,
  coords: v2f,
  offset?: v2i,
): number;
function sampleCpu<T extends textureDepth2dArray>(
  texture: T,
  sampler: sampler,
  coords: v2f,
  arrayIndex: number,
  offset?: v2i,
): number;
function sampleCpu<T extends textureDepthCube>(
  texture: T,
  sampler: sampler,
  coords: v3f,
  arrayIndex?: number,
): number;
function sampleCpu(
  _texture: WgslTexture,
  _sampler: sampler,
  _coords: number | v2f | v3f,
  _offsetOrArrayIndex?: v2i | v3i | number,
  _maybeOffset?: v2i | v3i,
): v4f | number {
  throw new MissingCpuImplError(
    'Texture sampling relies on GPU resources and cannot be executed outside of a draw call',
  );
}

export const textureSample = /* @__PURE__ */ builtin(
  'textureSample',
  sampleSignature,
  sampleCpu,
  [3, 5],
);

function sampleBiasCpu<T extends texture1d>(
  texture: T,
  sampler: sampler,
  coords: number,
  bias: number,
): v4f;
function sampleBiasCpu<T extends texture2d>(
  texture: T,
  sampler: sampler,
  coords: v2f,
  bias: number,
  offset?: v2i,
): v4f;
function sampleBiasCpu<T extends texture2dArray>(
  texture: T,
  sampler: sampler,
  coords: v2f,
  arrayIndex: number,
  bias: number,
  offset?: v2i,
): v4f;
function sampleBiasCpu<T extends texture3d | textureCube>(
  texture: T,
  sampler: sampler,
  coords: v3f,
  bias: number,
  offset?: v3i,
): v4f;
function sampleBiasCpu<T extends textureCubeArray>(
  texture: T,
  sampler: sampler,
  coords: v3f,
  arrayIndex: number,
  bias: number,
): v4f;
function sampleBiasCpu(
  _texture: WgslTexture,
  _sampler: sampler,
  _coords: number | v2f | v3f,
  _biasOrArrayIndex: number,
  _biasOrOffset?: number | v2i | v3i,
  _maybeOffset?: v2i | v3i,
): v4f {
  throw new MissingCpuImplError(
    'Texture sampling with bias relies on GPU resources and cannot be executed outside of a draw call',
  );
}

export const textureSampleBias = /* @__PURE__ */ builtin(
  'textureSampleBias',
  sampleColorSignature,
  sampleBiasCpu,
  [4, 6],
);

function sampleLevelCpu<T extends texture1d>(
  texture: T,
  sampler: sampler,
  coords: number,
  level: number,
): v4f;
function sampleLevelCpu<T extends texture2d>(
  texture: T,
  sampler: sampler,
  coords: v2f,
  level: number,
): v4f;
function sampleLevelCpu<T extends texture2d>(
  texture: T,
  sampler: sampler,
  coords: v2f,
  level: number,
  offset: v2i,
): v4f;
function sampleLevelCpu<T extends texture2dArray>(
  texture: T,
  sampler: sampler,
  coords: v2f,
  arrayIndex: number,
  level: number,
): v4f;
function sampleLevelCpu<T extends texture2dArray>(
  texture: T,
  sampler: sampler,
  coords: v2f,
  arrayIndex: number,
  level: number,
  offset: v2i,
): v4f;
function sampleLevelCpu<T extends texture3d | textureCube>(
  texture: T,
  sampler: sampler,
  coords: v3f,
  level: number,
): v4f;
function sampleLevelCpu<T extends texture3d>(
  texture: T,
  sampler: sampler,
  coords: v3f,
  level: number,
  offset: v3i,
): v4f;
function sampleLevelCpu<T extends textureCubeArray>(
  texture: T,
  sampler: sampler,
  coords: v3f,
  arrayIndex: number,
  level: number,
): v4f;
function sampleLevelCpu<T extends textureDepth2d>(
  texture: T,
  sampler: sampler,
  coords: v2f,
  level: number,
): number;
function sampleLevelCpu<T extends textureDepth2d>(
  texture: T,
  sampler: sampler,
  coords: v2f,
  level: number,
  offset: v2i,
): number;
function sampleLevelCpu<T extends textureDepth2dArray>(
  texture: T,
  sampler: sampler,
  coords: v2f,
  arrayIndex: number,
  level: number,
): number;
function sampleLevelCpu<T extends textureDepth2dArray>(
  texture: T,
  sampler: sampler,
  coords: v2f,
  arrayIndex: number,
  level: number,
  offset: v2i,
): number;
function sampleLevelCpu<T extends textureDepthCube>(
  texture: T,
  sampler: sampler,
  coords: v3f,
  level: number,
): number;
function sampleLevelCpu<T extends textureCubeArray>(
  texture: T,
  sampler: sampler,
  coords: v3f,
  arrayIndex: number,
  level: number,
): number;
function sampleLevelCpu(
  _texture: WgslTexture,
  _sampler: sampler,
  _coords: number | v2f | v3f,
  _level: number,
  _offsetOrArrayIndex?: v2i | v3i | number,
  _maybeOffset?: v2i | v3i,
): v4f | number {
  throw new MissingCpuImplError(
    'Texture sampling relies on GPU resources and cannot be executed outside of a draw call',
  );
}

export const textureSampleLevel = /* @__PURE__ */ builtin(
  'textureSampleLevel',
  sampleSignature,
  sampleLevelCpu,
  [4, 6],
);

type PrimitiveToLoadedType = {
  f32: v4f;
  i32: v4i;
  u32: v4u;
};

type TexelFormatToInstanceType<T extends StorageTextureFormats> =
  TextureFormats[T]['vectorType'][typeof $repr];

function textureLoadCpu<T extends texture1d>(
  texture: T,
  coords: number,
  level: number,
): PrimitiveToLoadedType[T[typeof $internal]['type']];
function textureLoadCpu<T extends texture2d>(
  texture: T,
  coords: v2i | v2u,
  level: number,
): PrimitiveToLoadedType[T[typeof $internal]['type']];
function textureLoadCpu<T extends texture2dArray>(
  texture: T,
  coords: v2i | v2u,
  arrayIndex: number,
  level: number,
): PrimitiveToLoadedType[T[typeof $internal]['type']];
function textureLoadCpu<T extends texture3d>(
  texture: T,
  coords: v3i | v3u,
  level: number,
): PrimitiveToLoadedType[T[typeof $internal]['type']];
function textureLoadCpu<T extends textureMultisampled2d>(
  texture: T,
  coords: v2i | v2u,
  sampleIndex: number,
): PrimitiveToLoadedType[T[typeof $internal]['type']];
function textureLoadCpu<T extends textureDepth2d>(
  texture: T,
  coords: v2i | v2u,
  level: number,
): number;
function textureLoadCpu<T extends textureDepth2dArray>(
  texture: T,
  coords: v2i | v2u,
  arrayIndex: number,
  level: number,
): number;
function textureLoadCpu<T extends textureDepthMultisampled2d>(
  texture: T,
  coords: v2i | v2u,
  sampleIndex: number,
): number;
function textureLoadCpu<T extends textureExternal>(texture: T, coords: v2i | v2u): v4f;
function textureLoadCpu<T extends textureStorage1d>(
  texture: T,
  coords: number,
): TexelFormatToInstanceType<T[typeof $internal][0]>;
function textureLoadCpu<T extends textureStorage2d>(
  texture: T,
  coords: v2i | v2u,
): TexelFormatToInstanceType<T[typeof $internal][0]>;
function textureLoadCpu<T extends textureStorage2dArray>(
  texture: T,
  coords: v2i | v2u,
  arrayIndex: number,
): TexelFormatToInstanceType<T[typeof $internal][0]>;
function textureLoadCpu<T extends textureStorage3d>(
  texture: T,
  coords: v3i | v3u,
): TexelFormatToInstanceType<T[typeof $internal][0]>;
function textureLoadCpu(
  _texture: WgslTexture | WgslStorageTexture | WgslExternalTexture,
  _coords: number | v2i | v2u | v3i | v3u,
  _levelOrArrayIndex?: number,
): v4f | v4i | v4u | number {
  throw new MissingCpuImplError(
    '`textureLoad` relies on GPU resources and cannot be executed outside of a draw call',
  );
}

export const textureLoad = /* @__PURE__ */ builtin(
  'textureLoad',
  loadSignature,
  textureLoadCpu,
  [2, 4],
);

function textureStoreCpu<T extends textureStorage1d>(
  texture: T,
  coords: number,
  value: TexelFormatToInstanceType<T[typeof $internal][0]>,
): void;
function textureStoreCpu<T extends textureStorage2d>(
  texture: T,
  coords: v2i | v2u,
  value: TexelFormatToInstanceType<T[typeof $internal][0]>,
): void;
function textureStoreCpu<T extends textureStorage2dArray>(
  texture: T,
  coords: v2i | v2u,
  arrayIndex: number,
  value: TexelFormatToInstanceType<T[typeof $internal][0]>,
): void;
function textureStoreCpu<T extends textureStorage3d>(
  texture: T,
  coords: v3i | v3u,
  value: TexelFormatToInstanceType<T[typeof $internal][0]>,
): void;
function textureStoreCpu(
  _texture: WgslStorageTexture,
  _coords: number | v2i | v2u | v3i | v3u,
  _arrayIndexOrValue?: number | v4f | v4i | v4u,
  _maybeValue?: v4f | v4i | v4u,
): void {
  throw new MissingCpuImplError(
    '`textureStore` relies on GPU resources and cannot be executed outside of a draw call',
  );
}

export const textureStore = /* @__PURE__ */ builtin(
  'textureStore',
  (...args: ir.TypeNode[]): Signature => {
    const texture = args[0] as ir.StorageTextureTypeNode;
    if (texture[0] >= ir.textureStorage1dKind && texture[0] <= ir.textureStorage3dKind) {
      if (texture[2] === 'read') {
        throw new WgslTypeError(
          `\`textureStore\` requires a storage texture with 'write-only' or 'read-write' access, got 'read-only'.`,
        );
      }
    }
    return { argTypes: args, returnType: ir.voidType };
  },
  textureStoreCpu,
  [3, 4],
  /* sideEffects */ true,
);

function textureDimensionsCpu<T extends texture1d | textureStorage1d>(texture: T): number;
function textureDimensionsCpu<T extends texture1d>(texture: T, level: number): number;
function textureDimensionsCpu<
  T extends
    | texture2d
    | texture2dArray
    | textureCube
    | textureCubeArray
    | textureMultisampled2d
    | textureDepth2d
    | textureDepth2dArray
    | textureDepthCube
    | textureDepthCubeArray
    | textureDepthMultisampled2d
    | textureStorage2d
    | textureStorage2dArray
    | textureExternal,
>(texture: T): v2u;
function textureDimensionsCpu<
  T extends
    | texture2d
    | texture2dArray
    | textureCube
    | textureCubeArray
    | textureDepth2d
    | textureDepth2dArray
    | textureDepthCube
    | textureDepthCubeArray,
>(texture: T, level: number): v2u;
function textureDimensionsCpu<T extends texture3d | textureStorage3d>(texture: T): v3u;
function textureDimensionsCpu<T extends texture3d>(texture: T, level: number): v3u;
function textureDimensionsCpu(
  _texture: WgslTexture | WgslStorageTexture | WgslExternalTexture,
  _level?: number,
): number | v2u | v3u {
  throw new MissingCpuImplError(
    '`textureDimensions` relies on GPU resources and cannot be executed outside of a draw call',
  );
}

export const textureDimensions = /* @__PURE__ */ builtin(
  'textureDimensions',
  dimensionsSignature,
  textureDimensionsCpu,
  [1, 2],
);

type ArrayTexture =
  | texture2dArray
  | textureCubeArray
  | textureDepth2dArray
  | textureDepthCubeArray
  | textureStorage2dArray;

function textureNumLayersCpu<T extends ArrayTexture>(_texture: T): number {
  throw new MissingCpuImplError(
    '`textureNumLayers` relies on GPU resources and cannot be executed outside of a draw call',
  );
}

export const textureNumLayers = /* @__PURE__ */ builtin(
  'textureNumLayers',
  textureCountSignature,
  textureNumLayersCpu,
);

type MipmappedTexture =
  | texture1d
  | texture2d
  | texture2dArray
  | texture3d
  | textureCube
  | textureCubeArray
  | textureDepth2d
  | textureDepth2dArray
  | textureDepthCube
  | textureDepthCubeArray;

function textureNumLevelsCpu<T extends MipmappedTexture>(_texture: T): number {
  throw new MissingCpuImplError(
    '`textureNumLevels` relies on GPU resources and cannot be executed outside of a draw call',
  );
}

export const textureNumLevels = /* @__PURE__ */ builtin(
  'textureNumLevels',
  textureCountSignature,
  textureNumLevelsCpu,
);

function textureNumSamplesCpu<T extends textureMultisampled2d | textureDepthMultisampled2d>(
  _texture: T,
): number {
  throw new MissingCpuImplError(
    '`textureNumSamples` relies on GPU resources and cannot be executed outside of a draw call',
  );
}

export const textureNumSamples = /* @__PURE__ */ builtin(
  'textureNumSamples',
  textureCountSignature,
  textureNumSamplesCpu,
);

type Gather2dArgs<T extends texture2d = texture2d> = [
  component: number,
  texture: T,
  sampler: sampler,
  coords: v2f,
  offset?: v2i,
];
type Gather2dArrayArgs<T extends texture2dArray = texture2dArray> = [
  component: number,
  texture: T,
  sampler: sampler,
  coords: v2f,
  arrayIndex: number,
  offset?: v2i,
];
type GatherCubeArgs<T extends textureCube = textureCube> = [
  component: number,
  texture: T,
  sampler: sampler,
  coords: v3f,
];
type GatherCubeArrayArgs<T extends textureCubeArray = textureCubeArray> = [
  component: number,
  texture: T,
  sampler: sampler,
  coords: v3f,
  arrayIndex: number,
];
type GatherDepth2dArgs = [texture: textureDepth2d, sampler: sampler, coords: v2f, offset?: v2i];
type GatherDepth2dArrayArgs = [
  texture: textureDepth2dArray,
  sampler: sampler,
  coords: v2f,
  arrayIndex: number,
  offset?: v2i,
];
type GatherDepthCubeArgs = [texture: textureDepthCube, sampler: sampler, coords: v3f];
type GatherDepthCubeArrayArgs = [
  texture: textureDepthCubeArray,
  sampler: sampler,
  coords: v3f,
  arrayIndex: number,
];

type TextureGatherCpuArgs =
  | Gather2dArgs
  | Gather2dArrayArgs
  | GatherCubeArgs
  | GatherCubeArrayArgs
  | GatherDepth2dArgs
  | GatherDepth2dArrayArgs
  | GatherDepthCubeArgs
  | GatherDepthCubeArrayArgs;

type TextureGatherCpuFn = {
  <T extends texture2d>(
    ...args: Gather2dArgs<T>
  ): PrimitiveToLoadedType[T[typeof $internal]['type']];
  <T extends texture2dArray>(
    ...args: Gather2dArrayArgs<T>
  ): PrimitiveToLoadedType[T[typeof $internal]['type']];
  <T extends textureCube>(
    ...args: GatherCubeArgs<T>
  ): PrimitiveToLoadedType[T[typeof $internal]['type']];
  <T extends textureCubeArray>(
    ...args: GatherCubeArrayArgs<T>
  ): PrimitiveToLoadedType[T[typeof $internal]['type']];
  (...args: GatherDepth2dArgs): v4f;
  (...args: GatherDepth2dArrayArgs): v4f;
  (...args: GatherDepthCubeArgs): v4f;
  (...args: GatherDepthCubeArrayArgs): v4f;
};

export const textureGatherCpu: TextureGatherCpuFn = (..._args: TextureGatherCpuArgs): v4f => {
  throw new Error(
    'Texture gather relies on GPU resources and cannot be executed outside of a draw call',
  );
};

export const textureGather = /* @__PURE__ */ builtin(
  'textureGather',
  gatherSignature,
  textureGatherCpu,
  [3, 6],
);

function textureGatherCompareCpu<T extends textureDepth2d>(
  texture: T,
  sampler: comparisonSampler,
  coords: v2f,
  depthRef: number,
  offset?: v2i,
): v4f;
function textureGatherCompareCpu<T extends textureDepth2dArray>(
  texture: T,
  sampler: comparisonSampler,
  coords: v2f,
  arrayIndex: number,
  depthRef: number,
  offset?: v2i,
): v4f;
function textureGatherCompareCpu<T extends textureDepthCube>(
  texture: T,
  sampler: comparisonSampler,
  coords: v3f,
  depthRef: number,
): v4f;
function textureGatherCompareCpu<T extends textureDepthCubeArray>(
  texture: T,
  sampler: comparisonSampler,
  coords: v3f,
  arrayIndex: number,
  depthRef: number,
): v4f;
function textureGatherCompareCpu(
  _texture: WgslTexture,
  _sampler: comparisonSampler,
  _coords: v2f | v3f,
  _depthRefOrArrayIndex: number,
  _depthRefOrOffset?: number | v2i,
  _maybeOffset?: v2i,
): v4f {
  throw new MissingCpuImplError(
    '`textureGatherCompare` relies on GPU resources and cannot be executed outside of a draw call',
  );
}

export const textureGatherCompare = /* @__PURE__ */ builtin(
  'textureGatherCompare',
  gatherSignature,
  textureGatherCompareCpu,
  [4, 6],
);

function textureSampleCompareCpu<T extends textureDepth2d>(
  texture: T,
  sampler: comparisonSampler,
  coords: v2f,
  depthRef: number,
): number;
function textureSampleCompareCpu<T extends textureDepth2d>(
  texture: T,
  sampler: comparisonSampler,
  coords: v2f,
  depthRef: number,
  offset: v2i,
): number;
function textureSampleCompareCpu<T extends textureDepth2dArray>(
  texture: T,
  sampler: comparisonSampler,
  coords: v2f,
  arrayIndex: number,
  depthRef: number,
): number;
function textureSampleCompareCpu<T extends textureDepth2dArray>(
  texture: T,
  sampler: comparisonSampler,
  coords: v2f,
  arrayIndex: number,
  depthRef: number,
  offset: v2i,
): number;
function textureSampleCompareCpu<T extends textureDepthCube>(
  texture: T,
  sampler: comparisonSampler,
  coords: v3f,
  depthRef: number,
): number;
function textureSampleCompareCpu<T extends textureDepthCubeArray>(
  texture: T,
  sampler: comparisonSampler,
  coords: v3f,
  arrayIndex: number,
  depthRef: number,
): number;
function textureSampleCompareCpu(
  _texture: WgslTexture,
  _sampler: comparisonSampler,
  _coords: v2f | v3f,
  _depthRefOrArrayIndex: number,
  _depthRefOrOffset?: number | v2i,
  _maybeOffset?: v2i,
): number {
  throw new MissingCpuImplError(
    'Texture comparison sampling relies on GPU resources and cannot be executed outside of a draw call',
  );
}

export const textureSampleCompare = /* @__PURE__ */ builtin(
  'textureSampleCompare',
  sampleCompareSignature,
  textureSampleCompareCpu,
  [4, 6],
);

function textureSampleCompareLevelCpu<T extends textureDepth2d>(
  texture: T,
  sampler: comparisonSampler,
  coords: v2f,
  depthRef: number,
): number;
function textureSampleCompareLevelCpu<T extends textureDepth2d>(
  texture: T,
  sampler: comparisonSampler,
  coords: v2f,
  depthRef: number,
  offset: v2i,
): number;
function textureSampleCompareLevelCpu<T extends textureDepth2dArray>(
  texture: T,
  sampler: comparisonSampler,
  coords: v2f,
  arrayIndex: number,
  depthRef: number,
): number;
function textureSampleCompareLevelCpu<T extends textureDepth2dArray>(
  texture: T,
  sampler: comparisonSampler,
  coords: v2f,
  arrayIndex: number,
  depthRef: number,
  offset: v2i,
): number;
function textureSampleCompareLevelCpu<T extends textureDepthCube>(
  texture: T,
  sampler: comparisonSampler,
  coords: v3f,
  depthRef: number,
): number;
function textureSampleCompareLevelCpu<T extends textureDepthCubeArray>(
  texture: T,
  sampler: comparisonSampler,
  coords: v3f,
  arrayIndex: number,
  depthRef: number,
): number;
function textureSampleCompareLevelCpu(
  _texture: WgslTexture,
  _sampler: comparisonSampler,
  _coords: v2f | v3f,
  _depthRefOrArrayIndex: number,
  _depthRefOrOffset?: number | v2i,
  _maybeOffset?: v2i,
): number {
  throw new MissingCpuImplError(
    'Texture comparison sampling with level relies on GPU resources and cannot be executed outside of a draw call',
  );
}

export const textureSampleCompareLevel = /* @__PURE__ */ builtin(
  'textureSampleCompareLevel',
  sampleCompareSignature,
  textureSampleCompareLevelCpu,
  [4, 6],
);

function textureSampleBaseClampToEdgeCpu<T extends texture2d | textureExternal>(
  _texture: T,
  _sampler: sampler,
  _coords: v2f,
): v4f {
  throw new MissingCpuImplError(
    'Texture sampling with base clamp to edge is not supported outside of GPU mode.',
  );
}

function sampleGradCpu<T extends texture2d>(
  texture: T,
  sampler: sampler,
  coords: v2f,
  ddx: v2f,
  ddy: v2f,
): v4f;
function sampleGradCpu<T extends texture2d>(
  texture: T,
  sampler: sampler,
  coords: v2f,
  ddx: v2f,
  ddy: v2f,
  offset: v2i,
): v4f;
function sampleGradCpu<T extends texture2dArray>(
  texture: T,
  sampler: sampler,
  coords: v2f,
  arrayIndex: number,
  ddx: v2f,
  ddy: v2f,
): v4f;
function sampleGradCpu<T extends texture2dArray>(
  texture: T,
  sampler: sampler,
  coords: v2f,
  arrayIndex: number,
  ddx: v2f,
  ddy: v2f,
  offset: v2i,
): v4f;
function sampleGradCpu<T extends texture3d>(
  texture: T,
  sampler: sampler,
  coords: v3f,
  ddx: v3f,
  ddy: v3f,
): v4f;
function sampleGradCpu<T extends texture3d>(
  texture: T,
  sampler: sampler,
  coords: v3f,
  ddx: v3f,
  ddy: v3f,
  offset: v3i,
): v4f;
function sampleGradCpu<T extends textureCube>(
  texture: T,
  sampler: sampler,
  coords: v3f,
  ddx: v3f,
  ddy: v3f,
): v4f;
function sampleGradCpu<T extends textureCubeArray>(
  texture: T,
  sampler: sampler,
  coords: v3f,
  arrayIndex: number,
  ddx: v3f,
  ddy: v3f,
): v4f;
function sampleGradCpu(
  _texture: WgslTexture,
  _sampler: sampler,
  _coords: v2f | v3f,
  _ddxOrArrayIndex: v2f | v3f | number,
  _ddyOrDdx?: v2f | v3f,
  _offsetOrDdy?: v2i | v3i | v2f | v3f,
  _maybeOffset?: v2i | v3i,
): v4f {
  throw new MissingCpuImplError(
    'Texture sampling with gradients relies on GPU resources and cannot be executed outside of a draw call',
  );
}

export const textureSampleGrad = /* @__PURE__ */ builtin(
  'textureSampleGrad',
  sampleColorSignature,
  sampleGradCpu,
  [5, 7],
);

export const textureSampleBaseClampToEdge = /* @__PURE__ */ builtin(
  'textureSampleBaseClampToEdge',
  sampleColorSignature,
  textureSampleBaseClampToEdgeCpu,
  3,
);
