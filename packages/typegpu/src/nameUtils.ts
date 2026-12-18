import { DEV } from './shared/env.ts';

export const bannedTokens = new Set([
  // keywords
  'alias',
  'break',
  'case',
  'const',
  'const_assert',
  'continue',
  'continuing',
  'default',
  'diagnostic',
  'discard',
  'else',
  'enable',
  'false',
  'fn',
  'for',
  'if',
  'let',
  'loop',
  'override',
  'requires',
  'return',
  'struct',
  'switch',
  'true',
  'var',
  'while',
  // reserved words
  'NULL',
  'Self',
  'abstract',
  'active',
  'alignas',
  'alignof',
  'as',
  'asm',
  'asm_fragment',
  'async',
  'attribute',
  'auto',
  'await',
  'become',
  'cast',
  'catch',
  'class',
  'co_await',
  'co_return',
  'co_yield',
  'coherent',
  'column_major',
  'common',
  'compile',
  'compile_fragment',
  'concept',
  'const_cast',
  'consteval',
  'constexpr',
  'constinit',
  'crate',
  'debugger',
  'decltype',
  'delete',
  'demote',
  'demote_to_helper',
  'do',
  'dynamic_cast',
  'enum',
  'explicit',
  'export',
  'extends',
  'extern',
  'external',
  'fallthrough',
  'filter',
  'final',
  'finally',
  'friend',
  'from',
  'fxgroup',
  'get',
  'goto',
  'groupshared',
  'highp',
  'impl',
  'implements',
  'import',
  'inline',
  'instanceof',
  'interface',
  'layout',
  'lowp',
  'macro',
  'macro_rules',
  'match',
  'mediump',
  'meta',
  'mod',
  'module',
  'move',
  'mut',
  'mutable',
  'namespace',
  'new',
  'nil',
  'noexcept',
  'noinline',
  'nointerpolation',
  'non_coherent',
  'noncoherent',
  'noperspective',
  'null',
  'nullptr',
  'of',
  'operator',
  'package',
  'packoffset',
  'partition',
  'pass',
  'patch',
  'pixelfragment',
  'precise',
  'precision',
  'premerge',
  'priv',
  'protected',
  'pub',
  'public',
  'readonly',
  'ref',
  'regardless',
  'register',
  'reinterpret_cast',
  'require',
  'resource',
  'restrict',
  'self',
  'set',
  'shared',
  'sizeof',
  'smooth',
  'snorm',
  'static',
  'static_assert',
  'static_cast',
  'std',
  'subroutine',
  'super',
  'target',
  'template',
  'this',
  'thread_local',
  'throw',
  'trait',
  'try',
  'type',
  'typedef',
  'typeid',
  'typename',
  'typeof',
  'union',
  'unless',
  'unorm',
  'unsafe',
  'unsized',
  'use',
  'using',
  'varying',
  'virtual',
  'volatile',
  'wgsl',
  'where',
  'with',
  'writeonly',
  'yield',
  // Keywords that should be reserved
  'sampler',
  'uniform',
  'storage',
]);

/**
 * Predeclared enumerants that appear as template parameters, e.g. `var<storage, read_write>` or
 * `texture_storage_2d<rgba8unorm, write>`. A module-scope or local declaration with one of these names
 * would shadow the enumerant, so a template using it would refer to the declaration instead.
 * Unlike `bannedTokens`, these remain valid as struct member names, which never shadow anything.
 */
export const templateEnumerants = new Set([
  // address spaces
  'function',
  'private',
  'workgroup',
  'uniform',
  'storage',
  'immediate',
  // access modes
  'read',
  'write',
  'read_write',
  // texel formats
  'rgba8unorm',
  'rgba8snorm',
  'rgba8uint',
  'rgba8sint',
  'rgba16unorm',
  'rgba16snorm',
  'rgba16uint',
  'rgba16sint',
  'rgba16float',
  'rg8unorm',
  'rg8snorm',
  'rg8uint',
  'rg8sint',
  'rg16unorm',
  'rg16snorm',
  'rg16uint',
  'rg16sint',
  'rg16float',
  'r8unorm',
  'r8snorm',
  'r8uint',
  'r8sint',
  'r16unorm',
  'r16snorm',
  'r16uint',
  'r16sint',
  'r16float',
  'r32uint',
  'r32sint',
  'r32float',
  'rg32uint',
  'rg32sint',
  'rg32float',
  'rgba32uint',
  'rgba32sint',
  'rgba32float',
  'bgra8unorm',
  'rgb10a2unorm',
  'rgb10a2uint',
  'rg11b10ufloat',
]);

