import { DEV } from '../shared/env.ts';
import { infix, lowerPow, variadicBuiltin } from '../tgsl/stdLowering.ts';
import {
  unaryIdentitySignature,
  unifyRestrictedSignature,
  unsupportedTypes,
} from './signatures.ts';
import type { AnyFn } from '../core/function/fnTypes.ts';
import { builtin, dualImpl, MissingCpuImplError } from '../core/function/dualImpl.ts';
import * as ir from '../wgsir/index.ts';
import * as typing from '../wgsir/typing.ts';
import { typeName } from '../tgsl/gen/typeName.ts';
import { vecOf } from '../wgsir/typeNodes.ts';
import { clampScalar, smoothstepScalar } from '../data/numberOps.ts';
import { abstractFloat, abstractInt, f16, f32, i32 } from '../data/numeric.ts';
import { abstruct } from '../data/struct.ts';
import { vec2f, vec2h, vec2i, vec3f, vec3h, vec3i, vec4f, vec4h, vec4i } from '../data/vector.ts';
import * as VectorOps from '../data/vectorOps.ts';
import {
  floatKind,
  matrixKind,
  numericKind,
  signedKind,
  crossKind,
  assertEqualKinds,
  assertKind,
  upCast,
  generalizeFn,
} from '../data/generalizeFn.ts';
import {
  type AnyFloat32VecInstance,
  type AnyFloatVecInstance,
  type AnyIntegerVecInstance,
  type AnyMatInstance,
  type AnyNumericVecInstance,
  type AnySignedVecInstance,
  type BaseData,
  type v2f,
  type v2h,
  type v2i,
  type v3f,
  type v3h,
  type v3i,
  type v4f,
  type v4h,
  type v4i,
  WORKAROUND_getSchema,
} from '../data/wgslTypes.ts';
import type { Infer } from '../shared/repr.ts';
import { assertExhaustive } from '../shared/utilityTypes.ts';
import { mul, sub } from './operators.ts';

type NumVec = AnyNumericVecInstance;

// helpers

const variadicUnifySignature = (...args: ir.TypeNode[]) => typing.variadicUnifySignature(args);

function variadicReduce<T>(fn: (a: T, b: T) => T) {
  return (fst: T, ...rest: T[]): T => {
    let acc = fst;
    for (const r of rest) {
      acc = fn(acc, r);
    }
    return acc;
  };
}

const floatSignature = /* @__PURE__ */ unifyRestrictedSignature(typing.anyFloat);
const integerSignature = /* @__PURE__ */ unifyRestrictedSignature(typing.anyConcreteInteger);
const floatVectorSignature = /* @__PURE__ */ unifyRestrictedSignature(typing.anyFloatVec);
const anyNumericVec = [...typing.anyFloatVec, ...typing.anyConcreteInteger.slice(2)];

/*#__NO_SIDE_EFFECTS__*/
function floatBuiltin<T extends AnyFn>(name: string, cpu: T | string, arity = 1) {
  return builtin<T>(name, floatSignature, cpu, arity);
}

function floatReduction(...args: ir.TypeNode[]) {
  if (!DEV) return typing.floatReductionSignature(args);
  try {
    return typing.floatReductionSignature(args);
  } catch (error) {
    if (!(error instanceof typing.SignatureError)) throw error;
    throw unsupportedTypes(args, typing.anyFloat);
  }
}

function bitFieldSignature(...args: ir.TypeNode[]): typing.Signature {
  const { argTypes, returnType } = integerSignature(...args.slice(0, -2));
  return { argTypes: [...argTypes, ir.u32, ir.u32], returnType };
}

// std

function cpuAbs(value: number): number;
function cpuAbs<T extends NumVec | number>(value: T): T;
function cpuAbs<T extends NumVec | number>(value: T): T {
  assertKind(value, numericKind);
  return generalizeFn(Math.abs, [value]);
}

export const abs = /* @__PURE__ */ builtin('abs', unaryIdentitySignature, cpuAbs);

function cpuAcos(value: number): number;
function cpuAcos<T extends AnyFloatVecInstance>(value: T): T;
function cpuAcos<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  return generalizeFn(Math.acos, [value]);
}

export const acos = /* @__PURE__ */ floatBuiltin('acos', cpuAcos);

function cpuAcosh(value: number): number;
function cpuAcosh<T extends AnyFloatVecInstance>(value: T): T;
function cpuAcosh<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  return generalizeFn(Math.acosh, [value]);
}

export const acosh = /* @__PURE__ */ floatBuiltin('acosh', cpuAcosh);

function cpuAsin(value: number): number;
function cpuAsin<T extends AnyFloatVecInstance>(value: T): T;
function cpuAsin<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  return generalizeFn(Math.asin, [value]);
}

