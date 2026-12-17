import * as ir from '../wgsir/index.ts';
import {
  binarySignature,
  unarySignature,
  isVector,
  componentCount,
  unify,
  SignatureError,
} from '../wgsir/typing.ts';
import { vecOf } from '../wgsir/typeNodes.ts';
import { infix, lowerAllEq, lowerIsCloseTo, prefix } from '../tgsl/stdLowering.ts';
import { operatorSignature, returns } from './signatures.ts';
import { builtin, dualImpl } from '../core/function/dualImpl.ts';
import * as VectorOps from '../data/vectorOps.ts';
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
} from '../data/generalizeFn.ts';
import {
  type AnyBooleanVecInstance,
  type AnyFloatVecInstance,
  type AnyNumericVecInstance,
  type AnyVec2Instance,
  type AnyVec3Instance,
  type AnyVecInstance,
  isVecInstance,
  type v2b,
  type v3b,
  type v4b,
} from '../data/wgslTypes.ts';
import { WgslTypeError } from '../errors.ts';
import { cpuCopy } from './copy.ts';

function comparisonSignature(lhs: ir.TypeNode, rhs: ir.TypeNode) {
  return operatorSignature('<', lhs, rhs);
}

function equalitySignature(lhs: ir.TypeNode, rhs: ir.TypeNode) {
  return operatorSignature('==', lhs, rhs);
}

const booleanReduction = /* @__PURE__ */ returns(ir.bool);

// comparison

/**
 * Checks whether `lhs == rhs` on all components.
 * Equivalent to `all(eq(lhs, rhs))`.
 * @example
 * allEq(vec2f(0.0, 1.0), vec2f(0.0, 2.0)) // returns false
 * allEq(vec3u(0, 1, 2), vec3u(0, 1, 2)) // returns true
 */
export const allEq = /* @__PURE__ */ dualImpl({
  name: 'allEq',
  arity: 2,
  signature: booleanReduction,
  normalImpl: <T extends AnyVecInstance>(lhs: T, rhs: T) => cpuAll(cpuEq(lhs, rhs)),
  codegenImpl: lowerAllEq,
  sideEffects: false,
});

const cpuEq = <T extends AnyVecInstance>(lhs: T, rhs: T) => {
  assertKind([lhs, rhs], numericOrBooleanKind);
  assertEqualKinds(lhs, rhs);
  return generalizeBoolFn((a, b) => a === b, [lhs, rhs]);
};

/**
 * Checks **component-wise** whether `lhs == rhs`.
 * This function does **not** return `bool`, for that use-case, wrap the result in `all`, or use `allEq`.
 * @example
 * eq(vec2f(0.0, 1.0), vec2f(0.0, 2.0)) // returns vec2b(true, false)
 * eq(vec3u(0, 1, 2), vec3u(2, 1, 0)) // returns vec3b(false, true, false)
 * all(eq(vec4i(4, 3, 2, 1), vec4i(4, 3, 2, 1))) // returns true
 * allEq(vec4i(4, 3, 2, 1), vec4i(4, 3, 2, 1)) // returns true
 */
export const eq = /* @__PURE__ */ dualImpl({
  name: 'eq',
  arity: 2,
  signature: equalitySignature,
  normalImpl: cpuEq,
  codegenImpl: /* @__PURE__ */ infix('=='),
  sideEffects: false,
});

/**
 * Checks **component-wise** whether `lhs != rhs`.
 * This function does **not** return `bool`, for that use-case, wrap the result in `any`.
 * @example
 * ne(vec2f(0.0, 1.0), vec2f(0.0, 2.0)) // returns vec2b(false, true)
 * ne(vec3u(0, 1, 2), vec3u(2, 1, 0)) // returns vec3b(true, false, true)
 * any(ne(vec4i(4, 3, 2, 1), vec4i(4, 2, 2, 1))) // returns true
 */
export const ne = /* @__PURE__ */ dualImpl({
  name: 'ne',
  arity: 2,
  signature: equalitySignature,
  normalImpl: <T extends AnyVecInstance>(lhs: T, rhs: T) => cpuNot(cpuEq(lhs, rhs)),
  codegenImpl: /* @__PURE__ */ infix('!='),
  sideEffects: false,
});

const cpuLt = <T extends AnyNumericVecInstance>(lhs: T, rhs: T) => {
  assertKind([lhs, rhs], numericKind);
  assertEqualKinds(lhs, rhs);
  return generalizeBoolFn((a, b) => a < b, [lhs, rhs]);
};

/**
 * Checks **component-wise** whether `lhs < rhs`.
 * This function does **not** return `bool`, for that use-case, wrap the result in `all`.
 * @example
 * lt(vec2f(0.0, 0.0), vec2f(0.0, 1.0)) // returns vec2b(false, true)
 * lt(vec3u(0, 1, 2), vec3u(2, 1, 0)) // returns vec3b(true, false, false)
 * all(lt(vec4i(1, 2, 3, 4), vec4i(2, 3, 4, 5))) // returns true
 */
export const lt = /* @__PURE__ */ dualImpl({
  name: 'lt',
  arity: 2,
  signature: comparisonSignature,
  normalImpl: cpuLt,
  codegenImpl: /* @__PURE__ */ infix('<'),
  sideEffects: false,
});

