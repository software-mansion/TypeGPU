import { transformMatrix } from '../tgsl/stdLowering.ts';
import { rotationX4, rotationY4, rotationZ4, scaling4, translation4 } from '../data/matrix.ts';
import type { m4x4f, v3f } from '../data/wgslTypes.ts';
import { dualImpl } from '../core/function/dualImpl.ts';
import { mul } from './operators.ts';
import { matOf, vecOf } from '../wgsir/typeNodes.ts';
import { f32 } from '../wgsir/index.ts';

const mat4 = /* @__PURE__ */ matOf(4, 4, f32);
const transformSignature = { argTypes: [mat4, /* @__PURE__ */ vecOf(3, f32)], returnType: mat4 };

/**
 * Translates the given 4-by-4 matrix by the given vector.
 * @param {m4x4f} matrix - The matrix to be modified.
 * @param {v3f} vector - The vector by which to translate the matrix.
 * @returns {m4x4f} The translated matrix.
 */
export const translate4 = /* @__PURE__ */ dualImpl({
  name: 'translate4',
  arity: 2,
  normalImpl: (matrix: m4x4f, vector: v3f) => mul(translation4(vector), matrix),
  signature: transformSignature,
  codegenImpl: transformMatrix(translation4),
  sideEffects: false,
});

/**
 * Scales the given 4-by-4 matrix in each dimension by an amount given by the corresponding entry in the given vector.
 * @param {m4x4f} matrix - The matrix to be modified.
 * @param {v3f} vector - A vector of three entries specifying the factor by which to scale in each dimension.
 * @returns {m4x4f} The scaled matrix.
 */
export const scale4 = /* @__PURE__ */ dualImpl({
  name: 'scale4',
  arity: 2,
  normalImpl: (matrix: m4x4f, vector: v3f) => mul(scaling4(vector), matrix),
  signature: transformSignature,
  codegenImpl: transformMatrix(scaling4),
  sideEffects: false,
});

const rotateSignature = { argTypes: [mat4, f32], returnType: mat4 } as const;

/**
 * Rotates the given 4-by-4 matrix around the x-axis by the given angle.
 * @param {m4x4f} matrix - The matrix to be modified.
 * @param {number} angle - The angle by which to rotate (in radians).
 * @returns {m4x4f} The rotated matrix.
 */
export const rotateX4 = /* @__PURE__ */ dualImpl({
  name: 'rotateX4',
  arity: 2,
  normalImpl: (matrix: m4x4f, angle: number) => mul(rotationX4(angle), matrix),
  signature: rotateSignature,
  codegenImpl: transformMatrix(rotationX4),
  sideEffects: false,
});

/**
 * Rotates the given 4-by-4 matrix around the y-axis by the given angle.
 * @param {m4x4f} matrix - The matrix to be modified.
 * @param {number} angle - The angle by which to rotate (in radians).
 * @returns {m4x4f} The rotated matrix.
 */
export const rotateY4 = /* @__PURE__ */ dualImpl({
  name: 'rotateY4',
  arity: 2,
  normalImpl: (matrix: m4x4f, angle: number) => mul(rotationY4(angle), matrix),
  signature: rotateSignature,
  codegenImpl: transformMatrix(rotationY4),
  sideEffects: false,
});

/**
 * Rotates the given 4-by-4 matrix around the z-axis by the given angle.
 * @param {m4x4f} matrix - The matrix to be modified.
 * @param {number} angle - The angle by which to rotate (in radians).
 * @returns {m4x4f} The rotated matrix.
 */
export const rotateZ4 = /* @__PURE__ */ dualImpl({
  name: 'rotateZ4',
  arity: 2,
  normalImpl: (matrix: m4x4f, angle: number) => mul(rotationZ4(angle), matrix),
  signature: rotateSignature,
  codegenImpl: transformMatrix(rotationZ4),
  sideEffects: false,
});
