/**
 * Shader signatures for `typegpu/std` functions whose CPU signatures erase scalar types to
 * `number`. The content mapper rewrites a call to an imported std function `f(...)` into
 * `__tgpu.builtin('f', f)(...)`, passing the original export name, so the checker can swap in
 * the signatures below.
 *
 * Signatures follow the `signature` callbacks in `typegpu/src/std`. Most of them unify their
 * arguments with `getBestConversion`, which converts abstract scalars losslessly and falls back
 * to implicit casts between concrete scalars, so scalar parameters accept any numeric scalar
 * unless TypeGPU dispatches on the exact type (`frexp`, `modf`, `ldexp`) or the WGSL builtin
 * needs integers. Vectors never convert, apart from abstract components. A function called only
 * with abstract arguments runs on the CPU at resolution time and keeps an abstract result.
 */

import type * as d from 'typegpu/data';
import type { Arithmetic3, Float3, Index, Integer } from './conversions.js';
import type {
  Binary,
  ConcreteScalar,
  FloatPair,
  BoolVec,
  Fits,
  IntScalar,
  IntVec,
  IsGenericVec,
  IsPlain,
  NumVec,
  SameVec,
  UintVec,
  Elem,
  FloatResult,
  FloatVec,
  Materialize,
  SelectResult,
  SignedVec,
  Unary,
  Unify,
} from './operators.js';

type Std = typeof import('typegpu/std');

// #region Operand categories

type F32Vec = d.v2f | d.v3f | d.v4f;
type AnyAtomic = d.atomicI32 | d.atomicU32;
type Never<T> = [T] extends [never] ? true : false;

/**
 * Intersected with a parameter of type `T`, reports `Allowed` when `T` doesn't fit. Inferring `T`
 * from the bare parameter, rather than through a conditional type, also works for deferred types
 * such as `Materialize<T>` of a polymorphic parameter.
 */
type Check<T, Allowed> = Fits<T, Allowed> extends true ? unknown : Allowed;

/** Rejects arguments for which `Result` is `never`. */
type Valid<Result> = Never<Result> extends true ? never : unknown;

// #endregion

// #region Unification

/**
 * The type same-shaped arguments unify to. Scalars convert like operands of arithmetic.
 * Vectors must match, since TypeGPU's `unify` leaves them alone.
 */
type Common<A, B> = [A] extends [NumVec]
  ? SameVec<A, B>
  : [A] extends [number]
    ? [B] extends [number]
      ? Unify<A, B>
      : never
    : never;

// Only scalar triples need a table. Vectors still require a matching
// shape, and unknown captured numbers use the pairwise approximation.
type Common3<A, B, C, FloatOnly extends boolean = false> = [A | B | C] extends [ConcreteScalar]
  ? (FloatOnly extends true ? Float3 : Arithmetic3)[Index<A>][Index<B>][Index<C>]
  : FloatOnly extends true
    ? FloatResult<Common<Common<A, B>, C>>
    : Common<Common<A, B>, C>;

/**
 * Like `Check`, also requiring `T` to unify with an earlier argument `Prev`. Checking against the
 * first argument suffices, since scalars always unify and vectors must all match it.
 */
type Next<Prev, T, Allowed> = NextOf<NoInfer<Prev>, T, Allowed>;
type NextOf<Prev, T, Allowed> =
  Fits<T, Allowed> extends true
    ? Never<Common<Prev, T>> extends true
      ? Prev // Every branch must accept a deferred `T`, e.g. a polymorphic vector.
      : unknown
    : Allowed;

// #endregion

// #region Result types

/** The result of a function restricted to concrete integers, e.g. `countOneBits`. */
type IntResult<T> =
  IsPlain<T> extends true
    ? T
    : [T] extends [IntVec]
      ? T
      : [T] extends [d.abstractFloat]
        ? d.i32
        : [T] extends [d.u32]
          ? d.u32
          : d.i32;

/** `length` and `distance` return `f16` for half precision inputs and `f32` otherwise. */
type HalfOrF32<T> = [T] extends [d.abstractFloat] ? d.f32 : [T] extends [d.f16] ? d.f16 : d.f32;
type LengthResult<T> =
  IsGenericVec<T> extends true ? number : HalfOrF32<[T] extends [NumVec] ? Elem<T> : T>;

