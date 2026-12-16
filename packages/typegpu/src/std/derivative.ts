import { dualImpl } from '../core/function/dualImpl.ts';
import { f32 } from '../data/numeric.ts';
import { vec2f, vec3f, vec4f } from '../data/vector.ts';
import type { AnyFloat32VecInstance } from '../data/wgslTypes.ts';
import { unifyRestrictedSignature } from './numeric.ts';

type DerivativeSignature = ((value: number) => number) &
  (<T extends AnyFloat32VecInstance>(value: T) => T);

const derivativeNormalError = 'Derivative builtins are not allowed on the CPU';
// WGSL derivative builtins only accept f32 and vecN<f32>
const derivativeSignature = unifyRestrictedSignature([f32, vec2f, vec3f, vec4f]);

export const dpdx = dualImpl<DerivativeSignature>({
  name: 'dpdx',
  normalImpl: derivativeNormalError,
  signature: derivativeSignature,
  codegenImpl: 'dpdx',
  sideEffects: false,
});

export const dpdxCoarse = dualImpl<DerivativeSignature>({
  name: 'dpdxCoarse',
  normalImpl: derivativeNormalError,
  signature: derivativeSignature,
  codegenImpl: 'dpdxCoarse',
  sideEffects: false,
});

export const dpdxFine = dualImpl<DerivativeSignature>({
  name: 'dpdxFine',
  normalImpl: derivativeNormalError,
  signature: derivativeSignature,
  codegenImpl: 'dpdxFine',
  sideEffects: false,
});

export const dpdy = dualImpl<DerivativeSignature>({
  name: 'dpdy',
  normalImpl: derivativeNormalError,
  signature: derivativeSignature,
  codegenImpl: 'dpdy',
  sideEffects: false,
});

export const dpdyCoarse = dualImpl<DerivativeSignature>({
  name: 'dpdyCoarse',
  normalImpl: derivativeNormalError,
  signature: derivativeSignature,
  codegenImpl: 'dpdyCoarse',
  sideEffects: false,
});

export const dpdyFine = dualImpl<DerivativeSignature>({
  name: 'dpdyFine',
  normalImpl: derivativeNormalError,
  signature: derivativeSignature,
  codegenImpl: 'dpdyFine',
  sideEffects: false,
});

export const fwidth = dualImpl<DerivativeSignature>({
  name: 'fwidth',
  normalImpl: derivativeNormalError,
  signature: derivativeSignature,
  codegenImpl: 'fwidth',
  sideEffects: false,
});

export const fwidthCoarse = dualImpl<DerivativeSignature>({
  name: 'fwidthCoarse',
  normalImpl: derivativeNormalError,
  signature: derivativeSignature,
  codegenImpl: 'fwidthCoarse',
  sideEffects: false,
});

export const fwidthFine = dualImpl<DerivativeSignature>({
  name: 'fwidthFine',
  normalImpl: derivativeNormalError,
  signature: derivativeSignature,
  codegenImpl: 'fwidthFine',
  sideEffects: false,
});
