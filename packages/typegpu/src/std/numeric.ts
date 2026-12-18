import { DEV } from '../shared/env.ts';
import { lowerPow, variadicBuiltin } from '../tgsl/stdLowering.ts';
import {
  unaryIdentitySignature,
  unifyRestrictedSignature,
  unsupportedTypes,
} from './signatures.ts';
import type { AnyFn } from '../core/function/fnTypes.ts';
import {
  binaryOperator,
  builtin,
  dualImpl,
  MissingCpuImplError,
} from '../core/function/dualImpl.ts';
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
const anyNumericVec = /* @__PURE__ */ typing.anyFloatVec.concat(
  /* @__PURE__ */ typing.anyConcreteInteger.slice(2),
);

/*#__NO_SIDE_EFFECTS__*/
function floatBuiltin<T extends AnyFn>(name: string, cpu: T, arity = 1) {
  return builtin<T>(name, floatSignature, cpu, arity);
}

function missingCpuMessage(name: string) {
  if (!DEV) return `No CPU implementation for ${name}.`;
  return `CPU implementation for ${name} not implemented yet. Please submit an issue at https://github.com/software-mansion/TypeGPU/issues`;
}

/*#__NO_SIDE_EFFECTS__*/
function gpuOnly<T extends AnyFn>(
  name: string,
  signature: Parameters<typeof builtin>[1],
  arity?: number,
) {
  return builtin<T>(name, signature, missingCpuMessage(name), arity);
}

type UnaryNumeric<V extends NumVec> = {
  (value: number): number;
  <T extends V>(value: T): T;
};

function unaryFloat(name: string, operation: (value: number) => number) {
  function cpu<T extends AnyFloatVecInstance | number>(value: T): T {
    assertKind(value, floatKind);
    return generalizeFn(operation, [value]);
  }
  return floatBuiltin<UnaryNumeric<AnyFloatVecInstance>>(name, cpu);
}

function unaryInteger(name: string) {
  return gpuOnly<UnaryNumeric<AnyIntegerVecInstance>>(name, integerSignature);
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

export const acos = /* @__PURE__ */ unaryFloat('acos', Math.acos);
export const acosh = /* @__PURE__ */ unaryFloat('acosh', Math.acosh);
export const asin = /* @__PURE__ */ unaryFloat('asin', Math.asin);
export const asinh = /* @__PURE__ */ unaryFloat('asinh', Math.asinh);
export const atan = /* @__PURE__ */ unaryFloat('atan', Math.atan);
export const atanh = /* @__PURE__ */ unaryFloat('atanh', Math.atanh);

function cpuAtan2(y: number, x: number): number;
function cpuAtan2<T extends AnyFloatVecInstance>(y: T, x: T): T;
function cpuAtan2<T extends AnyFloatVecInstance | number>(y: T, x: T): T {
  assertKind([y, x], floatKind);
  assertEqualKinds(y, x);
  return generalizeFn(Math.atan2, [y, x]);
}

export const atan2 = /* @__PURE__ */ floatBuiltin('atan2', cpuAtan2, 2);

export const ceil = /* @__PURE__ */ unaryFloat('ceil', Math.ceil);

function cpuClamp(value: number, low: number, high: number): number;
function cpuClamp<T extends NumVec | number>(value: T, low: T, high: T): T;
function cpuClamp<T extends NumVec | number>(value: T, low: T, high: T): T {
  assertKind([value, low, high], numericKind);
  assertEqualKinds(value, low, high);
  return generalizeFn(clampScalar, [value, low, high]);
}

export const clamp = /* @__PURE__ */ builtin('clamp', variadicUnifySignature, cpuClamp, 3);

export const cos = /* @__PURE__ */ unaryFloat('cos', Math.cos);
export const cosh = /* @__PURE__ */ unaryFloat('cosh', Math.cosh);

export const countLeadingZeros = /* @__PURE__ */ unaryInteger('countLeadingZeros');
export const countOneBits = /* @__PURE__ */ unaryInteger('countOneBits');
export const countTrailingZeros = /* @__PURE__ */ unaryInteger('countTrailingZeros');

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
  throw new MissingCpuImplError(missingCpuMessage('degrees on vectors'));
}

export const degrees = /* @__PURE__ */ floatBuiltin<typeof cpuDegrees>('degrees', cpuDegrees);

