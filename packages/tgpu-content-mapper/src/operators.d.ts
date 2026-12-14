/**
 * Type-only helpers the `.tgpu` content mapper targets when it rewrites operators
 * inside 'use gpu' functions:
 *
 * - `a + b`  -> `__tgpu.binary(a, '+', b)`
 * - `-a`     -> `__tgpu.unary('-', a)`
 * - `let x = e` -> `let x = __tgpu.materialize(e)`
 * - `1`, `1.5` -> mapped to `__tgpuLiterals['1']`, `__tgpuLiterals['1.5']`
 *
 * Validity follows WGSL, adjusted to what TypeGPU accepts at runtime (`===`/`!==` instead of
 * `==`/`!=`, `/` on scalars converting to floats, `>>>` for u32, `!` on bool scalars only).
 * Plain `number` stands for a numeric scalar of unknown type, so imprecisely typed TypeGPU APIs
 * keep working: it combines with any numeric scalar, and a concrete partner decides the result.
 *
 * Invalid left operands are reported on `lhs`, invalid right operands on `rhs`, so errors land on
 * the original operand. Invalid operators are reported on `op`.
 */

import type * as d from 'typegpu/data';
import type { Arithmetic, Float, Index, Select } from './conversions.js';

export type ArithmeticOp = '+' | '-' | '*' | '/' | '%' | '**';
export type BitwiseOp = '&' | '|' | '^';
export type ShiftOp = '<<' | '>>' | '>>>';
export type ComparisonOp = '===' | '!==' | '<' | '<=' | '>' | '>=';
export type LogicalOp = '&&' | '||';
export type BinaryOp = ArithmeticOp | BitwiseOp | ShiftOp | ComparisonOp | LogicalOp;
export type UnaryOp = '-' | '~' | '!';

// Only emitted when both operands have the same materialized scalar type,
// or one is an abstract integer. Preserve the generic instead of instantiating
// another conditional type. Division and exponentiation have different rules.
type PreservingOp = '+' | '-' | '*' | '%';
export declare function preserving<T extends number>(
  lhs: T,
  op: PreservingOp,
  rhs: NoInfer<T> | d.abstractInt,
): T;
export declare function preserving<T extends number>(
  lhs: d.abstractInt,
  op: PreservingOp,
  rhs: T,
): T;

// Direct overloads let TS defer numeric inference in a polymorphic body.
// The more general signature below handles matrix shapes and diagnostics.
export declare function binary<L extends number, R extends number>(
  lhs: L,
  op: PreservingOp,
  rhs: R,
): Unify<L, R>;
export declare function binary<L extends number, R extends number>(
  lhs: L,
  op: '/' | '**',
  rhs: R,
): FloatPair<L, R>;
export declare function binary<V extends d.vecBase>(
  lhs: V,
  op: Exclude<ArithmeticOp, '**'>,
  rhs: NoInfer<V> | number,
): V;
export declare function binary<V extends d.vecBase>(
  lhs: number,
  op: Exclude<ArithmeticOp, '**'>,
  rhs: V,
): V;
export declare function binary<L, Op extends BinaryOp, R>(
  lhs: BinaryOp extends Op ? L : Check<L, LhsOk<L, Op>, LhsOf<Op>>,
  op: Op,
  rhs: BinaryOp extends Op
    ? R
    : LhsOk<L, Op> extends false
      ? R
      : Check<R, Ok<Binary<L, Op, R>>, RhsOf<L, Op>>,
): Binary<L, Op, R>;

export declare function unary<Op extends UnaryOp, T>(
  op: Op,
  arg: UnaryOp extends Op ? T : Check<T, Ok<Unary<Op, T>>, UnaryArgOf<Op>>,
): Unary<Op, T>;

/** The type a `let`/`var` declaration gives its initializer: abstract numerics become concrete. */
export declare function materialize<T extends number>(value: T): ScalarValue<T>;
export declare function materialize<T extends NumVec>(value: T): T;
export declare function materialize<T>(value: T): Materialize<T>;

