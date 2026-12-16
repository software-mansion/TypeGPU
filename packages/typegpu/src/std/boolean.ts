import { dualImpl } from '../core/function/dualImpl.ts';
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
  isVecBool,
  isVec,
  isVecInstance,
  type v2b,
  type v3b,
  type v4b,
} from '../data/wgslTypes.ts';
import { SignatureNotSupportedError, WgslTypeError } from '../errors.ts';
import { unify } from '../tgsl/conversion.ts';
import { cpuCopy } from './copy.ts';
import { binaryOp, builtinCall, construct, exprOf, unaryOp } from '../tgsl/irBuilders.ts';
import { stringifySnippet } from '../tgsl/stringifySnippet.ts';
import { typeNodeOf } from '../data/wgsirNode.ts';
import * as wgsir from '../wgsir/index.ts';
import { stringifyType } from '../wgsir/flattenWgsl.ts';
import { infix } from './codegen.ts';

function correspondingBooleanVectorSchema(dataType: BaseData) {
  if (dataType.type.includes('2')) {
    return vec2b;
  }
  if (dataType.type.includes('3')) {
    return vec3b;
  }
  return vec4b;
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
  signature: (...argTypes) => ({ argTypes, returnType: bool }),
  normalImpl: <T extends AnyVecInstance>(lhs: T, rhs: T) => cpuAll(cpuEq(lhs, rhs)),
  codegenImpl: (ctx, [lhs, rhs]) => [
    wgsir.builtinCallKind,
    wgsir.bool,
    'all',
    [
      binaryOp(
        ctx,
        lhs,
        '==',
        rhs,
        isVec(lhs.dataType) ? correspondingBooleanVectorSchema(lhs.dataType) : bool,
      ),
    ],
  ],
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
export const eq = dualImpl({
  name: 'eq',
  signature: (...argTypes) => ({
    argTypes,
    returnType: correspondingBooleanVectorSchema(argTypes[0]),
  }),
  normalImpl: cpuEq,
  codegenImpl: infix('=='),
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
export const ne = dualImpl({
  name: 'ne',
  signature: (...argTypes) => ({
    argTypes,
    returnType: correspondingBooleanVectorSchema(argTypes[0]),
  }),
  normalImpl: <T extends AnyVecInstance>(lhs: T, rhs: T) => cpuNot(cpuEq(lhs, rhs)),
  codegenImpl: infix('!='),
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
export const lt = dualImpl({
  name: 'lt',
  signature: (...argTypes) => ({
    argTypes,
    returnType: correspondingBooleanVectorSchema(argTypes[0]),
  }),
  normalImpl: cpuLt,
  codegenImpl: infix('<'),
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
export const le = dualImpl({
  name: 'le',
  signature: (...argTypes) => ({
    argTypes,
    returnType: correspondingBooleanVectorSchema(argTypes[0]),
  }),
  normalImpl: <T extends AnyNumericVecInstance>(lhs: T, rhs: T) =>
    cpuOr(cpuLt(lhs, rhs), cpuEq(lhs, rhs)),
  codegenImpl: infix('<='),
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
export const gt = dualImpl({
  name: 'gt',
  signature: (...argTypes) => ({
    argTypes,
    returnType: correspondingBooleanVectorSchema(argTypes[0]),
  }),
  normalImpl: <T extends AnyNumericVecInstance>(lhs: T, rhs: T) =>
    cpuAnd(cpuNot(cpuLt(lhs, rhs)), cpuNot(cpuEq(lhs, rhs))),
  codegenImpl: infix('>'),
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
export const ge = dualImpl({
  name: 'ge',
  signature: (...argTypes) => ({
    argTypes: argTypes,
    returnType: correspondingBooleanVectorSchema(argTypes[0]),
  }),
  normalImpl: <T extends AnyNumericVecInstance>(lhs: T, rhs: T) => cpuNot(cpuLt(lhs, rhs)),
  codegenImpl: infix('>='),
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
  codegenImpl: (ctx, [arg], returnType) => unaryOp(ctx, '!', arg, returnType),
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
  codegenImpl: infix('|'),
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
  codegenImpl: infix('&'),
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
  codegenImpl: 'all',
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
  codegenImpl: 'any',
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
  codegenImpl: (ctx, [lhs, rhs, precision = snip(0.01, f32, /* origin */ 'constant', false)]) => {
    const lhsNumeric = isSnippetNumeric(lhs);
    if (lhsNumeric !== isSnippetNumeric(rhs)) {
      return [wgsir.literalKind, wgsir.bool, false];
    }
    // The binary nodes ending in `true` are printed without parentheses, which is how this
    // function was always spelled
    if (lhsNumeric) {
      // (abs(f32(lhs) - f32(rhs)) <= precision)
      const diff: wgsir.BinaryNode = [
        wgsir.binaryKind,
        wgsir.f32,
        '-',
        construct(ctx, f32, [lhs]),
        construct(ctx, f32, [rhs]),
        true,
      ];
      return [
        wgsir.binaryKind,
        wgsir.bool,
        '<=',
        [wgsir.builtinCallKind, wgsir.f32, 'abs', [diff]],
        exprOf(ctx, precision),
      ];
    }
    // all(abs(lhs - rhs) <= vecNf(precision))
    const type = lhs.dataType as BaseData;
    const typeNode = typeNodeOf(type);
    const diff: wgsir.BinaryNode = [
      wgsir.binaryKind,
      typeNode,
      '-',
      exprOf(ctx, lhs),
      exprOf(ctx, rhs),
      true,
    ];
    const cmp: wgsir.BinaryNode = [
      wgsir.binaryKind,
      typeNodeOf(correspondingBooleanVectorSchema(type)),
      '<=',
      [wgsir.builtinCallKind, typeNode, 'abs', [diff]],
      construct(ctx, type, [precision]),
      true,
    ];
    return [wgsir.builtinCallKind, wgsir.bool, 'all', [cmp]];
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
  codegenImpl: (ctx, [f, t, cond], returnType) => {
    const result = `select(${stringifySnippet(f)}, ${stringifySnippet(t)}, ${stringifySnippet(cond)})`;
    if (
      !validSelectBranchTypes.includes(f.dataType as AnyWgslData) ||
      !validSelectBranchTypes.includes(t.dataType as AnyWgslData)
    ) {
      throw new Error(
        `'${result}' is invalid, std.select requires both branches to be either scalars or vectors.`,
      );
    }
    if (f.dataType !== t.dataType) {
      const fStr = stringifyType(typeNodeOf(f.dataType));
      const tStr = stringifyType(typeNodeOf(t.dataType));
      throw new Error(
        `'${result}' is invalid, std.select requires both branches to be the same type, got [${fStr}, ${tStr}].`,
      );
    }
    return builtinCall(ctx, 'select', [f, t, cond], returnType);
  },
  sideEffects: false,
});
