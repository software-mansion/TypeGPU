import { dualImpl } from '../core/function/dualImpl.ts';
import { stitch } from '../core/resolve/stitch.ts';
import { bool, f16, f32, i32, u32 } from '../data/numeric.ts';
import { isSnippetNumeric, snip } from '../data/snippet.ts';
import {
  vec2b,
  vec2f,
  vec2h,
  vec2i,
  vec2u,
  vec3b,
  vec3f,
  vec3h,
  vec3i,
  vec3u,
  vec4b,
  vec4f,
  vec4h,
  vec4i,
  vec4u,
} from '../data/vector.ts';
import { VectorOps } from '../data/vectorOps.ts';
import {
  booleanKind,
  floatKind,
  generalizeBoolFn,
  generalizeFn,
  kindOf,
  numericKind,
  numericOrBooleanKind,
  assertEqualKinds,
  assertKind,
  type ToBool,
} from '../data/generalizeFn.ts';
import {
  type AnyBooleanVecInstance,
  type AnyFloatVecInstance,
  type AnyNumericVecInstance,
  type AnyVec2Instance,
  type AnyVec3Instance,
  type AnyVecInstance,
  type AnyWgslData,
  type BaseData,
  isBool,
  isVec,
  isVecBool,
  isVecInstance,
  type v2b,
  type v3b,
  type v4b,
} from '../data/wgslTypes.ts';
import { SignatureNotSupportedError, WgslTypeError } from '../errors.ts';
import { signatureError, unify, unifyStrict } from '../tgsl/conversion.ts';
import { cpuCopy } from './copy.ts';
import { coerceToSnippet } from '../tgsl/generationHelpers.ts';

const numericScalars = [f32, f16, i32, u32];
const numericVecs = [
  vec2f,
  vec3f,
  vec4f,
  vec2h,
  vec3h,
  vec4h,
  vec2i,
  vec3i,
  vec4i,
  vec2u,
  vec3u,
  vec4u,
];
const numericTypes = [...numericScalars, ...numericVecs];
const numericOrBooleanTypes = [...numericTypes, bool, vec2b, vec3b, vec4b];

function correspondingBooleanSchema(dataType: BaseData) {
  if (!isVec(dataType)) {
    return bool;
  }
  if (dataType.componentCount === 2) {
    return vec2b;
  }
  if (dataType.componentCount === 3) {
    return vec3b;
  }
  return vec4b;
}

function comparisonArgTypes(args: BaseData[], restrictTo: BaseData[]): BaseData[] {
  const argTypes = unifyStrict(args, restrictTo);
  if (!argTypes) {
    throw signatureError(args, restrictTo, true);
  }
  return argTypes;
}

/**
 * Signature of a component-wise comparison, returning a boolean of the same shape as the arguments.
 */
function comparisonSignature(restrictTo: BaseData[]) {
  return (...args: BaseData[]) => {
    const argTypes = comparisonArgTypes(args, restrictTo);
    return { argTypes, returnType: correspondingBooleanSchema(argTypes[0] as BaseData) };
  };
}

// comparison

/**
 * Checks whether `lhs == rhs` on all components.
 * Equivalent to `all(eq(lhs, rhs))`.
 * @example
 * allEq(vec2f(0.0, 1.0), vec2f(0.0, 2.0)) // returns false
 * allEq(vec3u(0, 1, 2), vec3u(0, 1, 2)) // returns true
 */
export const allEq = dualImpl({
  name: 'allEq',
  signature: (...args) => ({
    argTypes: comparisonArgTypes(args, numericOrBooleanTypes),
    returnType: bool,
  }),
  normalImpl: <T extends AnyVecInstance>(lhs: T, rhs: T) => cpuAll(cpuEq(lhs, rhs)),
  codegenImpl: (ctx, [lhs, rhs]) => stitch`all(${ctx.gen.emitBinaryOp(lhs, '==', rhs)})`,
  sideEffects: false,
});

type Equatable = number | boolean | AnyVecInstance;
type Orderable = number | AnyNumericVecInstance;

/**
 * Creates the CPU implementation of a component-wise comparison.
 * `fn` is applied to each pair of components, or to the operands themselves if they're scalars.
 */
function cpuComparison<C extends Equatable>(
  validKinds: typeof numericKind,
  fn: (a: number, b: number) => boolean,
) {
  return <T extends C>(lhs: T, rhs: T): ToBool<T> => {
    assertKind([lhs, rhs], validKinds);
    assertEqualKinds(lhs, rhs);
    return generalizeBoolFn(fn, [lhs, rhs]);
  };
}

const cpuEq = cpuComparison<Equatable>(numericOrBooleanKind, (a, b) => a === b);