export const asin = /* @__PURE__ */ floatBuiltin('asin', cpuAsin);

function cpuAsinh(value: number): number;
function cpuAsinh<T extends AnyFloatVecInstance>(value: T): T;
function cpuAsinh<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  return generalizeFn(Math.asinh, [value]);
}

export const asinh = /* @__PURE__ */ floatBuiltin('asinh', cpuAsinh);

function cpuAtan(value: number): number;
function cpuAtan<T extends AnyFloatVecInstance>(value: T): T;
function cpuAtan<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  return generalizeFn(Math.atan, [value]);
}

export const atan = /* @__PURE__ */ floatBuiltin('atan', cpuAtan);

function cpuAtanh(value: number): number;
function cpuAtanh<T extends AnyFloatVecInstance>(value: T): T;
function cpuAtanh<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  return generalizeFn(Math.atanh, [value]);
}

export const atanh = /* @__PURE__ */ floatBuiltin('atanh', cpuAtanh);

function cpuAtan2(y: number, x: number): number;
function cpuAtan2<T extends AnyFloatVecInstance>(y: T, x: T): T;
function cpuAtan2<T extends AnyFloatVecInstance | number>(y: T, x: T): T {
  assertKind([y, x], floatKind);
  assertEqualKinds(y, x);
  return generalizeFn(Math.atan2, [y, x]);
}

export const atan2 = /* @__PURE__ */ floatBuiltin('atan2', cpuAtan2, 2);

function cpuCeil(value: number): number;
function cpuCeil<T extends AnyFloatVecInstance>(value: T): T;
function cpuCeil<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  return generalizeFn(Math.ceil, [value]);
}

export const ceil = /* @__PURE__ */ floatBuiltin('ceil', cpuCeil);

function cpuClamp(value: number, low: number, high: number): number;
function cpuClamp<T extends NumVec | number>(value: T, low: T, high: T): T;
function cpuClamp<T extends NumVec | number>(value: T, low: T, high: T): T {
  assertKind([value, low, high], numericKind);
  assertEqualKinds(value, low, high);
  return generalizeFn(clampScalar, [value, low, high]);
}

export const clamp = /* @__PURE__ */ builtin('clamp', variadicUnifySignature, cpuClamp, 3);

function cpuCos(value: number): number;
function cpuCos<T extends AnyFloatVecInstance>(value: T): T;
function cpuCos<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  return generalizeFn(Math.cos, [value]);
}

export const cos = /* @__PURE__ */ floatBuiltin('cos', cpuCos);

function cpuCosh(value: number): number;
function cpuCosh<T extends AnyFloatVecInstance>(value: T): T;
function cpuCosh<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  return generalizeFn(Math.cosh, [value]);
}

export const cosh = /* @__PURE__ */ floatBuiltin('cosh', cpuCosh);

function cpuCountLeadingZeros(value: number): number;
function cpuCountLeadingZeros<T extends AnyIntegerVecInstance>(value: T): T;
function cpuCountLeadingZeros<T extends AnyIntegerVecInstance | number>(_value: T): T {
  throw new Error('Unreachable code. The function is only used for the type.');
}

export const countLeadingZeros = /* @__PURE__ */ builtin<typeof cpuCountLeadingZeros>(
  'countLeadingZeros',
  integerSignature,
  'CPU implementation for countLeadingZeros not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues',
);

function cpuCountOneBits(value: number): number;
function cpuCountOneBits<T extends AnyIntegerVecInstance>(value: T): T;
function cpuCountOneBits<T extends AnyIntegerVecInstance | number>(_value: T): T {
  throw new Error('Unreachable code. The function is only used for the type.');
}

export const countOneBits = /* @__PURE__ */ builtin<typeof cpuCountOneBits>(
  'countOneBits',
  integerSignature,
  'CPU implementation for countOneBits not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues',
);

function cpuCountTrailingZeros(value: number): number;
function cpuCountTrailingZeros<T extends AnyIntegerVecInstance>(value: T): T;
function cpuCountTrailingZeros<T extends AnyIntegerVecInstance | number>(_value: T): T {
  throw new Error('Unreachable code. The function is only used for the type.');
}

export const countTrailingZeros = /* @__PURE__ */ builtin<typeof cpuCountTrailingZeros>(
  'countTrailingZeros',
  integerSignature,
  'CPU implementation for countTrailingZeros not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues',
);