/** Abstract integers pick `i32` before `abstractFloat`, and `u32` casts to `f32`. */
type SignResult<T> =
  IsPlain<T> extends true
    ? T
    : [T] extends [d.abstractInt]
      ? d.i32
      : [T] extends [d.abstractFloat]
        ? T
        : [T] extends [d.u32]
          ? d.f32
          : T;

/** `frexp`, `modf` and `ldexp` look their signature up by the exact argument type. */
type ExactFloat<T> =
  IsPlain<T> extends true
    ? unknown
    : IsGenericVec<T> extends true
      ? unknown
      : [T] extends [d.abstractInt]
        ? never // An integral literal like `1.0` has no entry. Write `1.5` or `d.f32(1)`.
        : [T] extends [d.f32 | d.f16 | FloatVec]
          ? unknown
          : d.f32 | d.f16 | FloatVec;

type IntOf<V> = V extends { kind: `vec2${string}` }
  ? d.v2i
  : V extends { kind: `vec3${string}` }
    ? d.v3i
    : V extends { kind: `vec4${string}` }
      ? d.v4i
      : never;

type FrexpResult<T> =
  IsPlain<T> extends true
    ? { fract: number; exp: number }
    : [T] extends [NumVec]
      ? { fract: T; exp: IntOf<T> }
      : [T] extends [d.f32]
        ? [d.f32] extends [T]
          ? { fract: d.f32; exp: d.i32 }
          : { fract: d.abstractFloat; exp: d.abstractInt }
        : { fract: d.f16; exp: d.i32 };

type ModfResult<T> = { fract: T; whole: T };

/** The exponent `ldexp` converts its second argument to. */
type LdexpExponent<T> =
  IsPlain<T> extends true
    ? number
    : [T] extends [NumVec]
      ? IntOf<T>
      : [d.f32] extends [T]
        ? number
        : [d.f16] extends [T]
          ? number
          : d.abstractInt;

type AtomicElem<A> = A extends d.atomicU32 ? d.u32 : A extends d.atomicI32 ? d.i32 : number;

type BoolVecOf<V> = V extends { kind: `vec2${string}` }
  ? d.v2b
  : V extends { kind: `vec3${string}` }
    ? d.v3b
    : V extends { kind: `vec4${string}` }
      ? d.v4b
      : never;

// #endregion

// #region Signatures

type FloatArg = number | FloatVec;
type NumArg = number | NumVec;
type IntArg = number | IntVec;

/** Float functions: scalars cast to a float, vectors must be float vectors. */
type FloatUnary = <T>(value: T & Check<T, FloatArg>) => FloatResult<T>;
type FloatBinary = <A, B>(
  a: A & Check<A, FloatArg>,
  b: B & Next<A, B, FloatArg>,
) => [A] extends [NumVec] ? Common<A, B> : FloatPair<A, B>;
type FloatTernary = <A, B, C>(
  a: A & Check<A, FloatArg>,
  b: B & Next<A, B, FloatArg>,
  c: C & Next<A, C, FloatArg>,
) => Common3<A, B, C, true>;

/** Integer functions: WGSL only accepts `i32`, `u32` and their vectors. */
type IntUnary = <T>(value: T & Check<T, IntArg>) => IntResult<T>;

// For longer lists use the exact first triple then approximate the remaining
// arguments pairwise. The full scalar table would grow sixfold per argument.
type Fold<T, Rest extends number[]> = Rest extends [infer Head, ...infer Tail extends number[]]
  ? Fold<Unify<T, Head>, Tail>
  : T;

/** Variadic `min` and `max` unify all of their arguments without a restriction. */
type Variadic = {
  <T extends NumArg>(value: T): T;
  <A, B>(a: A & Check<A, NumArg>, b: B & Next<A, B, NumArg>): Common<A, B>;
  <A, B, C>(
    a: A & Check<A, NumArg>,
    b: B & Next<A, B, NumArg>,
    c: C & Next<A, C, NumArg>,
  ): Common3<A, B, C>;
  <A extends number, B extends number, C extends number, Rest extends [number, ...number[]]>(
    a: A,
    b: B,
    c: C,
    ...rest: Rest
  ): Fold<Common3<A, B, C>, Rest>;
  <V extends NumVec>(first: V, ...rest: NoInfer<V>[]): V;
};

/** Subgroup operations keep their argument, without running on the CPU. */
type SubgroupUnary<Allowed> = <T>(e: T & Check<T, Allowed>) => Materialize<T>;
type SubgroupIndexed = <T>(e: T & Check<T, NumArg>, index: number) => Materialize<T>;

