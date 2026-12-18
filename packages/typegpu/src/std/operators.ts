import { DEV } from '../shared/env.ts';
import { bitShift, prefix } from '../tgsl/stdLowering.ts';
import { binaryOperator, dualImpl } from '../core/function/dualImpl.ts';
import { vec2u, vec3u, vec4u } from '../data/vector.ts';
import * as VectorOps from '../data/vectorOps.ts';
import {
  generalizeFn,
  kindOf,
  numericKind,
  numericOrMatrixKind,
  signedKind,
  upCast,
  assertEqualKinds,
  assertKind,
} from '../data/generalizeFn.ts';
import {
  type AnyIntegerVecInstance,
  type AnyMatInstance,
  type AnyNumericVecInstance,
  type AnySignedVecInstance,
  type mBaseForVec,
  type vBaseForMat,
  isFloat32VecInstance,
  isMatInstance,
  isVecInstance,
  type vecIToVecU,
  isInteger32VecInstance,
  isUint32VecInstance,
} from '../data/wgslTypes.ts';
import { WgslTypeError } from '../errors.ts';

type NumVec = AnyNumericVecInstance;
type Mat = AnyMatInstance;

function cpuAdd(lhs: number, rhs: number): number; // default addition
function cpuAdd<T extends NumVec>(lhs: number, rhs: T): T; // mixed addition
function cpuAdd<T extends NumVec>(lhs: T, rhs: number): T; // mixed addition
function cpuAdd<T extends NumVec | Mat>(lhs: T, rhs: T): T; // component-wise addition
function cpuAdd<
  // union overload
  Lhs extends number | NumVec | Mat,
  Rhs extends Lhs extends number
    ? number | NumVec
    : Lhs extends NumVec
      ? number | Lhs
      : Lhs extends Mat
        ? Lhs
        : never,
>(lhs: Lhs, rhs: Rhs): Lhs | Rhs;
function cpuAdd(lhs: number | NumVec | Mat, rhs: number | NumVec | Mat): number | NumVec | Mat {
  assertKind([lhs, rhs], numericOrMatrixKind);
  if (isMatInstance(lhs) !== isMatInstance(rhs)) {
    throw new WgslTypeError('There is no matrix/non-matrix addition or subtraction in WGSL.');
  }
  if ((typeof lhs === 'number') === (typeof rhs === 'number')) {
    // If exactly one is a number, then it's fine, since we already know the other one is not a matrix.
    assertEqualKinds(lhs, rhs);
  }
  return generalizeFn((a, b) => a + b, upCast([lhs, rhs]));
}

export const add = /* @__PURE__ */ binaryOperator('add', '+', 'add', cpuAdd);

function cpuSub(lhs: number, rhs: number): number; // default subtraction
function cpuSub<T extends NumVec>(lhs: number, rhs: T): T; // mixed subtraction
function cpuSub<T extends NumVec>(lhs: T, rhs: number): T; // mixed subtraction
function cpuSub<T extends NumVec | Mat>(lhs: T, rhs: T): T; // component-wise subtraction
function cpuSub<
  // union overload
  Lhs extends number | NumVec | Mat,
  Rhs extends Lhs extends number
    ? number | NumVec
    : Lhs extends NumVec
      ? number | Lhs
      : Lhs extends Mat
        ? Lhs
        : never,
>(lhs: Lhs, rhs: Rhs): Lhs | Rhs;
function cpuSub(lhs: number | NumVec | Mat, rhs: number | NumVec | Mat) {
  // while illegal on the wgsl side, we can do this in js
  return cpuAdd(lhs, cpuMul(-1, rhs));
}

export const sub = /* @__PURE__ */ binaryOperator('sub', '-', 'add', cpuSub);

function cpuMul(lhs: number, rhs: number): number; // default multiplication
function cpuMul<MV extends NumVec | Mat>(lhs: number, rhs: MV): MV; // scale
function cpuMul<MV extends NumVec | Mat>(lhs: MV, rhs: number): MV; // scale
function cpuMul<V extends NumVec>(lhs: V, rhs: V): V; // component-wise multiplication
function cpuMul<M extends Mat, V extends vBaseForMat<M>>(lhs: V, rhs: M): V; // row-vector-matrix
function cpuMul<M extends Mat, V extends vBaseForMat<M>>(lhs: M, rhs: V): V; // matrix-column-vector
function cpuMul<M extends Mat>(lhs: M, rhs: M): M; // matrix multiplication
function cpuMul<
  // union overload
  Lhs extends number | NumVec | Mat,
  Rhs extends Lhs extends number
    ? number | NumVec | Mat
    : Lhs extends NumVec
      ? number | Lhs | mBaseForVec<Lhs>
      : Lhs extends Mat
        ? number | vBaseForMat<Lhs> | Lhs
        : never,