export const cross = /* @__PURE__ */ builtin(
  'cross',
  /* @__PURE__ */ unifyRestrictedSignature([
    /* @__PURE__ */ vecOf(3, ir.f32),
    /* @__PURE__ */ vecOf(3, ir.f16),
  ]),
  <T extends v3f | v3h>(a: T, b: T): T => {
    assertKind([a, b], crossKind);
    assertEqualKinds(a, b);
    return VectorOps.cross[a.kind](a, b);
  },
  2,
);

function cpuDegrees(value: number): number;
function cpuDegrees<T extends AnyFloatVecInstance>(value: T): T;
function cpuDegrees<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  if (typeof value === 'number') {
    return ((value * 180) / Math.PI) as T;
  }
  throw new MissingCpuImplError(
    'CPU implementation for degrees on vectors not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues',
  );
}

export const degrees = /* @__PURE__ */ floatBuiltin<typeof cpuDegrees>('degrees', cpuDegrees);

export const determinant = /* @__PURE__ */ builtin<(value: AnyMatInstance) => number>(
  'determinant',
  (arg) => {
    if (!typing.isMatrix(arg) || typing.matrixColumns(arg) !== typing.matrixRows(arg)) {
      throw new typing.SignatureError('determinant requires a square matrix');
    }
    return { argTypes: [arg], returnType: arg[1] };
  },
  'CPU implementation for determinant not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues',
);

function cpuDistance(a: number, b: number): number;
function cpuDistance<T extends AnyFloatVecInstance>(a: T, b: T): number;
function cpuDistance<T extends AnyFloatVecInstance | number>(a: T, b: T): number {
  assertKind([a, b], floatKind);
  assertEqualKinds(a, b);
  if (typeof a === 'number' && typeof b === 'number') {
    return Math.abs(a - b);
  }
  return length(sub(a as AnyFloatVecInstance, b as AnyFloatVecInstance));
}

export const distance = /* @__PURE__ */ builtin('distance', floatReduction, cpuDistance, 2);

export const dot = /* @__PURE__ */ builtin(
  'dot',
  (...args) => {
    const argTypes = typing.unify(args, anyNumericVec);
    if (!argTypes) {
      // main lists every argument here, not only the unsupported ones
      throw new typing.SignatureError(
        DEV
          ? `Unsupported data types: ${args.map(typeName).join(', ')}. Supported types are: ${anyNumericVec.map(typeName).join(', ')}.`
          : 'Expected vectors of the same type.',
      );
    }
    return { argTypes, returnType: (argTypes[0] as ir.VectorTypeNode)[1] };
  },
  <T extends NumVec>(lhs: T, rhs: T): number => {
    assertKind([lhs, rhs], numericKind, true);
    assertEqualKinds(lhs, rhs);
    return VectorOps.dot[lhs.kind](lhs, rhs);
  },
  2,
);

export const dot4U8Packed = /* @__PURE__ */ builtin<(e1: number, e2: number) => number>(
  'dot4U8Packed',
  { argTypes: [ir.u32, ir.u32], returnType: ir.u32 },
  'CPU implementation for dot4U8Packed not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues',
);

export const dot4I8Packed = /* @__PURE__ */ builtin<(e1: number, e2: number) => number>(
  'dot4I8Packed',
  { argTypes: [ir.u32, ir.u32], returnType: ir.i32 },
  'CPU implementation for dot4I8Packed not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues',
);

function cpuExp(value: number): number;
function cpuExp<T extends AnyFloatVecInstance>(value: T): T;
function cpuExp<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  return generalizeFn(Math.exp, [value]);
}

export const exp = /* @__PURE__ */ floatBuiltin('exp', cpuExp);

function cpuExp2(value: number): number;
function cpuExp2<T extends AnyFloatVecInstance>(value: T): T;
function cpuExp2<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  return generalizeFn((val) => 2 ** val, [value]);
}

export const exp2 = /* @__PURE__ */ floatBuiltin('exp2', cpuExp2);

function cpuExtractBits(e: number, offset: number, count: number): number;
function cpuExtractBits<T extends AnyIntegerVecInstance>(e: T, offset: number, count: number): T;
function cpuExtractBits<T extends AnyIntegerVecInstance | number>(
  _e: T,
  _offset: number,
  _count: number,
): T {
  throw new Error('Unreachable code. The function is only used for the type.');
}

export const extractBits = /* @__PURE__ */ builtin<typeof cpuExtractBits>(
  'extractBits',
  bitFieldSignature,
  'CPU implementation for extractBits not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues',
  3,
);

export const faceForward = /* @__PURE__ */ builtin<
  <T extends AnyFloatVecInstance>(e1: T, e2: T, e3: T) => T
>(
  'faceForward',
  floatVectorSignature,
  'CPU implementation for faceForward not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues',
  3,
);