type BinaryOperator<Op> = <L, R>(lhs: L, rhs: R & Valid<Binary<L, Op, R>>) => Binary<L, Op, R>;

type AtomicOp = <A extends AnyAtomic>(atomic: A, value: number) => AtomicElem<A>;

type Derivative = <T>(value: T & Check<T, number | F32Vec>) => [T] extends [NumVec] ? T : d.f32;

type U32Result<K extends keyof Std> = (...args: Parameters<Std[K]>) => d.u32;

// Bitcasts preserve the byte size, which determines the allowed targets.
type BitcastTargets = {
  f16: 'f16';
  f32: 'f32' | 'i32' | 'u32' | 'vec2h';
  i32: 'f32' | 'i32' | 'u32' | 'vec2h';
  u32: 'f32' | 'i32' | 'u32' | 'vec2h';
  vec2h: 'f32' | 'i32' | 'u32' | 'vec2h';
  vec3h: 'vec3h';
  vec2f: 'vec2f' | 'vec2i' | 'vec2u' | 'vec4h';
  vec2i: 'vec2f' | 'vec2i' | 'vec2u' | 'vec4h';
  vec2u: 'vec2f' | 'vec2i' | 'vec2u' | 'vec4h';
  vec4h: 'vec2f' | 'vec2i' | 'vec2u' | 'vec4h';
  vec3f: 'vec3f' | 'vec3i' | 'vec3u';
  vec3i: 'vec3f' | 'vec3i' | 'vec3u';
  vec3u: 'vec3f' | 'vec3i' | 'vec3u';
  vec4f: 'vec4f' | 'vec4i' | 'vec4u';
  vec4i: 'vec4f' | 'vec4i' | 'vec4u';
  vec4u: 'vec4f' | 'vec4i' | 'vec4u';
};
type Scalars = { f32: d.f32; f16: d.f16; u32: d.u32; i32: d.i32 };
type Value<S> = S extends { type: infer K extends keyof Scalars } ? Scalars[K] : d.InferGPU<S>;

type DeprecatedBitcast<From, To extends [number, ...NumVec[]]> = <T>(
  value: T & Check<T, From>,
) => [T] extends [NumVec]
  ? T extends { kind: `vec2${string}` }
    ? To[1]
    : T extends { kind: `vec3${string}` }
      ? To[2]
      : To[3]
  : To[0];