/**
 * Checks **component-wise** whether `lhs == rhs`.
 * This function does **not** return `bool`, for that use-case, wrap the result in `all`, or use `allEq`.
 * @example
 * eq(1, 1) // returns true
 * eq(vec2f(0.0, 1.0), vec2f(0.0, 2.0)) // returns vec2b(true, false)
 * eq(vec3u(0, 1, 2), vec3u(2, 1, 0)) // returns vec3b(false, true, false)
 * all(eq(vec4i(4, 3, 2, 1), vec4i(4, 3, 2, 1))) // returns true
 * allEq(vec4i(4, 3, 2, 1), vec4i(4, 3, 2, 1)) // returns true
 */
export const eq = dualImpl({
  name: 'eq',
  signature: comparisonSignature(numericOrBooleanTypes),
  normalImpl: cpuEq,
  codegenImpl: (ctx, [lhs, rhs]) => ctx.gen.emitBinaryOp(lhs, '==', rhs),
  sideEffects: false,
});

/**
 * Checks **component-wise** whether `lhs != rhs`.
 * This function does **not** return `bool`, for that use-case, wrap the result in `any`.
 * @example
 * ne(1, 1) // returns false
 * ne(vec2f(0.0, 1.0), vec2f(0.0, 2.0)) // returns vec2b(false, true)
 * ne(vec3u(0, 1, 2), vec3u(2, 1, 0)) // returns vec3b(true, false, true)
 * any(ne(vec4i(4, 3, 2, 1), vec4i(4, 2, 2, 1))) // returns true
 */
export const ne = dualImpl({
  name: 'ne',
  signature: comparisonSignature(numericOrBooleanTypes),
  normalImpl: cpuComparison<Equatable>(numericOrBooleanKind, (a, b) => !(a === b)),
  codegenImpl: (ctx, [lhs, rhs]) => ctx.gen.emitBinaryOp(lhs, '!=', rhs),
  sideEffects: false,
});

/**
 * Checks **component-wise** whether `lhs < rhs`.
 * This function does **not** return `bool`, for that use-case, wrap the result in `all`.
 * @example
 * lt(1, 2) // returns true
 * lt(vec2f(0.0, 0.0), vec2f(0.0, 1.0)) // returns vec2b(false, true)
 * lt(vec3u(0, 1, 2), vec3u(2, 1, 0)) // returns vec3b(true, false, false)
 * all(lt(vec4i(1, 2, 3, 4), vec4i(2, 3, 4, 5))) // returns true
 */
export const lt = dualImpl({
  name: 'lt',
  signature: comparisonSignature(numericTypes),
  normalImpl: cpuComparison<Orderable>(numericKind, (a, b) => a < b),
  codegenImpl: (ctx, [lhs, rhs]) => ctx.gen.emitBinaryOp(lhs, '<', rhs),
  sideEffects: false,
});

/**
 * Checks **component-wise** whether `lhs <= rhs`.
 * This function does **not** return `bool`, for that use-case, wrap the result in `all`.
 * @example
 * le(2, 2) // returns true
 * le(vec2f(0.0, 0.0), vec2f(0.0, 1.0)) // returns vec2b(true, true)
 * le(vec3u(0, 1, 2), vec3u(2, 1, 0)) // returns vec3b(true, true, false)
 * all(le(vec4i(1, 2, 3, 4), vec4i(2, 3, 3, 5))) // returns true
 */
export const le = dualImpl({
  name: 'le',
  signature: comparisonSignature(numericTypes),
  normalImpl: cpuComparison<Orderable>(numericKind, (a, b) => a <= b),
  codegenImpl: (ctx, [lhs, rhs]) => ctx.gen.emitBinaryOp(lhs, '<=', rhs),
  sideEffects: false,
});

/**
 * Checks **component-wise** whether `lhs > rhs`.
 * This function does **not** return `bool`, for that use-case, wrap the result in `all`.
 * @example
 * gt(1, 2) // returns false
 * gt(vec2f(0.0, 0.0), vec2f(0.0, 1.0)) // returns vec2b(false, false)
 * gt(vec3u(0, 1, 2), vec3u(2, 1, 0)) // returns vec3b(false, false, true)
 * all(gt(vec4i(2, 3, 4, 5), vec4i(1, 2, 3, 4))) // returns true
 */
export const gt = dualImpl({
  name: 'gt',
  signature: comparisonSignature(numericTypes),
  normalImpl: cpuComparison<Orderable>(numericKind, (a, b) => !(a < b) && !(a === b)),
  codegenImpl: (ctx, [lhs, rhs]) => ctx.gen.emitBinaryOp(lhs, '>', rhs),
  sideEffects: false,
});