export const determinant = /* @__PURE__ */ gpuOnly<(value: AnyMatInstance) => number>(
  'determinant',
  (arg) => {
    if (!typing.isMatrix(arg) || typing.matrixColumns(arg) !== typing.matrixRows(arg)) {
      throw new typing.SignatureError('determinant requires a square matrix');
    }
    return { argTypes: [arg], returnType: arg[1] };
  },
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

export const dot4U8Packed = /* @__PURE__ */ gpuOnly<(e1: number, e2: number) => number>(
  'dot4U8Packed',
  { argTypes: [ir.u32, ir.u32], returnType: ir.u32 },
);

export const dot4I8Packed = /* @__PURE__ */ gpuOnly<(e1: number, e2: number) => number>(
  'dot4I8Packed',
  { argTypes: [ir.u32, ir.u32], returnType: ir.i32 },
);

export const exp = /* @__PURE__ */ unaryFloat('exp', Math.exp);

function cpuExp2(value: number): number;
function cpuExp2<T extends AnyFloatVecInstance>(value: T): T;
function cpuExp2<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  return generalizeFn((val) => 2 ** val, [value]);
}

export const exp2 = /* @__PURE__ */ floatBuiltin('exp2', cpuExp2);

type ExtractBitsOverload = {
  (e: number, offset: number, count: number): number;
  <T extends AnyIntegerVecInstance>(e: T, offset: number, count: number): T;
};

export const extractBits = /* @__PURE__ */ gpuOnly<ExtractBitsOverload>(
  'extractBits',
  bitFieldSignature,
  3,
);

export const faceForward = /* @__PURE__ */ gpuOnly<
  <T extends AnyFloatVecInstance>(e1: T, e2: T, e3: T) => T
>('faceForward', floatVectorSignature, 3);

export const firstLeadingBit = /* @__PURE__ */ unaryInteger('firstLeadingBit');
export const firstTrailingBit = /* @__PURE__ */ unaryInteger('firstTrailingBit');

export const floor = /* @__PURE__ */ unaryFloat('floor', Math.floor);

function cpuFma(e1: number, e2: number, e3: number): number;
function cpuFma<T extends AnyFloatVecInstance>(e1: T, e2: T, e3: T): T;
function cpuFma<T extends AnyFloatVecInstance | number>(e1: T, e2: T, e3: T): T {
  assertKind([e1, e2, e3], floatKind);
  assertEqualKinds(e1, e2, e3);
  if (typeof e1 === 'number') {
    return (e1 * (e2 as number) + (e3 as number)) as T;
  }
  throw new MissingCpuImplError(missingCpuMessage('fma on vectors'));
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

export const frexp = /* @__PURE__ */ gpuOnly<FrexpOverload>(
  'frexp',
  /* @__PURE__ */ intrinsicResult(FrexpResults),
);

type InsertBitsOverload = {
  (e: number, newbits: number, offset: number, count: number): number;
  <T extends AnyIntegerVecInstance>(e: T, newbits: T, offset: number, count: number): T;
};

export const insertBits = /* @__PURE__ */ gpuOnly<InsertBitsOverload>(
  'insertBits',
  bitFieldSignature,
  4,
);

function cpuInverseSqrt(value: number): number;
function cpuInverseSqrt<T extends AnyFloatVecInstance>(value: T): T;
function cpuInverseSqrt<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  if (typeof value === 'number') {
    return (1 / Math.sqrt(value)) as T;
  }
  throw new MissingCpuImplError(missingCpuMessage('inverseSqrt on vectors'));
}

export const inverseSqrt = /* @__PURE__ */ floatBuiltin('inverseSqrt', cpuInverseSqrt);

type LdexpOverload = {
  (e1: number, e2: number): number;
  <T extends v2f | v2h>(e1: T, e2: v2i): T;
  <T extends v3f | v3h>(e1: T, e2: v3i): T;
  <T extends v4f | v4h>(e1: T, e2: v4i): T;
};

