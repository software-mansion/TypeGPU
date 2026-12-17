export const TAG_TYPE = 256;
export const TAG_ATTRIBUTE = 512;

export const abstractInt = 256; // TAG_TYPE | 0 (and so on)
export const abstractFloat = 257;
export const f32 = 258;
export const i32 = 259;
export const u32 = 260;
export const f16 = 261;
export const bool = 262;
// The return type of functions that don't return anything. Not a WGSL type,
// the flattener omits it from function signatures.
export const voidType = 263;
// e.g. [vec2Kind, f32]
// Keep vec2Kind..vec4Kind contiguous and in order, `isVectorType` relies on a range check.
export const vec2Kind = 288; // TAG_TYPE | 32 (and so on)
export const vec3Kind = 289;
export const vec4Kind = 290;
// e.g. [mat2x2Kind, f32]
// Keep mat2x2Kind..mat4x4Kind contiguous and in order, `isMatrixType` relies on a range check.
export const mat2x2Kind = 320; // TAG_TYPE | 64 (and so on)
export const mat2x3Kind = 321;
export const mat2x4Kind = 322;
export const mat3x2Kind = 323;
export const mat3x3Kind = 324;
export const mat3x4Kind = 325;
export const mat4x2Kind = 326;
export const mat4x3Kind = 327;
export const mat4x4Kind = 328;
// e.g. [structKind, 'Boid', [['pos', [vec3Kind, f32], []], ['vel', [vec3Kind, f32], [[alignKind, 16]]]]]
export const structKind = 352; // TAG_TYPE | 96 (and so on)
// e.g. [arrayKind, f32, 16], an element count of 0 means a runtime-sized array
export const arrayKind = 353;
// e.g. [atomicKind, u32], or [atomicKind, [vec2Kind, u32]] with the 'atomic-vec2u-min-max' feature
export const atomicKind = 354;
// e.g. [ptrKind, 'storage', f32, 'read_write']
export const ptrKind = 355;
// References a definition outside of the IR by its identifier, e.g. a struct or a function
// declared in raw WGSL brought in by the user. Valid in type positions, and (down the road)
// anywhere else a definition can be referenced. The identifier is fixed, so the naming process
// reserves it before generating any names. e.g. [externalNameKind, 'LightSource']
export const externalNameKind = 356;
// Wraps a type that's part of the language, signaling that its declaration must not be emitted,
// e.g. the result struct of `frexp`. The wrapped node carries the full type information.
// e.g. [intrinsicTypeKind, [structKind, '__frexp_result_f32', [...]]]
export const intrinsicTypeKind = 357;
// Untyped bytes, viewed through `std.bufferView` and `std.bufferArrayView`.
// e.g. [bufferKind, 1024], a byte size of 0 means a runtime-sized buffer
export const bufferKind = 358;
// e.g. [texture2dKind, f32]
// Keep texture1dKind..textureMultisampled2dKind contiguous, so sampled textures can be told apart
// with a range check.
export const texture1dKind = 384; // TAG_TYPE | 128 (and so on)
export const texture2dKind = 385;
export const texture2dArrayKind = 386;
export const texture3dKind = 387;
export const textureCubeKind = 388;
export const textureCubeArrayKind = 389;
export const textureMultisampled2dKind = 390;
// Depth textures have no parameters, so they're bare numbers (like scalars)
// Keep textureDepth2d..textureDepthMultisampled2d contiguous, so depth textures can be told apart
// with a range check.
export const textureDepth2d = 391;
export const textureDepth2dArray = 392;
export const textureDepthCube = 393;
export const textureDepthCubeArray = 394;
export const textureDepthMultisampled2d = 395;
export const textureExternal = 396;
// e.g. [textureStorage2dKind, 'rgba8unorm', 'write']
// Keep textureStorage1dKind..textureStorage3dKind contiguous, so storage textures can be told apart
// with a range check.
export const textureStorage1dKind = 416; // TAG_TYPE | 160 (and so on)
export const textureStorage2dKind = 417;
export const textureStorage2dArrayKind = 418;
export const textureStorage3dKind = 419;
export const sampler = 448; // TAG_TYPE | 192 (and so on)
export const samplerComparison = 449;

// e.g. [alignKind, 16]
export const alignKind = 512; // TAG_ATTRIBUTE | 0 (and so on)
export const sizeKind = 513;
export const locationKind = 514;
// e.g. [interpolateKind, 'flat', 'either']
export const interpolateKind = 515;
// e.g. [builtinKind, 'position']
export const builtinKind = 516;
export const invariant = 517;

export type IRNode = readonly [/*kind*/ number, ...unknown[]] | /*kind*/ number;

export type ScalarTypeNode = typeof f32 | typeof u32 | typeof i32 | typeof f16 | typeof bool;

export type VectorTypeNode = readonly [
  typeof vec2Kind | typeof vec3Kind | typeof vec4Kind,
  ScalarTypeNode?,
];

export type MatrixTypeNode = readonly [
  (
    | typeof mat2x2Kind
    | typeof mat2x3Kind
    | typeof mat2x4Kind
    | typeof mat3x2Kind
    | typeof mat3x3Kind
    | typeof mat3x4Kind
    | typeof mat4x2Kind
    | typeof mat4x3Kind
    | typeof mat4x4Kind
  ),
  (typeof f32 | typeof f16)?,
];

export type AbstractTypeNode =
  | typeof abstractInt
  | typeof abstractFloat
  | readonly [typeof vec2Kind | typeof vec3Kind | typeof vec4Kind];

export type StructMemberNode = readonly [
  name: string,
  type: TypeNode,
  attributes: readonly AttributeNode[],
];