// A captured JS literal such as 42 supplies no shader schema. Widen it at
// a numeric parameter boundary so twice(42) cannot claim to return exactly 42.
// Leave ordinary bindings and unions of branded shader types alone.
type Concrete<T> = IsPlain<T> extends true ? number : ScalarValue<T>;
export declare function argument<T>(value: T): Concrete<T>;

type ScalarValue<T> = [T] extends [d.abstractInt]
  ? d.i32
  : [T] extends [d.abstractFloat]
    ? d.f32
    : // Intersections used in builtin parameters can erase the display name.
      // Restore the public scalar alias for editor hovers.
      [T] extends [d.f16]
      ? d.f16
      : [T] extends [d.f32]
        ? d.f32
        : [T] extends [d.u32]
          ? d.u32
          : [T] extends [d.i32]
            ? d.i32
            : T;
export type Materialize<T> = [T] extends [boolean] ? boolean : ScalarValue<T>;

// #region Operand categories

export type NumVec = d.vecBase;
export type BoolVec = d.v2b | d.v3b | d.v4b;
type Mat = d.m2x2f | d.m3x3f | d.m4x4f;
/** Concrete scalars, used to build expected-type messages. Abstract ones are assignable to them. */
export type ConcreteScalar = d.f32 | d.f16 | d.i32 | d.u32;
export type IntScalar = d.i32 | d.u32;
type SignedScalar = d.i32 | d.f32 | d.f16;
export type IntVec = d.v2i | d.v3i | d.v4i | d.v2u | d.v3u | d.v4u;
export type UintVec = d.v2u | d.v3u | d.v4u;
export type FloatVec = d.v2f | d.v3f | d.v4f | d.v2h | d.v3h | d.v4h;
export type SignedVec = FloatVec | d.v2i | d.v3i | d.v4i;

/** Every operand the helpers know about. Used to list what a failing operand could have been. */
type AnyOperand = ConcreteScalar | boolean | FloatVec | IntVec | BoolVec | Mat | undefined;

/** Also covers captured JS numeric literal types, e.g. an outer const epsilon. */
export type IsPlain<T> = [T] extends [number]
  ? [T] extends [ConcreteScalar]
    ? false
    : true
  : false;

/** Exactly `vecBase`, a numeric vector of unknown size and component type. */
export type IsGenericVec<T> = [T] extends [NumVec] ? (NumVec extends T ? true : false) : false;

/**
 * Whether `T` is accepted where `Allowed` is expected. `number` and `vecBase` are accepted wherever
 * some numeric scalar or vector is, since their precise type is unknown.
 */
export type Fits<T, Allowed> =
  IsPlain<T> extends true
    ? Ok<Extract<Allowed, number>>
    : IsGenericVec<T> extends true
      ? Ok<Extract<Allowed, NumVec>>
      : [T] extends [Allowed]
        ? true
        : false;

type IsAbstract<T> = [T] extends [d.abstractFloat] ? true : false;

/** The scalar type a vector is made of. `vecBase` has an unknown one. */
export type Elem<V> =
  IsGenericVec<V> extends true
    ? number
    : V extends { kind: `vec${number}f` }
      ? d.f32
      : V extends { kind: `vec${number}h` }
        ? d.f16
        : V extends { kind: `vec${number}i` }
          ? d.i32
          : V extends { kind: `vec${number}u` }
            ? d.u32
            : V extends { kind: `vec${number}<bool>` }
              ? boolean
              : never;

/** The vector a square matrix is multiplied with. */
type Col<M> = M extends Mat ? M['columns'][0] : never;

type UintVecOf<V> = V extends { kind: `vec2${string}` }
  ? d.v2u
  : V extends { kind: `vec3${string}` }
    ? d.v3u
    : V extends { kind: `vec4${string}` }
      ? d.v4u
      : UintVec;

// #endregion

// #region Unification

// Captured JS numbers may lack a schema. Use the other operand when it is
// concrete. For known types use the actual resolver's ordered conversions.
export type Unify<A, B> =
  IsPlain<A> extends true
    ? IsPlain<B> extends true
      ? number
      : IsAbstract<B> extends true
        ? number
        : B
    : IsPlain<B> extends true
      ? IsAbstract<A> extends true
        ? number
        : A
      : Arithmetic[Index<A>][Index<B>];