export const ldexp = /* @__PURE__ */ gpuOnly<LdexpOverload>(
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

export const log = /* @__PURE__ */ unaryFloat('log', Math.log);
export const log2 = /* @__PURE__ */ unaryFloat('log2', Math.log2);

type VariadicOverload = {
  (fst: number, ...rest: number[]): number;
  <T extends NumVec>(fst: T, ...rest: T[]): T;
};

function extremum(name: 'min' | 'max') {
  const operation = Math[name];
  return dualImpl({
    name,
    arity: [1, Infinity],
    signature: variadicUnifySignature,
    normalImpl: variadicReduce((a: NumVec | number, b: NumVec | number) => {
      assertKind([a, b], numericKind);
      assertEqualKinds(a, b);
      return generalizeFn(operation, [a, b]);
    }) as VariadicOverload,
    codegenImpl: variadicBuiltin(name),
    sideEffects: false,
  });
}

export const max = /* @__PURE__ */ extremum('max');
export const min = /* @__PURE__ */ extremum('min');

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

export const modf: ModfOverload = /* @__PURE__ */ gpuOnly<ModfOverload>(
  'modf',
  /* @__PURE__ */ intrinsicResult(ModfResult),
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

export const quantizeToF16 = /* @__PURE__ */ gpuOnly<UnaryNumeric<AnyFloat32VecInstance>>(
  'quantizeToF16',
  /* @__PURE__ */ unifyRestrictedSignature([
    /* @__PURE__ */ vecOf(2, ir.f32),
    /* @__PURE__ */ vecOf(3, ir.f32),
    /* @__PURE__ */ vecOf(4, ir.f32),
    ir.f32,
  ]),
);

function cpuRadians(value: number): number;
function cpuRadians<T extends AnyFloatVecInstance | number>(value: T): T;
function cpuRadians<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  if (typeof value === 'number') {
    return ((value * Math.PI) / 180) as T;
  }
  throw new MissingCpuImplError(missingCpuMessage('radians on vectors'));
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

export const refract = /* @__PURE__ */ gpuOnly<
  <T extends AnyFloatVecInstance>(e1: T, e2: T, e3: number) => T
>(
  'refract',
  (e1, e2) => {
    const { returnType } = floatVectorSignature(e1, e2);
    return { argTypes: [returnType, returnType, (returnType as ir.VectorTypeNode)[1]], returnType };
  },
  3,
);

export const reverseBits = /* @__PURE__ */ unaryInteger('reverseBits');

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
  throw new MissingCpuImplError(missingCpuMessage('round on vectors'));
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

export const sin = /* @__PURE__ */ unaryFloat('sin', Math.sin);
export const sinh = /* @__PURE__ */ unaryFloat('sinh', Math.sinh);

function cpuSmoothstep(edge0: number, edge1: number, x: number): number;
function cpuSmoothstep<T extends AnyFloatVecInstance>(edge0: T, edge1: T, x: T): T;
function cpuSmoothstep<T extends AnyFloatVecInstance | number>(edge0: T, edge1: T, x: T): T {
  assertKind([edge0, edge1, x], floatKind);
  assertEqualKinds(edge0, edge1, x);
  return generalizeFn(smoothstepScalar, [edge0, edge1, x]);
}

export const smoothstep = /* @__PURE__ */ floatBuiltin('smoothstep', cpuSmoothstep, 3);

export const sqrt = /* @__PURE__ */ unaryFloat('sqrt', Math.sqrt);

function cpuStep(edge: number, x: number): number;
function cpuStep<T extends AnyFloatVecInstance | number>(edge: T, x: T): T;
function cpuStep<T extends AnyFloatVecInstance | number>(edge: T, x: T): T {
  assertKind([edge, x], floatKind);
  assertEqualKinds(edge, x);
  if (typeof edge === 'number') {
    return (edge <= (x as number) ? 1.0 : 0.0) as T;
  }
  throw new MissingCpuImplError(missingCpuMessage('step on vectors'));
}

export const step = /* @__PURE__ */ floatBuiltin('step', cpuStep, 2);

function cpuTan(value: number): number;
function cpuTan<T extends AnyFloatVecInstance>(value: T): T;
function cpuTan<T extends AnyFloatVecInstance | number>(value: T): T {
  assertKind(value, floatKind);
  if (typeof value === 'number') {
    return Math.tan(value) as T;
  }
  throw new MissingCpuImplError(missingCpuMessage('tan on vectors'));
}

export const tan = /* @__PURE__ */ floatBuiltin('tan', cpuTan);

export const tanh = /* @__PURE__ */ unaryFloat('tanh', Math.tanh);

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

export const trunc = /* @__PURE__ */ gpuOnly<UnaryNumeric<AnyFloatVecInstance>>(
  'trunc',
  floatSignature,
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
export const intdiv = /* @__PURE__ */ binaryOperator(
  'intdiv',
  '/',
  /* @__PURE__ */ unifyRestrictedSignature([ir.i32, ir.u32], [ir.i32, ir.u32, ir.abstractInt]),
  cpuIntdiv,
);
