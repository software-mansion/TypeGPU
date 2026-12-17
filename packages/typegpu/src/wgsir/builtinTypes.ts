import * as ir from './index.ts';
import {
  commonBasis,
  concretize,
  derefType,
  componentCount,
  matrixColumns,
  matrixRows,
  isPtr,
} from './typing.ts';
import { vecOf, matOf } from './typeNodes.ts';

// One group per result rule. Most overloads differ only in the component
// type, which is determined by the arguments.
const groups = {
  same: 'abs clamp max min sign select',
  first:
    'countLeadingZeros countOneBits countTrailingZeros extractBits firstLeadingBit firstTrailingBit insertBits reverseBits subgroupAdd subgroupExclusiveAdd subgroupInclusiveAdd subgroupAnd subgroupBroadcast subgroupBroadcastFirst subgroupMax subgroupMin subgroupMul subgroupExclusiveMul subgroupInclusiveMul subgroupOr subgroupShuffle subgroupShuffleDown subgroupShuffleUp subgroupShuffleXor subgroupXor quadBroadcast quadSwapDiagonal quadSwapX quadSwapY',
  float:
    'acos acosh asin asinh atan atanh atan2 ceil cos cosh cross degrees exp exp2 faceForward floor fma fract inverseSqrt ldexp log log2 mix normalize pow radians reflect refract round saturate sin sinh smoothstep sqrt step tan tanh trunc',
  scalar: 'determinant distance dot length',
  bool: 'all any subgroupAll subgroupAny subgroupElect',
  u32: 'arrayLength bufferLength textureNumLayers textureNumLevels textureNumSamples dot4U8Packed pack4x8snorm pack4x8unorm pack4xI8 pack4xU8 pack4xI8Clamp pack4xU8Clamp pack2x16snorm pack2x16unorm pack2x16float',
  void: 'storageBarrier textureBarrier workgroupBarrier textureStore atomicStore atomicStoreMin atomicStoreMax',
  atomic:
    'atomicLoad atomicAdd atomicSub atomicMax atomicMin atomicAnd atomicOr atomicXor atomicExchange workgroupUniformLoad atomicCompareExchangeWeak',
  sample:
    'textureGather textureGatherCompare textureLoad textureSample textureSampleBias textureSampleCompare textureSampleCompareLevel textureSampleGrad textureSampleLevel textureSampleBaseClampToEdge',
  vec2f: 'unpack2x16snorm unpack2x16unorm unpack2x16float',
  vec4f: 'unpack4x8snorm unpack4x8unorm',
  vec4u: 'unpack4xU8 subgroupBallot',
  f32: 'dpdx dpdxCoarse dpdxFine dpdy dpdyCoarse dpdyFine fwidth fwidthCoarse fwidthFine quantizeToF16',
  special: 'unpack4xI8 dot4I8Packed transpose textureDimensions modf frexp',
};

type Rule = keyof typeof groups;
let rules: Map<string, Rule> | undefined;
function lookup(name: string) {
  if (!rules) {
    rules = new Map();
    for (const key in groups) {
      for (const fn of groups[key as Rule].split(' ')) rules.set(fn, key as Rule);
    }
  }
  return rules.get(name);
}

function sample(name: string, args: readonly ir.TypeNode[]): ir.TypeNode {
  // For sampled textures textureGather takes the component number first.
  const tex =
    args[name === 'textureGather' && ir.kindOf(args[0] ?? ir.voidType) < ir.texture1dKind ? 1 : 0];
  if (!tex || tex === ir.unresolvedType) return ir.unresolvedType;
  if (typeof tex === 'number') {
    if (tex === ir.voidType) return tex;
    return tex === ir.textureExternal || name.startsWith('textureGather')
      ? vecOf(4, ir.f32)
      : ir.f32;
  }
  if (tex[0] >= ir.textureStorage1dKind && tex[0] <= ir.textureStorage3dKind) {
    const format = (tex as ir.StorageTextureTypeNode)[1];
    return vecOf(4, format.endsWith('uint') ? ir.u32 : format.endsWith('sint') ? ir.i32 : ir.f32);
  }
  if (tex[0] >= ir.texture1dKind && tex[0] <= ir.textureMultisampled2dKind) {
    return vecOf(4, (tex as ir.SampledTextureTypeNode)[1]);
  }
  return ir.unresolvedType;
}