function cpuFirstLeadingBit(value: number): number;
function cpuFirstLeadingBit<T extends AnyIntegerVecInstance>(value: T): T;
function cpuFirstLeadingBit<T extends AnyIntegerVecInstance | number>(_value: T): T {
  throw new Error('Unreachable code. The function is only used for the type.');
}

export const firstLeadingBit = /* @__PURE__ */ builtin<typeof cpuFirstLeadingBit>(
  'firstLeadingBit',
  integerSignature,
  'CPU implementation for firstLeadingBit not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues',
);

function cpuFirstTrailingBit(value: number): number;
function cpuFirstTrailingBit<T extends AnyIntegerVecInstance>(value: T): T;
function cpuFirstTrailingBit<T extends AnyIntegerVecInstance | number>(_value: T): T {
  throw new Error('Unreachable code. The function is only used for the type.');
}

export const firstTrailingBit = /* @__PURE__ */ builtin<typeof cpuFirstTrailingBit>(
  'firstTrailingBit',
  integerSignature,
  'CPU implementation for firstTrailingBit not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues',
);

function cpuFloor(value: number): number;
function cpuFloor<T extends AnyFloatVecInstance>(value: T): T;
function cpuFloor<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  return generalizeFn(Math.floor, [value]);
}

export const floor = /* @__PURE__ */ floatBuiltin('floor', cpuFloor);

function cpuFma(e1: number, e2: number, e3: number): number;
function cpuFma<T extends AnyFloatVecInstance>(e1: T, e2: T, e3: T): T;
function cpuFma<T extends AnyFloatVecInstance | number>(e1: T, e2: T, e3: T): T {
  assertKind([e1, e2, e3], floatKind);
  assertEqualKinds(e1, e2, e3);
  if (typeof e1 === 'number') {
    return (e1 * (e2 as number) + (e3 as number)) as T;
  }
  throw new MissingCpuImplError(
    'CPU implementation for fma on vectors not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues',
  );
}

export const fma = /* @__PURE__ */ floatBuiltin('fma', cpuFma, 3);

function cpuFract(value: number): number;
function cpuFract<T extends AnyFloatVecInstance>(value: T): T;
function cpuFract<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  return generalizeFn((value) => value - Math.floor(value), [value]);
}

export const fract = /* @__PURE__ */ floatBuiltin('fract', cpuFract);

export const FrexpResults = {
  f32: abstruct('__frexp_result_f32', { fract: f32, exp: i32 }),
  f16: abstruct('__frexp_result_f16', { fract: f16, exp: i32 }),
  abstractFloat: abstruct('__frexp_result_abstract', { fract: abstractFloat, exp: abstractInt }),
  vec2f: abstruct('__frexp_result_vec2_f32', { fract: vec2f, exp: vec2i }),
  vec3f: abstruct('__frexp_result_vec3_f32', { fract: vec3f, exp: vec3i }),
  vec4f: abstruct('__frexp_result_vec4_f32', { fract: vec4f, exp: vec4i }),
  vec2h: abstruct('__frexp_result_vec2_f16', { fract: vec2h, exp: vec2i }),
  vec3h: abstruct('__frexp_result_vec3_f16', { fract: vec3h, exp: vec3i }),
  vec4h: abstruct('__frexp_result_vec4_f16', { fract: vec4h, exp: vec4i }),
} as const;

type FrexpOverload = {
  (value: number): Infer<(typeof FrexpResults)['f32']>;
  <T extends AnyFloatVecInstance>(value: T): Infer<(typeof FrexpResults)[T['kind']]>;
};

function intrinsicResult(results: Record<keyof typeof FrexpResults, BaseData>) {
  // The fract member has the operand type in both families of intrinsic records.
  const nodes = Object.values(results).map((result) => ir.nodeOf(result) as ir.IntrinsicTypeNode);
  return (value: ir.TypeNode) => {
    const { argTypes, returnType } = floatSignature(value);
    const result = nodes.find(([, struct]) => {
      const fract = typing.isStruct(struct) && typing.memberType(struct, 'fract');
      return fract && typing.typesEqual(fract, returnType);
    });
    if (!result) throw new typing.SignatureError('expected a floating-point scalar or vector');
    return { argTypes, returnType: result };
  };
}

export const frexp = /* @__PURE__ */ builtin<FrexpOverload>(
  'frexp',
  /* @__PURE__ */ intrinsicResult(FrexpResults),
  'CPU implementation for frexp not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues',
);

function cpuInsertBits(e: number, newbits: number, offset: number, count: number): number;
function cpuInsertBits<T extends AnyIntegerVecInstance>(
  e: T,
  newbits: T,
  offset: number,
  count: number,
): T;
function cpuInsertBits<T extends AnyIntegerVecInstance | number>(
  _e: T,
  _newbits: T,
  _offset: number,
  _count: number,
): T {
  throw new Error('Unreachable code. The function is only used for the type.');
}