/**
 * Checks **component-wise** whether `lhs >= rhs`.
 * This function does **not** return `bool`, for that use-case, wrap the result in `all`.
 * @example
 * ge(2, 1) // returns true
 * ge(vec2f(0.0, 0.0), vec2f(0.0, 1.0)) // returns vec2b(true, false)
 * ge(vec3u(0, 1, 2), vec3u(2, 1, 0)) // returns vec3b(false, true, true)
 * all(ge(vec4i(2, 2, 4, 5), vec4i(1, 2, 3, 4))) // returns true
 */
export const ge = dualImpl({
  name: 'ge',
  signature: comparisonSignature(numericTypes),
  normalImpl: cpuComparison<Orderable>(numericKind, (a, b) => !(a < b)),
  codegenImpl: (ctx, [lhs, rhs]) => ctx.gen.emitBinaryOp(lhs, '>=', rhs),
  sideEffects: false,
});

// logical ops

function cpuNot(value: boolean): boolean;
function cpuNot<T extends AnyBooleanVecInstance>(value: T): T;
function cpuNot<T extends AnyBooleanVecInstance | boolean>(value: T): T {
  assertKind(value, booleanKind);
  return generalizeBoolFn((a: boolean) => !a, [value]);
}

/**
 * Returns the logical negation of the given value.
 * For booleans returns `!value`.
 * For boolean vectors, returns **component-wise** `!value`.
 * @example
 * not(true) // returns false
 * not(vec3b(true, true, false)) // returns vec3b(false, false, true)
 */
export const not = dualImpl({
  name: 'not',
  signature: (arg) => {
    if (!isBool(arg) && !isVecBool(arg)) {
      throw new SignatureNotSupportedError([arg], [bool, vec2b, vec3b, vec4b]);
    }

    return {
      argTypes: [arg],
      returnType: arg,
    };
  },
  normalImpl: cpuNot,
  codegenImpl: (_ctx, [arg]) => stitch`!(${arg})`,
  sideEffects: false,
});

const cpuOr = <T extends AnyBooleanVecInstance>(lhs: T, rhs: T) => {
  assertKind([lhs, rhs], booleanKind);
  assertEqualKinds(lhs, rhs);
  return generalizeBoolFn((a: boolean, b: boolean) => a || b, [lhs, rhs]);
};

/**
 * Returns **component-wise** logical `or` result.
 * @example
 * or(vec2b(false, true), vec2b(false, false)) // returns vec2b(false, true)
 * or(vec3b(true, true, false), vec3b(false, true, false)) // returns vec3b(true, true, false)
 */
export const or = dualImpl({
  name: 'or',
  signature: (...argTypes) => ({ argTypes, returnType: argTypes[0] }),
  normalImpl: cpuOr,
  codegenImpl: (_ctx, [lhs, rhs]) => stitch`(${lhs} | ${rhs})`,
  sideEffects: false,
});

const cpuAnd = <T extends AnyBooleanVecInstance>(lhs: T, rhs: T) =>
  cpuNot(cpuOr(cpuNot(lhs), cpuNot(rhs)));

/**
 * Returns **component-wise** logical `and` result.
 * @example
 * and(vec2b(false, true), vec2b(true, true)) // returns vec2b(false, true)
 * and(vec3b(true, true, false), vec3b(false, true, false)) // returns vec3b(false, true, false)
 */
export const and = dualImpl({
  name: 'and',
  signature: (...argTypes) => ({ argTypes, returnType: argTypes[0] }),
  normalImpl: cpuAnd,
  codegenImpl: (_ctx, [lhs, rhs]) => stitch`(${lhs} & ${rhs})`,
  sideEffects: false,
});

// logical aggregation

const cpuAll = (value: boolean | AnyBooleanVecInstance) => {
  assertKind(value, booleanKind);
  if (typeof value === 'boolean') {
    return value;
  }
  return VectorOps.all[value.kind](value);
};

/**
 * Returns `true` if each component of `value` is true.
 * @example
 * all(vec2b(false, true)) // returns false
 * all(vec3b(true, true, true)) // returns true
 */
export const all = dualImpl({
  name: 'all',
  signature: (...argTypes) => ({ argTypes, returnType: bool }),
  normalImpl: cpuAll,
  codegenImpl: (_ctx, [value]) => stitch`all(${value})`,
  sideEffects: false,
});

/**
 * Returns `true` if any component of `value` is true.
 * @example
 * any(vec2b(false, true)) // returns true
 * any(vec3b(false, false, false)) // returns false
 */
export const any = dualImpl({
  name: 'any',
  signature: (...argTypes) => ({ argTypes, returnType: bool }),
  normalImpl: (value: AnyBooleanVecInstance) => !cpuAll(cpuNot(value)),
  codegenImpl: (_ctx, [arg]) => stitch`any(${arg})`,
  sideEffects: false,
});

// other