>(lhs: Lhs, rhs: Rhs): Lhs | Rhs;
function cpuMul(lhs: number | NumVec | Mat, rhs: number | NumVec | Mat) {
  assertKind([lhs, rhs], numericOrMatrixKind);

  if (typeof lhs === 'number' && typeof rhs === 'number') {
    return lhs * rhs; // default multiplication
  }
  if (typeof lhs === 'number' && (isVecInstance(rhs) || isMatInstance(rhs))) {
    return generalizeFn((e) => lhs * e, [rhs]); // scale
  }
  if ((isVecInstance(lhs) || isMatInstance(lhs)) && typeof rhs === 'number') {
    return generalizeFn((e) => e * rhs, [lhs]); // scale
  }
  if (isVecInstance(lhs) && isVecInstance(rhs)) {
    assertEqualKinds(lhs, rhs);
    return generalizeFn((a, b) => a * b, [lhs, rhs]); // component-wise
  }
  if (isFloat32VecInstance(lhs) && isMatInstance(rhs)) {
    if (lhs.length !== rhs.columns.length) {
      throw new WgslTypeError(
        `Unsupported signature. Kind '${kindOf(lhs)}' cannot be multiplied by '${kindOf(rhs)}'.`,
      );
    }
    return VectorOps.mulVxM(lhs, rhs); // row-vector-matrix
  }
  if (isMatInstance(lhs) && isFloat32VecInstance(rhs)) {
    if (lhs.columns.length !== rhs.length) {
      throw new WgslTypeError(
        `Unsupported signature. Kind '${kindOf(lhs)}' cannot be multiplied by '${kindOf(rhs)}'.`,
      );
    }
    return VectorOps.mulMxV(lhs, rhs); // matrix-column-vector
  }
  if (isMatInstance(lhs) && isMatInstance(rhs)) {
    assertEqualKinds(lhs, rhs);
    return VectorOps.mulMxM(lhs, rhs); // matrix multiplication
  }

  throw new WgslTypeError(
    `Unsupported signature. Kind '${kindOf(lhs)}' cannot be multiplied by '${kindOf(rhs)}'.`,
  );
}

export const mul = /* @__PURE__ */ binaryOperator('mul', '*', 'mul', cpuMul);

type DivisionOverload = {
  (a: number, b: number): number;
  <T extends NumVec>(a: T, b: T): T;
  <T extends NumVec>(a: number, b: T): T;
  <T extends NumVec>(a: T, b: number): T;
};

function division(name: 'div' | 'mod', op: '/' | '%', scalar: (a: number, b: number) => number) {
  function cpu(lhs: NumVec | number, rhs: NumVec | number) {
    assertKind([lhs, rhs], numericKind);
    const cast = upCast([lhs, rhs]);
    assertEqualKinds(...cast);
    return generalizeFn(scalar, cast);
  }
  return binaryOperator(name, op, 'div', cpu as DivisionOverload, name === 'div');
}

export const div = /* @__PURE__ */ division('div', '/', (a, b) => a / b);

/** Both JS and WGSL use truncated division for the remainder. */
export const mod = /* @__PURE__ */ division('mod', '%', (a, b) => a % b);

function cpuNeg(value: number): number;
function cpuNeg<T extends AnySignedVecInstance>(value: T): T;
function cpuNeg(value: NumVec | number): NumVec | number {
  assertKind(value, signedKind);
  return generalizeFn((value) => -value, [value]);
}

export const neg = /* @__PURE__ */ dualImpl({
  name: 'neg',
  arity: 1,
  signature: 'neg',
  normalImpl: cpuNeg,
  codegenImpl: prefix('-'),
  sideEffects: false,
});

const intVecToUnsignedVec = {
  vec2i: vec2u,
  vec2u: vec2u,
  vec3i: vec3u,
  vec3u: vec3u,
  vec4i: vec4u,
  vec4u: vec4u,
} as const;

function shift(name: string, op: '<<' | '>>', operations: typeof VectorOps.bitShiftLeft) {
  return dualImpl({
    name,
    arity: 2,
    signature: 'shift',
    normalImpl<T extends AnyIntegerVecInstance>(lhs: T, rhs: number | vecIToVecU<T>): T {
      if (isInteger32VecInstance(lhs)) {
        if (typeof rhs === 'number')
          return operations[lhs.kind](lhs, intVecToUnsignedVec[lhs.kind](rhs));
        if (isUint32VecInstance(rhs) && lhs.length === rhs.length)
          return operations[lhs.kind](lhs, rhs);
      }
      throw new Error(
        `'${name}' called with invalid arguments${DEV ? ', expected: left-hand side to be an integer vector, right-hand side to be a number or unsigned integer vector of the same arity as the left-hand side.' : '.'}`,
      );
    },
    codegenImpl: bitShift(op),
    sideEffects: false,
  });
}

export const bitShiftLeft = /* @__PURE__ */ shift('bitShiftLeft', '<<', VectorOps.bitShiftLeft);
export const bitShiftRight = /* @__PURE__ */ shift('bitShiftRight', '>>', VectorOps.bitShiftRight);