/** Result types for WGSL builtins. The std descriptors additionally handle JS coercions. */
export function builtinResult(
  name: string,
  args: readonly ir.TypeNode[],
  template?: ir.TypeNode,
): ir.TypeNode | undefined {
  const t = args[0] ?? ir.voidType;
  if (template !== undefined) {
    if (name === 'bitcast') return template;
    if (name === 'bufferView' || name === 'bufferArrayView') {
      return [ir.ptrKind, isPtr(t) ? t[1] : 'storage', template, isPtr(t) ? t[3] : 'read'];
    }
  }
  const rule = lookup(name);
  if (
    rule &&
    args.includes(ir.unresolvedType) &&
    rule !== 'void' &&
    rule !== 'bool' &&
    rule !== 'u32' &&
    rule !== 'sample'
  )
    return ir.unresolvedType;
  switch (rule) {
    case 'u32':
      return ir.u32;
    case 'bool':
      return ir.bool;
    case 'void':
      return ir.voidType;
    case 'f32':
      return ir.isVectorType(t) ? vecOf(componentCount(t), ir.f32) : ir.f32;
    case 'vec2f':
      return vecOf(2, ir.f32);
    case 'vec4f':
      return vecOf(4, ir.f32);
    case 'vec4u':
      return vecOf(4, ir.u32);
    case 'sample':
      return sample(name, args);
    case 'first':
      return concretize(t);
    case 'atomic': {
      const inner = derefType(t);
      const value = typeof inner !== 'number' && inner[0] === ir.atomicKind ? inner[1] : inner;
      if (name !== 'atomicCompareExchangeWeak') return value;
      const hint = '__atomic_compare_exchange_result<' + (value === ir.u32 ? 'u32' : 'i32') + '>';
      return [
        ir.intrinsicTypeKind,
        [
          ir.structKind,
          hint,
          [
            ['old_value', value, []],
            ['exchanged', ir.bool, []],
          ],
        ],
      ];
    }
    case 'scalar':
      return commonBasis(args, name !== 'dot');
    case 'same':
    case 'float': {
      if (t === ir.voidType || t === ir.bool) return t;
      const count = name === 'ldexp' ? 1 : name === 'select' ? 2 : args.length;
      const base = commonBasis(args.slice(0, count), rule === 'float');
      return ir.isVectorType(t) ? vecOf(componentCount(t), base) : base;
    }
    case 'special':
      switch (name) {
        case 'dot4I8Packed':
          return ir.i32;
        case 'unpack4xI8':
          return vecOf(4, ir.i32);
        case 'textureDimensions': {
          const k = ir.kindOf(t);
          if (k === ir.texture1dKind || k === ir.textureStorage1dKind) return ir.u32;
          return vecOf(k === ir.texture3dKind || k === ir.textureStorage3dKind ? 3 : 2, ir.u32);
        }
        case 'transpose':
          return ir.isMatrixType(t)
            ? matOf(matrixRows(t), matrixColumns(t), t[1])
            : ir.unresolvedType;
        default: {
          const base = commonBasis(args, true);
          const vec = ir.isVectorType(t) ? componentCount(t) : undefined;
          const suffix = base === ir.f32 ? 'f32' : base === ir.f16 ? 'f16' : 'abstract';
          const hint = '__' + name + '_result_' + (vec ? 'vec' + vec + '_' : '') + suffix;
          const fract = vec ? vecOf(vec, base) : base;
          const integer = base === ir.abstractFloat ? ir.abstractInt : ir.i32;
          const exp = vec ? vecOf(vec, integer) : integer;
          return [
            ir.intrinsicTypeKind,
            [
              ir.structKind,
              hint,
              [['fract', fract, []], name === 'modf' ? ['whole', fract, []] : ['exp', exp, []]],
            ],
          ];
        }
      }
  }
}
