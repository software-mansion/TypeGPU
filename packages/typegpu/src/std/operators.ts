import * as typing from '../wgsir/typing.ts';
import { u32, type TypeNode } from '../wgsir/index.ts';
import { bitShift, infix, prefix } from '../tgsl/stdLowering.ts';
import { dualImpl } from '../core/function/dualImpl.ts';
import { vec2u, vec3u, vec4u } from '../data/vector.ts';
import { VectorOps } from '../data/vectorOps.ts';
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
import { typeName } from '../tgsl/gen/typeName.ts';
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

export const add = /* @__PURE__ */ dualImpl({
  name: 'add',
  arity: 2,
  signature: typing.addSignature,
  normalImpl: cpuAdd,
  codegenImpl: /* @__PURE__ */ infix('+'),
  sideEffects: false,
});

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

export const sub = /* @__PURE__ */ dualImpl({
  name: 'sub',
  arity: 2,
  signature: typing.addSignature,
  normalImpl: cpuSub,
  codegenImpl: /* @__PURE__ */ infix('-'),
  sideEffects: false,
});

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
    return VectorOps.mulVxM[rhs.kind](lhs, rhs); // row-vector-matrix
  }
  if (isMatInstance(lhs) && isFloat32VecInstance(rhs)) {
    if (lhs.columns.length !== rhs.length) {
      throw new WgslTypeError(
        `Unsupported signature. Kind '${kindOf(lhs)}' cannot be multiplied by '${kindOf(rhs)}'.`,
      );
    }
    return VectorOps.mulMxV[lhs.kind](lhs, rhs); // matrix-column-vector
  }
  if (isMatInstance(lhs) && isMatInstance(rhs)) {
    assertEqualKinds(lhs, rhs);
    return VectorOps.mulMxM[lhs.kind](lhs, rhs); // matrix multiplication
  }

  throw new WgslTypeError(
    `Unsupported signature. Kind '${kindOf(lhs)}' cannot be multiplied by '${kindOf(rhs)}'.`,
  );
}

export const mul = /* @__PURE__ */ dualImpl({
  name: 'mul',
  arity: 2,
  signature: typing.mulSignature,
  normalImpl: cpuMul,
  codegenImpl: /* @__PURE__ */ infix('*'),
  sideEffects: false,
});

function cpuDiv(lhs: number, rhs: number): number; // default js division
function cpuDiv<T extends NumVec>(lhs: T, rhs: T): T; // component-wise division
function cpuDiv<T extends NumVec>(lhs: number, rhs: T): T; // mixed division
function cpuDiv<T extends NumVec>(lhs: T, rhs: number): T; // mixed division
function cpuDiv(lhs: NumVec | number, rhs: NumVec | number): NumVec | number {
  assertKind([lhs, rhs], numericKind);
  const cast = upCast([lhs, rhs]);
  assertEqualKinds(...cast);
  return generalizeFn((a, b) => a / b, cast);
}

export const div = /* @__PURE__ */ dualImpl({
  name: 'div',
  arity: 2,
  signature: typing.divSignature,
  normalImpl: cpuDiv,
  codegenImpl: /* @__PURE__ */ infix('/'),
  ignoreImplicitCastWarning: true,
  sideEffects: false,
});

type ModOverload = {
  (a: number, b: number): number;
  <T extends NumVec>(a: T, b: T): T;
  <T extends NumVec>(a: number, b: T): T;
  <T extends NumVec>(a: T, b: number): T;
};

/**
 * @privateRemarks
 * Both JS and WGSL implementations use truncated definition of modulo
 */
export const mod = /* @__PURE__ */ dualImpl({
  name: 'mod',
  arity: 2,
  signature: typing.divSignature,
  normalImpl: (<T extends NumVec | number>(a: T, b: T): T => {
    assertKind([a, b], numericKind);
    const cast = upCast([a, b]);
    assertEqualKinds(...cast);
    return generalizeFn((a, b) => a % b, cast);
  }) as ModOverload,
  codegenImpl: /* @__PURE__ */ infix('%'),
  sideEffects: false,
});

function cpuNeg(value: number): number;
function cpuNeg<T extends AnySignedVecInstance>(value: T): T;
function cpuNeg(value: NumVec | number): NumVec | number {
  assertKind(value, signedKind);
  return generalizeFn((value) => -value, [value]);
}

export const neg = /* @__PURE__ */ dualImpl({
  name: 'neg',
  arity: 1,
  signature: (arg) => {
    try {
      return typing.unarySignature('-', arg);
    } catch (error) {
      if (!(error instanceof typing.SignatureError)) throw error;
      throw new WgslTypeError(
        `Unsupported signature. Unary operator - cannot be applied to argument of kind '${typeName(arg)}'.`,
      );
    }
  },
  normalImpl: cpuNeg,
  codegenImpl: prefix('-'),
  sideEffects: false,
});

// The lowering splats a scalar count after it is converted to u32.
function shiftSignature(lhs: TypeNode, rhs: TypeNode): typing.Signature {
  const match = typing.bitShiftSignature(lhs, rhs);
  return typing.isVector(rhs)
    ? match
    : { argTypes: [match.returnType, u32], returnType: match.returnType };
}

const intVecToUnsignedVec = {
  vec2i: vec2u,
  vec2u: vec2u,
  vec3i: vec3u,
  vec3u: vec3u,
  vec4i: vec4u,
  vec4u: vec4u,
} as const;

function cpuBitShiftLeft<T extends AnyIntegerVecInstance>(lhs: T, rhs: number | vecIToVecU<T>): T {
  if (isInteger32VecInstance(lhs) && isUint32VecInstance(rhs) && lhs.length == rhs.length) {
    return VectorOps.bitShiftLeft[lhs.kind](lhs, rhs);
  }

  if (isInteger32VecInstance(lhs) && typeof rhs === 'number') {
    const rhsVec = intVecToUnsignedVec[lhs.kind](rhs);
    return VectorOps.bitShiftLeft[lhs.kind](lhs, rhsVec);
  }

  throw new Error(
    "'bitShiftLeft' called with invalid arguments, expected: left-hand side to be an integer vector, right-hand side to be a number or unsigned integer vector of the same arity as the left-hand side.",
  );
}

export const bitShiftLeft = /* @__PURE__ */ dualImpl({
  name: 'bitShiftLeft',
  arity: 2,
  signature: shiftSignature,
  normalImpl: cpuBitShiftLeft,
  codegenImpl: bitShift('<<'),
  sideEffects: false,
});

function cpuBitShiftRight<T extends AnyIntegerVecInstance>(lhs: T, rhs: number | vecIToVecU<T>): T {
  if (isInteger32VecInstance(lhs) && isUint32VecInstance(rhs) && lhs.length == rhs.length) {
    return VectorOps.bitShiftRight[lhs.kind](lhs, rhs);
  }

  if (isInteger32VecInstance(lhs) && typeof rhs === 'number') {
    const rhsVec = intVecToUnsignedVec[lhs.kind](rhs);
    return VectorOps.bitShiftRight[lhs.kind](lhs, rhsVec);
  }

  throw new Error(
    "'bitShiftRight' called with invalid arguments, expected: left-hand side to be an integer vector, right-hand side to be a number or unsigned integer vector of the same arity as the left-hand side.",
  );
}

export const bitShiftRight = /* @__PURE__ */ dualImpl({
  name: 'bitShiftRight',
  arity: 2,
  signature: shiftSignature,
  normalImpl: cpuBitShiftRight,
  codegenImpl: bitShift('>>'),
  sideEffects: false,
});