export const insertBits = /* @__PURE__ */ builtin<typeof cpuInsertBits>(
  'insertBits',
  bitFieldSignature,
  'CPU implementation for insertBits not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues',
  4,
);

function cpuInverseSqrt(value: number): number;
function cpuInverseSqrt<T extends AnyFloatVecInstance>(value: T): T;
function cpuInverseSqrt<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  if (typeof value === 'number') {
    return (1 / Math.sqrt(value)) as T;
  }
  throw new MissingCpuImplError(
    'CPU implementation for inverseSqrt on vectors not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues',
  );
}

export const inverseSqrt = /* @__PURE__ */ floatBuiltin('inverseSqrt', cpuInverseSqrt);

function cpuLdexp(e1: number, e2: number): number;
function cpuLdexp<T extends v2f | v2h>(e1: T, e2: v2i): T;
function cpuLdexp<T extends v3f | v3h>(e1: T, e2: v3i): T;
function cpuLdexp<T extends v4f | v4h>(e1: T, e2: v4i): T;
function cpuLdexp<T extends AnyFloatVecInstance | number>(
  _e1: T,
  _e2: AnyIntegerVecInstance | number,
): T {
  throw new Error('Unreachable code. The function is only used for the type.');
}

export const ldexp = /* @__PURE__ */ builtin<typeof cpuLdexp>(
  'ldexp',
  (value) => {
    const { returnType } = floatSignature(value);
    const exponent = typing.isVector(returnType)
      ? vecOf(typing.componentCount(returnType), ir.i32)
      : returnType === ir.abstractFloat
        ? ir.abstractInt
        : ir.i32;
    return { argTypes: [returnType, exponent], returnType };
  },
  'CPU implementation for ldexp not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues',
  2,
);

function cpuLength(value: number): number;
function cpuLength<T extends AnyFloatVecInstance>(value: T): number;
function cpuLength<T extends AnyFloatVecInstance | number>(value: T): number {
  assertKind(value, floatKind);
  if (typeof value === 'number') {
    return Math.abs(value);
  }
  return VectorOps.length[value.kind](value);
}

export const length = /* @__PURE__ */ builtin('length', floatReduction, cpuLength);

function cpuLog(value: number): number;
function cpuLog<T extends AnyFloatVecInstance>(value: T): T;
function cpuLog<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  return generalizeFn(Math.log, [value]);
}

export const log = /* @__PURE__ */ floatBuiltin('log', cpuLog);

function cpuLog2(value: number): number;
function cpuLog2<T extends AnyFloatVecInstance>(value: T): T;
function cpuLog2<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  return generalizeFn(Math.log2, [value]);
}

export const log2 = /* @__PURE__ */ floatBuiltin('log2', cpuLog2);

function cpuMax(a: number, b: number): number;
function cpuMax<T extends NumVec>(a: T, b: T): T;
function cpuMax<T extends NumVec | number>(a: T, b: T): T {
  assertKind([a, b], numericKind);
  assertEqualKinds(a, b);
  return generalizeFn(Math.max, [a, b]);
}

type VariadicOverload = {
  (fst: number, ...rest: number[]): number;
  <T extends NumVec>(fst: T, ...rest: T[]): T;
};

export const max = /* @__PURE__ */ dualImpl({
  name: 'max',
  arity: [1, Infinity],
  signature: variadicUnifySignature,
  normalImpl: /* @__PURE__ */ variadicReduce(cpuMax) as VariadicOverload,
  codegenImpl: /* @__PURE__ */ variadicBuiltin('max'),
  sideEffects: false,
});

function cpuMin(a: number, b: number): number;
function cpuMin<T extends NumVec>(a: T, b: T): T;
function cpuMin<T extends NumVec | number>(a: T, b: T): T {
  assertKind([a, b], numericKind);
  assertEqualKinds(a, b);
  return generalizeFn(Math.min, [a, b]);
}

export const min = /* @__PURE__ */ dualImpl({
  name: 'min',
  arity: [1, Infinity],
  signature: variadicUnifySignature,
  normalImpl: /* @__PURE__ */ variadicReduce(cpuMin) as VariadicOverload,
  codegenImpl: /* @__PURE__ */ variadicBuiltin('min'),
  sideEffects: false,
});