/**
 * Checks **component-wise** whether `lhs <= rhs`.
 * This function does **not** return `bool`, for that use-case, wrap the result in `all`.
 * @example
 * le(vec2f(0.0, 0.0), vec2f(0.0, 1.0)) // returns vec2b(true, true)
 * le(vec3u(0, 1, 2), vec3u(2, 1, 0)) // returns vec3b(true, true, false)
 * all(le(vec4i(1, 2, 3, 4), vec4i(2, 3, 3, 5))) // returns true
 */
export const le = /* @__PURE__ */ dualImpl({
  name: 'le',
  arity: 2,
  signature: comparisonSignature,
  normalImpl: <T extends AnyNumericVecInstance>(lhs: T, rhs: T) =>
    cpuOr(cpuLt(lhs, rhs), cpuEq(lhs, rhs)),
  codegenImpl: /* @__PURE__ */ infix('<='),
  sideEffects: false,
});

/**
 * Checks **component-wise** whether `lhs > rhs`.
 * This function does **not** return `bool`, for that use-case, wrap the result in `all`.
 * @example
 * gt(vec2f(0.0, 0.0), vec2f(0.0, 1.0)) // returns vec2b(false, false)
 * gt(vec3u(0, 1, 2), vec3u(2, 1, 0)) // returns vec3b(false, false, true)
 * all(gt(vec4i(2, 3, 4, 5), vec4i(1, 2, 3, 4))) // returns true
 */
export const gt = /* @__PURE__ */ dualImpl({
  name: 'gt',
  arity: 2,
  signature: comparisonSignature,
  normalImpl: <T extends AnyNumericVecInstance>(lhs: T, rhs: T) =>
    cpuAnd(cpuNot(cpuLt(lhs, rhs)), cpuNot(cpuEq(lhs, rhs))),
  codegenImpl: /* @__PURE__ */ infix('>'),
  sideEffects: false,
});

/**
 * Checks **component-wise** whether `lhs >= rhs`.
 * This function does **not** return `bool`, for that use-case, wrap the result in `all`.
 * @example
 * ge(vec2f(0.0, 0.0), vec2f(0.0, 1.0)) // returns vec2b(true, false)
 * ge(vec3u(0, 1, 2), vec3u(2, 1, 0)) // returns vec3b(false, true, true)
 * all(ge(vec4i(2, 2, 4, 5), vec4i(1, 2, 3, 4))) // returns true
 */
export const ge = /* @__PURE__ */ dualImpl({
  name: 'ge',
  arity: 2,
  signature: comparisonSignature,
  normalImpl: <T extends AnyNumericVecInstance>(lhs: T, rhs: T) => cpuNot(cpuLt(lhs, rhs)),
  codegenImpl: /* @__PURE__ */ infix('>='),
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
export const not = /* @__PURE__ */ dualImpl({
  name: 'not',
  arity: 1,
  signature: (arg) => unarySignature('!', arg),
  normalImpl: cpuNot,
  codegenImpl: prefix('!'),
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
export const or = /* @__PURE__ */ dualImpl({
  name: 'or',
  arity: 2,
  signature: (lhs, rhs) => binarySignature('|', lhs, rhs),
  normalImpl: cpuOr,
  codegenImpl: /* @__PURE__ */ infix('|'),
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
export const and = /* @__PURE__ */ dualImpl({
  name: 'and',
  arity: 2,
  signature: (lhs, rhs) => binarySignature('&', lhs, rhs),
  normalImpl: cpuAnd,
  codegenImpl: /* @__PURE__ */ infix('&'),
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
export const all = /* @__PURE__ */ builtin('all', booleanReduction, cpuAll);

/**
 * Returns `true` if any component of `value` is true.
 * @example
 * any(vec2b(false, true)) // returns true
 * any(vec3b(false, false, false)) // returns false
 */
export const any = /* @__PURE__ */ builtin(
  'any',
  booleanReduction,
  (value: AnyBooleanVecInstance) => !cpuAll(cpuNot(value)),
);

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
export const isCloseTo = /* @__PURE__ */ dualImpl({
  name: 'isCloseTo',
  arity: [2, 3],
  signature: booleanReduction,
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
  codegenImpl: lowerIsCloseTo,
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

const selectScalars = [ir.f32, ir.f16, ir.i32, ir.u32, ir.bool] as const;
const selectTypes = [
  ...selectScalars,
  ...selectScalars.flatMap((c) => [vecOf(2, c), vecOf(3, c), vecOf(4, c)]),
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
export const select = /* @__PURE__ */ dualImpl({
  name: 'select',
  arity: 3,
  signature: (f, t, cond) => {
    const type = unify([f, t], selectTypes)?.[0];
    if (type === undefined) {
      throw new SignatureError(
        'std.select requires both branches to be scalars or vectors of the same type.',
      );
    }
    if (
      cond !== ir.bool &&
      !(
        isVector(cond) &&
        cond[1] === ir.bool &&
        isVector(type) &&
        componentCount(cond) === componentCount(type)
      )
    ) {
      throw new SignatureError(
        'std.select requires a boolean condition or a matching boolean vector.',
      );
    }
    return { argTypes: [type, type, cond], returnType: type };
  },
  normalImpl: cpuSelect,
  codegenImpl: 'select',
  sideEffects: false,
});