/** Indexed by `kind - texture1dKind`: sampled, then depth textures, then `textureExternal` */
export const textureNames = [
  'texture_1d',
  'texture_2d',
  'texture_2d_array',
  'texture_3d',
  'texture_cube',
  'texture_cube_array',
  'texture_multisampled_2d',
  'texture_depth_2d',
  'texture_depth_2d_array',
  'texture_depth_cube',
  'texture_depth_cube_array',
  'texture_depth_multisampled_2d',
  'texture_external',
];

export const storageTextureNames = [
  'texture_storage_1d',
  'texture_storage_2d',
  'texture_storage_2d_array',
  'texture_storage_3d',
];

/** Builtins that return a value but aren't `@must_use`, so they can be called as a statement */
export const atomicUpdates = [
  'atomicAdd',
  'atomicSub',
  'atomicMax',
  'atomicMin',
  'atomicAnd',
  'atomicOr',
  'atomicXor',
  'atomicExchange',
  'atomicCompareExchangeWeak',
];

// In IR kind order, starting at mat2x2Kind and vec2Kind respectively.
export const matrixNames = [
  'mat2x2',
  'mat2x3',
  'mat2x4',
  'mat3x2',
  'mat3x3',
  'mat3x4',
  'mat4x2',
  'mat4x3',
  'mat4x4',
];
export const vectorNames = ['vec2', 'vec3', 'vec4'];

// Spreading the shared lists must not retain all WGSL builtins in data-only bundles.
export const builtins = /* @__PURE__ */ createBuiltins();

function createBuiltins() {
  return new Set([
    // constructors
    'array',
    'bool',
    'f16',
    'f32',
    'i32',
    'u32',
    ...matrixNames,
    ...vectorNames,
    // predeclared type aliases
    'vec2f',
    'vec3f',
    'vec4f',
    'vec2i',
    'vec3i',
    'vec4i',
    'vec2u',
    'vec3u',
    'vec4u',
    'vec2h',
    'vec3h',
    'vec4h',
    'mat2x2f',
    'mat2x3f',
    'mat2x4f',
    'mat3x2f',
    'mat3x3f',
    'mat3x4f',
    'mat4x2f',
    'mat4x3f',
    'mat4x4f',
    'mat2x2h',
    'mat2x3h',
    'mat2x4h',
    'mat3x2h',
    'mat3x3h',
    'mat3x4h',
    'mat4x2h',
    'mat4x3h',
    'mat4x4h',
    // other predeclared types and type-generators
    'atomic',
    'ptr',
    'sampler_comparison',
    ...textureNames,
    ...storageTextureNames,
    // bitcast
    'bitcast',
    // logical
    'all',
    'any',
    'select',
    // array
    'arrayLength',
    // buffer view
    'buffer',
    'bufferArrayView',
    'bufferLength',
    'bufferView',
    // numeric
    'abs',
    'acos',
    'acosh',
    'asin',
    'asinh',
    'atan',
    'atanh',
    'atan2',
    'ceil',
    'clamp',
    'cos',
    'cosh',
    'countLeadingZeros',
    'countOneBits',
    'countTrailingZeros',
    'cross',
    'degrees',
    'determinant',
    'distance',
    'dot',
    'dot4U8Packed',
    'dot4I8Packed',
    'exp',
    'exp2',
    'extractBits',
    'faceForward',
    'firstLeadingBit',
    'firstTrailingBit',
    'floor',
    'fma',
    'fract',
    'frexp',
    'insertBits',
    'inverseSqrt',
    'ldexp',
    'length',
    'log',
    'log2',
    'max',
    'min',
    'mix',
    'modf',
    'normalize',
    'pow',
    'quantizeToF16',
    'radians',
    'reflect',
    'refract',
    'reverseBits',
    'round',
    'saturate',
    'sign',
    'sin',
    'sinh',
    'smoothstep',
    'sqrt',
    'step',
    'tan',
    'tanh',
    'transpose',
    'trunc',
    // derivative
    'dpdx',
    'dpdxCoarse',
    'dpdxFine',
    'dpdy',
    'dpdyCoarse',
    'dpdyFine',
    'fwidth',
    'fwidthCoarse',
    'fwidthFine',
    // texture
    'textureDimensions',
    'textureGather',
    'textureGatherCompare',
    'textureLoad',
    'textureNumLayers',
    'textureNumLevels',
    'textureNumSamples',
    'textureSample',
    'textureSampleBias',
    'textureSampleCompare',
    'textureSampleCompareLevel',
    'textureSampleGrad',
    'textureSampleLevel',
    'textureSampleBaseClampToEdge',
    'textureStore',
    // atomic
    'atomicLoad',
    'atomicStore',
    ...atomicUpdates,
    'atomicStoreMin',
    'atomicStoreMax',
    // data packing
    'pack4x8snorm',
    'pack4x8unorm',
    'pack4xI8',
    'pack4xU8',
    'pack4xI8Clamp',
    'pack4xU8Clamp',
    'pack2x16snorm',
    'pack2x16unorm',
    'pack2x16float',
    // data unpacking
    'unpack4x8snorm',
    'unpack4x8unorm',
    'unpack4xI8',
    'unpack4xU8',
    'unpack2x16snorm',
    'unpack2x16unorm',
    'unpack2x16float',
    // synchronization
    'storageBarrier',
    'textureBarrier',
    'workgroupBarrier',
    'workgroupUniformLoad',
    // subgroup
    'subgroupAdd',
    'subgroupExclusiveAdd',
    'subgroupInclusiveAdd',
    'subgroupAll',
    'subgroupAnd',
    'subgroupAny',
    'subgroupBallot',
    'subgroupBroadcast',
    'subgroupBroadcastFirst',
    'subgroupElect',
    'subgroupMax',
    'subgroupMin',
    'subgroupMul',
    'subgroupExclusiveMul',
    'subgroupInclusiveMul',
    'subgroupOr',
    'subgroupShuffle',
    'subgroupShuffleDown',
    'subgroupShuffleUp',
    'subgroupShuffleXor',
    'subgroupXor',
    // quad operations
    'quadBroadcast',
    'quadSwapDiagonal',
    'quadSwapX',
    'quadSwapY',
  ]);
}