function cpuMix(e1: number, e2: number, e3: number): number;
function cpuMix<T extends AnyFloatVecInstance | number>(e1: T, e2: T, e3: number): T;
function cpuMix<T extends AnyFloatVecInstance | number>(e1: T, e2: T, e3: T): T;
function cpuMix<T extends AnyFloatVecInstance | number>(e1: T, e2: T, e3: T): T {
  assertKind([e1, e2, e3], floatKind);
  if (typeof e3 === 'number') {
    assertEqualKinds(e1, e2);
  } else {
    assertEqualKinds(e1, e2, e3);
  }
  return generalizeFn((e1, e2, e3) => e1 * (1 - e3) + e2 * e3, [e1, ...upCast([e2, e3])]);
}

export const mix = /* @__PURE__ */ builtin(
  'mix',
  (e1, e2, e3) => {
    if (typing.isVector(e1) && !typing.isVector(e3)) {
      const { returnType } = floatVectorSignature(e1, e2);
      return { argTypes: [returnType, returnType, e1[1]], returnType };
    }
    return floatSignature(e1, e2, e3);
  },
  cpuMix,
  3,
);

export const ModfResult = {
  f32: abstruct('__modf_result_f32', { fract: f32, whole: f32 }),
  f16: abstruct('__modf_result_f16', { fract: f16, whole: f16 }),
  abstractFloat: abstruct('__modf_result_abstract', { fract: abstractFloat, whole: abstractFloat }),
  vec2f: abstruct('__modf_result_vec2_f32', { fract: vec2f, whole: vec2f }),
  vec3f: abstruct('__modf_result_vec3_f32', { fract: vec3f, whole: vec3f }),
  vec4f: abstruct('__modf_result_vec4_f32', { fract: vec4f, whole: vec4f }),
  vec2h: abstruct('__modf_result_vec2_f16', { fract: vec2h, whole: vec2h }),
  vec3h: abstruct('__modf_result_vec3_f16', { fract: vec3h, whole: vec3h }),
  vec4h: abstruct('__modf_result_vec4_f16', { fract: vec4h, whole: vec4h }),
} as const;

type ModfOverload = {
  (value: number): Infer<(typeof ModfResult)['f32']>;
  <T extends AnyFloatVecInstance>(value: T): Infer<(typeof ModfResult)[T['kind']]>;
};
function cpuModf(e: number): Infer<(typeof ModfResult)['f32']>;
function cpuModf<T extends AnyFloatVecInstance>(e: T): Infer<(typeof ModfResult)[T['kind']]>;
function cpuModf<T extends AnyFloatVecInstance | number>(
  _value: T,
): Infer<(typeof ModfResult)[keyof typeof ModfResult]> {
  throw new Error('Unreachable code. The function is only used for the type.');
}

export const modf: ModfOverload = /* @__PURE__ */ builtin<typeof cpuModf>(
  'modf',
  /* @__PURE__ */ intrinsicResult(ModfResult),
  'CPU implementation for modf not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues',
);

export const normalize = /* @__PURE__ */ builtin(
  'normalize',
  floatVectorSignature,
  <T extends AnyFloatVecInstance>(v: T): T => {
    assertKind(v, floatKind);
    const len = length(v);
    return generalizeFn((e) => e / len, [v]);
  },
);

function powCpu(base: number, exponent: number): number;
function powCpu<T extends AnyFloatVecInstance>(base: T, exponent: T): T;
function powCpu<T extends AnyFloatVecInstance | number>(base: T, exponent: T): T {
  assertKind([base, exponent], floatKind);
  assertEqualKinds(base, exponent);
  return generalizeFn((a, b) => a ** b, [base, exponent]);
}

export const pow = /* @__PURE__ */ floatBuiltin('pow', powCpu, 2);

export const powOperator = /* @__PURE__ */ dualImpl({
  name: 'pow',
  arity: 2,
  signature: floatSignature,
  normalImpl: powCpu,
  codegenImpl: lowerPow,
  sideEffects: false,
});

function cpuQuantizeToF16(value: number): number;
function cpuQuantizeToF16<T extends AnyFloat32VecInstance>(value: T): T;
function cpuQuantizeToF16<T extends AnyFloat32VecInstance | number>(_value: T): T {
  throw new Error('Unreachable code. The function is only used for the type.');
}

export const quantizeToF16 = /* @__PURE__ */ builtin<typeof cpuQuantizeToF16>(
  'quantizeToF16',
  /* @__PURE__ */ unifyRestrictedSignature([
    /* @__PURE__ */ vecOf(2, ir.f32),
    /* @__PURE__ */ vecOf(3, ir.f32),
    /* @__PURE__ */ vecOf(4, ir.f32),
    ir.f32,
  ]),
  'CPU implementation for quantizeToF16 not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues',
);