/**
 * Struct names are only suggestions, just like they are for TypeGPU structs. Members typed as
 * a struct reference its node directly, and the flattening process replaces each distinct struct
 * node with a unique name of its choosing (ideally based on `nameHint`).
 */
export type StructTypeNode = readonly [
  typeof structKind,
  nameHint: string | undefined,
  members: readonly StructMemberNode[],
];

export type ArrayTypeNode = readonly [
  typeof arrayKind,
  elementType: TypeNode,
  /** 0 means runtime-sized */
  elementCount: number,
];

export type BufferTypeNode = readonly [
  typeof bufferKind,
  /** 0 means runtime-sized */
  byteSize: number,
];

export type AtomicTypeNode = readonly [
  typeof atomicKind,
  typeof i32 | typeof u32 | readonly [typeof vec2Kind, typeof u32],
];

// Operands that are WGSL tokens are kept in their WGSL spelling.
export type AddressSpace =
  | 'function'
  | 'private'
  | 'workgroup'
  | 'uniform'
  | 'storage'
  | 'handle'
  | 'immediate';
export type AccessMode = 'read' | 'write' | 'read_write';

export type PtrTypeNode = readonly [
  typeof ptrKind,
  addressSpace: AddressSpace,
  inner: TypeNode,
  access: AccessMode,
];

export type SampledTextureTypeNode = readonly [
  (
    | typeof texture1dKind
    | typeof texture2dKind
    | typeof texture2dArrayKind
    | typeof texture3dKind
    | typeof textureCubeKind
    | typeof textureCubeArrayKind
    | typeof textureMultisampled2dKind
  ),
  sampleType: typeof f32 | typeof i32 | typeof u32,
];

export type DepthTextureTypeNode =
  | typeof textureDepth2d
  | typeof textureDepth2dArray
  | typeof textureDepthCube
  | typeof textureDepthCubeArray
  | typeof textureDepthMultisampled2d;

export type StorageTextureTypeNode = readonly [
  (
    | typeof textureStorage1dKind
    | typeof textureStorage2dKind
    | typeof textureStorage2dArrayKind
    | typeof textureStorage3dKind
  ),
  /** WGSL texel format, e.g. 'rgba8unorm' */
  format: string,
  access: AccessMode,
];

export type TextureTypeNode =
  | SampledTextureTypeNode
  | DepthTextureTypeNode
  | StorageTextureTypeNode
  | typeof textureExternal;

export type SamplerTypeNode = typeof sampler | typeof samplerComparison;

export type VoidTypeNode = typeof voidType;

export type ExternalNameNode = readonly [typeof externalNameKind, identifier: string];

/**
 * A type that's part of the language, so its declaration is never emitted. Predeclared structs
 * that can't be spelled out in WGSL (e.g. the result of `frexp`) also mean the flattener has to
 * rely on type inference wherever the type would appear (e.g. `let r = frexp(x);`).
 *
 * Wrapped structs use the type's name in the WGSL spec as their name hint,
 * e.g. `'__frexp_result_vec2_f32'` or `'__atomic_compare_exchange_result<i32>'`.
 */
export type IntrinsicTypeNode = readonly [typeof intrinsicTypeKind, inner: TypeNode];

export type TypeNode =
  | VoidTypeNode
  | ScalarTypeNode
  | AbstractTypeNode
  | VectorTypeNode
  | MatrixTypeNode
  | StructTypeNode
  | ArrayTypeNode
  | AtomicTypeNode
  | BufferTypeNode
  | PtrTypeNode
  | ExternalNameNode
  | IntrinsicTypeNode
  | TextureTypeNode
  | SamplerTypeNode;

export type InterpolationType = 'perspective' | 'linear' | 'flat';
export type InterpolationSampling = 'center' | 'centroid' | 'sample' | 'first' | 'either';

export type AttributeNode =
  | readonly [typeof alignKind | typeof sizeKind | typeof locationKind, value: number]
  | readonly [typeof interpolateKind, type: InterpolationType, sampling?: InterpolationSampling]
  | readonly [typeof builtinKind, name: string]
  | typeof invariant;

/**
 * Returns the IR node attached to a schema (or any other value) under the `'~wgsir'` key.
 * The key is intentionally left out of the public schema types.
 */
export function nodeOf(value: unknown): TypeNode | undefined {
  return (value as { '~wgsir'?: TypeNode } | undefined)?.['~wgsir'];
}

export function isScalarType(typeNode: IRNode): typeNode is ScalarTypeNode {
  return (
    typeNode === f32 ||
    typeNode === i32 ||
    typeNode === u32 ||
    typeNode === f16 ||
    typeNode === bool
  );
}

export function isVectorType(typeNode: IRNode): typeNode is VectorTypeNode {
  if (typeof typeNode !== 'object') {
    return false;
  }

  const nodeKind = typeNode[0];
  return nodeKind >= vec2Kind && nodeKind <= vec4Kind;
}

export function isMatrixType(typeNode: IRNode): typeNode is MatrixTypeNode {
  if (typeof typeNode !== 'object') {
    return false;
  }

  const nodeKind = typeNode[0];
  return nodeKind >= mat2x2Kind && nodeKind <= mat4x4Kind;
}

export function getScalarBasis(typeNode: IRNode): ScalarTypeNode | undefined {
  if (isScalarType(typeNode)) {
    return typeNode;
  }

  if (
    (isVectorType(typeNode) || isMatrixType(typeNode)) &&
    typeNode[1] !== undefined &&
    isScalarType(typeNode[1])
  ) {
    return typeNode[1];
  }

  return undefined;
}