// WGSL ident_pattern_token, excluding the reserved double underscore prefix.
function isIdentifier(ident: string): boolean {
  return (
    !ident.startsWith('__') &&
    /^(([_\p{XID_Start}][\p{XID_Continue}]+)|([\p{XID_Start}]))$/u.test(ident)
  );
}

/** Keep valid Unicode hints. Otherwise sanitize the hint before checking for collisions. */
/*#__NO_SIDE_EFFECTS__*/
export function sanitizePrimer(primer: string | undefined) {
  if (!primer) return 'item';
  if (isIdentifier(primer)) return primer;
  const base = primer.replaceAll(/\s/g, '_').replaceAll(/[^\w]/g, '');
  return isIdentifier(base) ? base : 'item';
}

type ValidationResult =
  | {
      success: true;
      error?: undefined;
    }
  | {
      success: false;
      error?: string | undefined;
    };

/**
 * A function for checking whether an identifier is valid.
 * If `ident` passes the checks, it is not necessarily a valid identifier yet, as it may still collide with other idents or reserved keywords.
 * @example
 * validateIdentifier("ident"); // { success: true }
 * validateIdentifier("_"); // { success: false, error: `Identifiers cannot be equal to '' or '_'` }
 * validateIdentifier("my variable"); // { success: false, error: "Identifiers cannot contain whitespace." }
 * validateIdentifier("0"); // { success: false, error: "Identifier is not compliant with the WGSL guideline." }
 */
/*#__NO_SIDE_EFFECTS__*/
export function validateIdentifier(ident: string): ValidationResult {
  if (isIdentifier(ident)) return { success: true };
  return { success: false, error: DEV ? identifierError(ident) : 'Invalid WGSL identifier' };
}

function identifierError(ident: string): string {
  if (ident === '_' || ident === '') {
    return `Identifiers cannot be equal to '' or '_'`;
  }
  if (/\s/.test(ident)) {
    return 'Identifiers cannot contain whitespace.';
  }
  if (ident.startsWith('__')) {
    return 'Identifiers cannot start with double underscores.';
  }
  return 'Not compliant with WGSL guidelines.';
}

/**
 * Same as `validateIdentifier`, except also checks for bannedToken clashes.
 */
/*#__NO_SIDE_EFFECTS__*/
export function validateProp(ident: string): ValidationResult {
  const identResult = validateIdentifier(ident);
  if (!identResult.success) {
    return identResult;
  }

  if (bannedTokens.has(ident)) {
    return {
      success: false,
      error: `Identifiers cannot start with reserved keywords.`,
    };
  }
  return {
    success: true,
  };
}