function cpuRadians(value: number): number;
function cpuRadians<T extends AnyFloatVecInstance | number>(value: T): T;
function cpuRadians<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  if (typeof value === 'number') {
    return ((value * Math.PI) / 180) as T;
  }
  throw new MissingCpuImplError(
    'CPU implementation for radians on vectors not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues',
  );
}

export const radians = /* @__PURE__ */ floatBuiltin('radians', cpuRadians);

export const reflect = /* @__PURE__ */ builtin(
  'reflect',
  floatVectorSignature,
  <T extends AnyFloatVecInstance>(e1: T, e2: T): T => {
    assertKind([e1, e2], floatKind, true);
    assertEqualKinds(e1, e2);
    return sub(e1, mul(2 * dot(e2, e1), e2));
  },
  2,
);

export const refract = /* @__PURE__ */ builtin<
  <T extends AnyFloatVecInstance>(e1: T, e2: T, e3: number) => T
>(
  'refract',
  (e1, e2) => {
    const { returnType } = floatVectorSignature(e1, e2);
    return { argTypes: [returnType, returnType, (returnType as ir.VectorTypeNode)[1]], returnType };
  },
  'CPU implementation for refract not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues',
  3,
);
function cpuReverseBits(value: number): number;
function cpuReverseBits<T extends AnyIntegerVecInstance>(value: T): T;
function cpuReverseBits<T extends AnyIntegerVecInstance | number>(_value: T): T {
  throw new Error('Unreachable code. The function is only used for the type.');
}

export const reverseBits = /* @__PURE__ */ builtin<typeof cpuReverseBits>(
  'reverseBits',
  integerSignature,
  'CPU implementation for reverseBits not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues',
);

function cpuRound(value: number): number;
function cpuRound<T extends AnyFloatVecInstance>(value: T): T;
function cpuRound<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  if (typeof value === 'number') {
    const floor = Math.floor(value);
    if (value === floor + 0.5) {
      if (floor % 2 === 0) {
        return floor as T;
      }
      return (floor + 1) as T;
    }
    return Math.round(value) as T;
  }
  throw new MissingCpuImplError(
    'CPU implementation for round on vectors not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues',
  );
}

export const round = /* @__PURE__ */ floatBuiltin('round', cpuRound);

function cpuSaturate(value: number): number;
function cpuSaturate<T extends AnyFloatVecInstance>(value: T): T;
function cpuSaturate<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  return generalizeFn((value) => clampScalar(value, 0, 1), [value]);
}

export const saturate = /* @__PURE__ */ floatBuiltin('saturate', cpuSaturate);

function cpuSign(e: number): number;
function cpuSign<T extends AnySignedVecInstance>(e: T): T;
function cpuSign<T extends AnySignedVecInstance | number>(e: T): T {
  assertKind(e, signedKind);
  return generalizeFn(Math.sign, [e]);
}

export const sign = /* @__PURE__ */ builtin(
  'sign',
  /* @__PURE__ */ unifyRestrictedSignature([
    ...typing.anyFloat,
    ir.i32,
    /* @__PURE__ */ vecOf(2, ir.i32),
    /* @__PURE__ */ vecOf(3, ir.i32),
    /* @__PURE__ */ vecOf(4, ir.i32),
  ]),
  cpuSign,
);

function cpuSin(value: number): number;
function cpuSin<T extends AnyFloatVecInstance>(value: T): T;
function cpuSin<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  return generalizeFn(Math.sin, [value]);
}

export const sin = /* @__PURE__ */ floatBuiltin('sin', cpuSin);

function cpuSinh(value: number): number;
function cpuSinh<T extends AnyFloatVecInstance>(value: T): T;
function cpuSinh<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  return generalizeFn(Math.sinh, [value]);
}

export const sinh = /* @__PURE__ */ floatBuiltin('sinh', cpuSinh);

function cpuSmoothstep(edge0: number, edge1: number, x: number): number;
function cpuSmoothstep<T extends AnyFloatVecInstance>(edge0: T, edge1: T, x: T): T;
function cpuSmoothstep<T extends AnyFloatVecInstance | number>(edge0: T, edge1: T, x: T): T {
  assertKind([edge0, edge1, x], floatKind);
  assertEqualKinds(edge0, edge1, x);
  return generalizeFn(smoothstepScalar, [edge0, edge1, x]);
}

export const smoothstep = /* @__PURE__ */ floatBuiltin('smoothstep', cpuSmoothstep, 3);

function cpuSqrt(value: number): number;
function cpuSqrt<T extends AnyFloatVecInstance>(value: T): T;
function cpuSqrt<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  return generalizeFn(Math.sqrt, [value]);
}

export const sqrt = /* @__PURE__ */ floatBuiltin('sqrt', cpuSqrt);