export type FloatPair<A, B> = [A | B] extends [ConcreteScalar]
  ? Float[Index<A>][Index<B>]
  : FloatResult<Unify<A, B>>;

export type FloatResult<T> = T extends d.abstractFloat
  ? d.abstractFloat
  : T extends IntScalar
    ? d.f32
    : T;

export type SameVec<A, B> =
  IsGenericVec<A> extends true
    ? [B] extends [NumVec]
      ? B
      : never
    : IsGenericVec<B> extends true
      ? [A] extends [NumVec]
        ? A
        : never
      : [A] extends [B]
        ? [B] extends [A]
          ? A
          : never
        : never;

type SameMat<A, B> = [A] extends [B] ? ([B] extends [A] ? A : never) : never;

/** A vector combined with a scalar that converts to its component type. */
type Splat<V, S> = [Unify<S, Elem<V>>] extends [never] ? never : V;

/** `+ - % /` on numeric scalars and vectors, with scalars splatted onto vectors. */
type ComponentWise<L, R, Scalar = Unify<L, R>> = [L] extends [NumVec]
  ? [R] extends [NumVec]
    ? SameVec<L, R>
    : [R] extends [number]
      ? Splat<L, R>
      : never
  : [L] extends [number]
    ? [R] extends [NumVec]
      ? Splat<R, L>
      : [R] extends [number]
        ? Scalar
        : never
    : never;

// #endregion

// #region Binary results

type Ok<T> = [T] extends [never] ? false : true;

/** `T` when valid, otherwise the expected type, or `never` if `T` would sneak through it. */
type Check<T, Valid, Expected> = Valid extends true ? T : [T] extends [Expected] ? never : Expected;

export type Binary<L, Op, R> = Op extends '+' | '-'
  ? MatAdd<L, R>
  : Op extends '%'
    ? ComponentWise<L, R>
    : Op extends '*'
      ? Mul<L, R>
      : Op extends '/'
        ? ComponentWise<L, R, FloatPair<L, R>>
        : Op extends '**'
          ? Power<L, R>
          : Op extends BitwiseOp
            ? Bitwise<L, Op, R>
            : Op extends ShiftOp
              ? Shift<L, Op, R>
              : Op extends ComparisonOp
                ? Comparison<L, Op, R>
                : Op extends LogicalOp
                  ? [L | R] extends [boolean]
                    ? boolean
                    : never
                  : never;

type Power<L, R> =
  Fits<L, ConcreteScalar | FloatVec> extends true
    ? Fits<R, ConcreteScalar | FloatVec> extends true
      ? [L | R] extends [number]
        ? FloatPair<L, R>
        : [L | R] extends [NumVec]
          ? SameVec<L, R>
          : never
      : never
    : never;

type MatAdd<L, R> = [L | R] extends [Mat] ? SameMat<L, R> : ComponentWise<L, R>;

type Mul<L, R> = [L] extends [Mat]
  ? [R] extends [Mat]
    ? SameMat<L, R>
    : [R] extends [NumVec]
      ? SameVec<R, Col<L>>
      : Fits<R, ConcreteScalar> extends true
        ? L
        : never
  : [R] extends [Mat]
    ? [L] extends [NumVec]
      ? SameVec<L, Col<R>>
      : Fits<L, ConcreteScalar> extends true
        ? R
        : never
    : ComponentWise<L, R>;

type Bitwise<L, Op, R> = [L | R] extends [boolean | BoolVec]
  ? Op extends '^'
    ? never
    : [L | R] extends [boolean]
      ? boolean
      : SameVec<L, R>
  : Fits<L, IntScalar | IntVec> extends true
    ? Fits<R, IntScalar | IntVec> extends true
      ? [L | R] extends [number]
        ? Unify<L, R>
        : [L | R] extends [NumVec]
          ? SameVec<L, R>
          : never
      : never
    : never;