type Builtins = {
  // Float functions
  [K in
    | 'acos'
    | 'acosh'
    | 'asin'
    | 'asinh'
    | 'atan'
    | 'atanh'
    | 'ceil'
    | 'cos'
    | 'cosh'
    | 'degrees'
    | 'exp'
    | 'exp2'
    | 'floor'
    | 'fract'
    | 'inverseSqrt'
    | 'log'
    | 'log2'
    | 'radians'
    | 'round'
    | 'saturate'
    | 'sin'
    | 'sinh'
    | 'sqrt'
    | 'tan'
    | 'tanh'
    | 'trunc']: FloatUnary;
} & { [K in 'atan2' | 'pow' | 'step']: FloatBinary } & {
  [K in 'smoothstep' | 'fma']: FloatTernary;
} & {
  [K in
    | 'countLeadingZeros'
    | 'countOneBits'
    | 'countTrailingZeros'
    | 'firstLeadingBit'
    | 'firstTrailingBit'
    | 'reverseBits']: IntUnary;
} & { [K in 'min' | 'max']: Variadic } & {
  [K in 'subgroupAdd' | 'subgroupExclusiveAdd' | 'subgroupInclusiveAdd']: SubgroupUnary<NumArg>;
} & {
  [K in
    | 'subgroupBroadcastFirst'
    | 'subgroupMax'
    | 'subgroupMin'
    | 'subgroupMul'
    | 'subgroupExclusiveMul'
    | 'subgroupInclusiveMul'
    | 'quadSwapDiagonal'
    | 'quadSwapX'
    | 'quadSwapY']: SubgroupUnary<NumArg>;
} & {
  [K in 'subgroupAnd' | 'subgroupOr' | 'subgroupXor']: SubgroupUnary<IntScalar | IntVec>;
} & {
  [K in
    | 'subgroupBroadcast'
    | 'subgroupShuffle'
    | 'subgroupShuffleDown'
    | 'subgroupShuffleUp'
    | 'subgroupShuffleXor'
    | 'quadBroadcast']: SubgroupIndexed;
} & {
  [K in
    | 'atomicAdd'
    | 'atomicSub'
    | 'atomicMax'
    | 'atomicMin'
    | 'atomicAnd'
    | 'atomicOr'
    | 'atomicXor'
    | 'atomicExchange']: AtomicOp;
} & {
  [K in
    | 'dpdx'
    | 'dpdxCoarse'
    | 'dpdxFine'
    | 'dpdy'
    | 'dpdyCoarse'
    | 'dpdyFine'
    | 'fwidth'
    | 'fwidthCoarse'
    | 'fwidthFine']: Derivative;
} & {
  [K in
    | 'pack2x16float'
    | 'pack2x16snorm'
    | 'pack2x16unorm'
    | 'pack4x8snorm'
    | 'pack4x8unorm'
    | 'pack4xI8'
    | 'pack4xI8Clamp'
    | 'pack4xU8'
    | 'pack4xU8Clamp'
    | 'textureNumLayers'
    | 'textureNumLevels'
    | 'textureNumSamples']: U32Result<K>;
} & {
  add: BinaryOperator<'+'>;
  sub: BinaryOperator<'-'>;
  mul: BinaryOperator<'*'>;
  div: BinaryOperator<'/'>;
  // Scalar `mod` is restricted to floats like `div`, unlike the `%` operator.
  mod: BinaryOperator<'/'>;
  neg<T>(value: T & Valid<Unary<'-', T>>): Unary<'-', T>;

  abs<T>(value: T & Check<T, NumArg>): T;
  sign<T>(value: T & Check<T, number | SignedVec>): SignResult<T>;
  clamp<A, B, C>(
    value: A & Check<A, NumArg>,
    low: B & Next<A, B, NumArg>,
    high: C & Next<A, C, NumArg>,
  ): Common3<A, B, C>;
  /** A vector mix takes a scalar or matching vector weight. */
  mix<A, B, C>(
    e1: A & Check<A, FloatArg>,
    e2: B & Next<A, B, FloatArg>,
    e3: C & ([C] extends [number] ? Check<C, FloatArg> : Next<A, C, FloatArg>),
  ): [A] extends [NumVec] ? A : Common3<A, B, C, true>;
  quantizeToF16<T>(value: T & Check<T, number | F32Vec>): [T] extends [NumVec] ? T : d.f32;

  frexp<T>(value: T & ExactFloat<T>): FrexpResult<T>;
  modf<T>(value: T & ExactFloat<T>): ModfResult<T>;
  ldexp<T, E>(
    value: T & ExactFloat<T>,
    exponent: E & ([E] extends [LdexpExponent<T>] ? unknown : LdexpExponent<T>),
  ): T;

  dot<A, B>(left: A & Check<A, NumVec>, right: B & Next<A, B, NumVec>): Elem<Common<A, B>>;
  length<T>(value: T & Check<T, FloatArg>): LengthResult<T>;
  distance<A, B>(
    left: A & Check<A, FloatArg>,
    right: B & Next<A, B, FloatArg>,
  ): LengthResult<Common<A, B>>;
  determinant(matrix: d.m2x2f | d.m3x3f | d.m4x4f): d.f32;

  /** Floats cast to integers, as documented. */
  intdiv<A, B>(
    lhs: A & Check<A, number>,
    rhs: B & Check<B, number>,
  ): [A | B] extends [ConcreteScalar] ? Integer[Index<A>][Index<B>] : IntResult<Unify<A, B>>;
  extractBits<T>(e: T & Check<T, IntArg>, offset: number, count: number): IntResult<T>;
  insertBits<A, B>(
    e: A & Check<A, IntArg>,
    newbits: B & Next<A, B, IntArg>,
    offset: number,
    count: number,
  ): IntResult<Common<A, B>>;
  dot4U8Packed(e1: number, e2: number): d.u32;
  dot4I8Packed(e1: number, e2: number): d.i32;

  bitcastU32toF32: DeprecatedBitcast<d.u32 | UintVec, [d.f32, d.v2f, d.v3f, d.v4f]>;
  bitcastU32toI32: DeprecatedBitcast<d.u32 | UintVec, [d.i32, d.v2i, d.v3i, d.v4i]>;
  bitcastF32toU32: DeprecatedBitcast<d.f32 | F32Vec, [d.u32, d.v2u, d.v3u, d.v4u]>;
  bitcast<
    From extends { type: keyof BitcastTargets },
    To extends { type: BitcastTargets[From['type']] },
  >(
    from: From,
    to: To,
  ): <T>(value: T & Check<T, Value<From>>) => Value<To>;

  /**
   * Arrays with a known length give an abstract integer, runtime-sized ones a `u32`. Array values
   * don't carry their length in TypeScript, so assume a `u32`.
   */
  arrayLength(array: Parameters<Std['arrayLength']>[0]): d.u32;
  select<F, T>(
    f: F,
    t: T & Valid<SelectResult<F, T>>,
    condition: [F] extends [NumVec | BoolVec] ? boolean | BoolVecOf<F> : boolean,
  ): SelectResult<F, T>;

  atomicLoad<A extends AnyAtomic>(atomic: A): AtomicElem<A>;
  atomicCompareExchangeWeak<A extends AnyAtomic>(
    atomic: A,
    compare: number,
    value: number,
  ): { old_value: AtomicElem<A>; exchanged: boolean };
  workgroupUniformLoad: (<A extends AnyAtomic>(value: A) => AtomicElem<A>) &
    Std['workgroupUniformLoad'];

  // Depth textures sample and load `f32`, other overloads are unchanged.
  textureDimensions: ((texture: d.texture1d | d.textureStorage1d) => d.u32) &
    ((texture: d.texture1d, level: number) => d.u32) &
    Std['textureDimensions'];
  textureLoad: ((
    texture: d.textureDepth2d | d.textureDepthMultisampled2d,
    coords: d.v2i | d.v2u,
    levelOrSample: number,
  ) => d.f32) &
    ((
      texture: d.textureDepth2dArray,
      coords: d.v2i | d.v2u,
      arrayIndex: number,
      level: number,
    ) => d.f32) &
    Std['textureLoad'];
  textureSample: ((
    texture: d.textureDepth2d,
    sampler: d.sampler,
    coords: d.v2f,
    offset?: d.v2i,
  ) => d.f32) &
    ((
      texture: d.textureDepth2dArray,
      sampler: d.sampler,
      coords: d.v2f,
      arrayIndex: number,
      offset?: d.v2i,
    ) => d.f32) &
    ((
      texture: d.textureDepthCube,
      sampler: d.sampler,
      coords: d.v3f,
      arrayIndex?: number,
    ) => d.f32) &
    Std['textureSample'];
  textureSampleLevel: ((
    texture: d.textureDepth2d,
    sampler: d.sampler,
    coords: d.v2f,
    level: number,
    offset?: d.v2i,
  ) => d.f32) &
    ((
      texture: d.textureDepth2dArray,
      sampler: d.sampler,
      coords: d.v2f,
      arrayIndex: number,
      level: number,
      offset?: d.v2i,
    ) => d.f32) &
    ((texture: d.textureDepthCube, sampler: d.sampler, coords: d.v3f, level: number) => d.f32) &
    Std['textureSampleLevel'];
  textureSampleCompare: TextureSampleCompare;
  textureSampleCompareLevel: TextureSampleCompare;
};

/** `textureSampleCompare` and `textureSampleCompareLevel` share their overloads. */
type TextureSampleCompare = {
  (
    texture: d.textureDepth2d,
    sampler: d.comparisonSampler,
    coords: d.v2f,
    depthRef: number,
    offset?: d.v2i,
  ): d.f32;
  (
    texture: d.textureDepth2dArray,
    sampler: d.comparisonSampler,
    coords: d.v2f,
    arrayIndex: number,
    depthRef: number,
    offset?: d.v2i,
  ): d.f32;
  (
    texture: d.textureDepthCube,
    sampler: d.comparisonSampler,
    coords: d.v3f,
    depthRef: number,
  ): d.f32;
  (
    texture: d.textureDepthCubeArray,
    sampler: d.comparisonSampler,
    coords: d.v3f,
    arrayIndex: number,
    depthRef: number,
  ): d.f32;
};

// #endregion

/**
 * Swap in the shader signature of a std function. The import spelling decides the key, and a
 * structural check makes sure the value is still that std function.
 */
export declare function builtin<K extends string, T>(
  key: K,
  value: T,
): K extends keyof Builtins & keyof Std ? (T extends Std[K] ? Builtins[K] : T) : T;