function cpuStep(edge: number, x: number): number;
function cpuStep<T extends AnyFloatVecInstance | number>(edge: T, x: T): T;
function cpuStep<T extends AnyFloatVecInstance | number>(edge: T, x: T): T {
  assertKind([edge, x], floatKind);
  assertEqualKinds(edge, x);
  if (typeof edge === 'number') {
    return (edge <= (x as number) ? 1.0 : 0.0) as T;
  }
  throw new MissingCpuImplError(
    'CPU implementation for step on vectors not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues',
  );
}

export const step = /* @__PURE__ */ floatBuiltin('step', cpuStep, 2);

function cpuTan(value: number): number;
function cpuTan<T extends AnyFloatVecInstance>(value: T): T;
function cpuTan<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  if (typeof value === 'number') {
    return Math.tan(value) as T;
  }
  throw new MissingCpuImplError(
    'CPU implementation for tan on vectors not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues',
  );
}

export const tan = /* @__PURE__ */ floatBuiltin('tan', cpuTan);

function cpuTanh(value: number): number;
function cpuTanh<T extends AnyFloatVecInstance>(value: T): T;
function cpuTanh<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  return generalizeFn(Math.tanh, [value]);
}

export const tanh = /* @__PURE__ */ floatBuiltin('tanh', cpuTanh);

function cpuTranspose<T extends AnyMatInstance>(value: T): T {
  assertKind(value, matrixKind);
  const schema = WORKAROUND_getSchema(value);
  // NOTE: This assumes all matrices are square
  const transposed = schema() as T;
  const src = value.columns;
  const dst = transposed.columns;

  if (src.length === 2) {
    dst[0][0] = src[0][0];
    dst[0][1] = src[1][0];

    dst[1][0] = src[0][1];
    dst[1][1] = src[1][1];
  } else if (src.length === 3) {
    dst[0][0] = src[0][0];
    dst[0][1] = src[1][0];
    dst[0][2] = src[2][0];

    dst[1][0] = src[0][1];
    dst[1][1] = src[1][1];
    dst[1][2] = src[2][1];

    // oxlint-disable-next-line typescript/no-non-null-assertion
    const dst2 = dst[2]!;
    dst2[0] = src[0][2];
    dst2[1] = src[1][2];
    dst2[2] = src[2][2];
  } else if (src.length === 4) {
    dst[0][0] = src[0][0];
    dst[0][1] = src[1][0];
    dst[0][2] = src[2][0];
    dst[0][3] = src[3][0];

    dst[1][0] = src[0][1];
    dst[1][1] = src[1][1];
    dst[1][2] = src[2][1];
    dst[1][3] = src[3][1];

    // oxlint-disable-next-line typescript/no-non-null-assertion
    const dst2 = dst[2]!;
    dst2[0] = src[0][2];
    dst2[1] = src[1][2];
    dst2[2] = src[2][2];
    dst2[3] = src[3][2];

    // oxlint-disable-next-line typescript/no-non-null-assertion
    const dst3 = dst[3]!;
    dst3[0] = src[0][3];
    dst3[1] = src[1][3];
    dst3[2] = src[2][3];
    dst3[3] = src[3][3];
  } else {
    assertExhaustive(src, 'std/numeric.ts#cpuTranspose');
  }

  return transposed;
}

export const transpose = /* @__PURE__ */ builtin('transpose', unaryIdentitySignature, cpuTranspose);

function cpuTrunc(value: number): number;
function cpuTrunc<T extends AnyFloatVecInstance>(value: T): T;
function cpuTrunc<T extends AnyFloatVecInstance | number>(_value: T): T {
  throw new Error('Unreachable code. The function is only used for the type.');
}

export const trunc = /* @__PURE__ */ floatBuiltin<typeof cpuTrunc>(
  'trunc',
  'CPU implementation for trunc not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues',
);

function cpuIntdiv(lhs: number, rhs: number): number {
  if (typeof lhs !== 'number' || typeof rhs !== 'number') {
    throw new Error('std.intdiv called with invalid arguments.');
  }
  return Math.trunc(Math.trunc(lhs) / Math.trunc(rhs));
}

/**
 * Performs integer division on the passed in scalars.
 * Equivalent to `trunc(trunc(lhs) / trunc(rhs))`. Coerces both
 * arguments to integers if they're floating point.
 */
export const intdiv = /* @__PURE__ */ dualImpl({
  name: 'intdiv',
  arity: 2,
  signature: /* @__PURE__ */ unifyRestrictedSignature(
    [ir.i32, ir.u32],
    [ir.i32, ir.u32, ir.abstractInt],
  ),
  normalImpl: cpuIntdiv,
  codegenImpl: /* @__PURE__ */ infix('/'),
  sideEffects: false,
});