type Shift<L, Op, R> =
  LhsOk<L, Op> extends true
    ? [L] extends [NumVec]
      ? [R] extends [UintVecOf<L>]
        ? L
        : never
      : Fits<R, ConcreteScalar> extends true
        ? L
        : never
    : never;

/** `>>>` is TypeGPU's way to spell a logical shift, so it is limited to unsigned integers. */
type ShiftLhs<Op> = Op extends '>>>' ? d.u32 | UintVec : IntScalar | IntVec;

type Comparison<L, Op, R> = [L | R] extends [number]
  ? Ok<Unify<L, R>> extends true
    ? boolean
    : never
  : Op extends '===' | '!=='
    ? [L | R] extends [boolean]
      ? boolean
      : // Comparing to `undefined` is resolved at compile time, e.g. for omitted optional parameters
        undefined extends L | R
        ? boolean
        : never
    : never;

/** Whether `L` can be the left operand of `Op` with some right operand. */
type LhsOk<L, Op> = Op extends '>>>'
  ? IsAbstract<L> extends true
    ? false
    : Fits<L, LhsOf<Op>>
  : Op extends '===' | '!=='
    ? undefined extends L
      ? true
      : Fits<L, LhsOf<Op>>
    : Fits<L, LhsOf<Op>>;

/** Types a left operand of `Op` can have, ignoring the right operand. */
type LhsOf<Op> = Op extends '+' | '-' | '*'
  ? ConcreteScalar | NumVec | Mat
  : Op extends '/' | '%'
    ? ConcreteScalar | NumVec
    : Op extends '**'
      ? ConcreteScalar | FloatVec
      : Op extends '&' | '|'
        ? IntScalar | IntVec | boolean | BoolVec
        : Op extends '^'
          ? IntScalar | IntVec
          : Op extends ShiftOp
            ? ShiftLhs<Op>
            : Op extends '===' | '!=='
              ? ConcreteScalar | boolean | undefined
              : Op extends ComparisonOp
                ? ConcreteScalar
                : boolean;

/** Every right operand `L op R` accepts, as a readable expected type in error messages. */
type RhsOf<L, Op, R = AnyOperand> = R extends unknown
  ? Ok<Binary<L, Op, R>> extends true
    ? R
    : never
  : never;

// #endregion

// #region Unary results

export type Unary<Op, T> =
  Fits<T, UnaryArgOf<Op>> extends true ? (Op extends '!' ? boolean : T) : never;

type UnaryArgOf<Op> = Op extends '-'
  ? SignedScalar | SignedVec
  : Op extends '~'
    ? IntScalar | IntVec
    : boolean;

// #endregion

// Compound assignment forces the result to the destination type, including
// integer division. The generated assignment also checks that the LHS is writable.
type Compound<L, Op, R> = Op extends '/' ? ComponentWise<L, R> : Binary<L, Op, R>;
type Stored<L, R> = [L | R] extends [number] ? L : R;
export declare function compound<
  L,
  Op extends Exclude<ArithmeticOp, '**'> | BitwiseOp | ShiftOp,
  R,
>(
  lhs: L,
  op: Op,
  rhs: R & (Ok<Compound<L, Op, R>> extends true ? unknown : never),
): Stored<L, Compound<L, Op, R>>;

// TS infers the target from the assignment. Keep non-numeric assignments
// checked as usual, including readonly destinations and mismatched shapes.
export declare function store<T extends number>(value: number): T;
export declare function store<T>(value: T): T;

// A runtime ternary uses select's concrete branch candidates. The resolver
// can cast a fractional literal to an integer here, unlike free arithmetic.
export type SelectResult<A, B> = [A | B] extends [number]
  ? [A | B] extends [ConcreteScalar]
    ? Select[Index<A>][Index<B>]
    : Unify<A, B>
  : [A | B] extends [boolean]
    ? boolean
    : [A | B] extends [NumVec | BoolVec]
      ? SameVec<A, B>
      : never;

export declare function choose<C extends boolean, A, B>(
  condition: C,
  yes: A,
  no: B & (boolean extends C ? (Ok<SelectResult<A, B>> extends true ? unknown : never) : unknown),
): boolean extends C ? SelectResult<A, B> : C extends true ? A : B;