/**
 * Checks whether the given elements differ by at most the `precision` value.
 * Checks all elements of `lhs` and `rhs` if arguments are vectors.
 * @example
 * isCloseTo(0, 0.1) // returns false
 * isCloseTo(vec3f(0, 0, 0), vec3f(0.002, -0.009, 0)) // returns true
 *
 * @param {number} precision argument that specifies the maximum allowed difference, 0.01 by default.
 */
export const isCloseTo = dualImpl({
  name: 'isCloseTo',
  signature: (...args) => ({
    argTypes: args as AnyWgslData[],
    returnType: bool,
  }),
  // CPU implementation
  normalImpl: <T extends AnyFloatVecInstance | number>(
    lhs: T,
    rhs: T,
    precision = 0.01,
  ): boolean => {
    assertKind([lhs, rhs], floatKind);
    assertEqualKinds(lhs, rhs);
    const componentResult = generalizeBoolFn(
      (lhs, rhs) => Math.abs(lhs - rhs) < precision,
      [lhs, rhs],
    );
    return typeof componentResult === 'boolean' ? componentResult : all(componentResult);
  },
  // GPU implementation
  codegenImpl: (_ctx, [lhs, rhs, precision = snip(0.01, f32, /* origin */ 'constant', false)]) => {
    if (isSnippetNumeric(lhs) && isSnippetNumeric(rhs)) {
      return stitch`(abs(f32(${lhs}) - f32(${rhs})) <= ${precision})`;
    }
    if (!isSnippetNumeric(lhs) && !isSnippetNumeric(rhs)) {
      return stitch`all(abs(${lhs} - ${rhs}) <= ${_ctx.gen.typeInstantiation(lhs.dataType as BaseData, [coerceToSnippet(precision)])})`;
    }
    return 'false';
  },
  sideEffects: false,
});

function cpuSelect(f: boolean, t: boolean, cond: boolean): boolean;
function cpuSelect(f: number, t: number, cond: boolean): number;
function cpuSelect<T extends AnyVecInstance>(
  f: T,
  t: T,
  cond: boolean | (T extends AnyVec2Instance ? v2b : T extends AnyVec3Instance ? v3b : v4b),
): T;
function cpuSelect<T extends number | boolean | AnyVecInstance>(
  f: T,
  t: T,
  cond: AnyBooleanVecInstance | boolean,
) {
  assertKind([f, t], numericOrBooleanKind);
  assertEqualKinds(f, t);
  assertKind(cond, booleanKind);
  if (typeof cond === 'boolean') {
    return cpuCopy(cond ? t : f);
  }
  if (!isVecInstance(f) || f.length !== cond.length) {
    throw new WgslTypeError(
      `Select shape '(${kindOf(f)}, ${kindOf(t)}, ${kindOf(cond)})' is invalid.`,
    );
  }
  // generalizeFn will handle this fine, it just has no mixed type overload.
  return generalizeFn((f, t, c) => (c ? t : f), [f, t, cond as T]);
}

export const validSelectBranchTypes: AnyWgslData[] = [
  f32,
  f16,
  i32,
  u32,
  bool,
  vec2f,
  vec3f,
  vec4f,
  vec2h,
  vec3h,
  vec4h,
  vec2i,
  vec3i,
  vec4i,
  vec2u,
  vec3u,
  vec4u,
  vec2b,
  vec3b,
  vec4b,
];

/**
 * Returns `t` if `cond` is `true`, and `f` otherwise.
 * Component-wise if `cond` is a vector.
 * @example
 * select(1, 2, false) // returns 1
 * select(1, 2, true) // returns 2
 * select(vec2i(1, 2), vec2i(3, 4), true) // returns vec2i(3, 4)
 * select(vec2i(1, 2), vec2i(3, 4), vec2b(false, true)) // returns vec2i(1, 4)
 */
export const select = dualImpl({
  name: 'select',
  signature: (f, t, cond) => {
    const [uf, ut] = unify([f, t], validSelectBranchTypes) ?? ([f, t] as const);
    return { argTypes: [uf, ut, cond], returnType: uf };
  },
  normalImpl: cpuSelect,
  codegenImpl: (ctx, [f, t, cond]) => {
    const result = ctx.gen.emitCall('select', [], [f, t, cond]);
    if (
      !validSelectBranchTypes.includes(f.dataType as AnyWgslData) ||
      !validSelectBranchTypes.includes(t.dataType as AnyWgslData)
    ) {
      throw new Error(
        `'${result}' is invalid, std.select requires both branches to be either scalars or vectors.`,
      );
    }
    if (f.dataType !== t.dataType) {
      const fStr = ctx.resolve(f.dataType);
      const tStr = ctx.resolve(t.dataType);
      throw new Error(
        `'${result}' is invalid, std.select requires both branches to be the same type, got [${fStr.value}, ${tStr.value}].`,
      );
    }
    return result;
  },
  sideEffects: false,
});
