import { builtin } from '../core/function/dualImpl.ts';
import { f32 } from '../wgsir/index.ts';
import { vecOf } from '../wgsir/typeNodes.ts';
import type { AnyFloat32VecInstance } from '../data/wgslTypes.ts';
import { unifyRestrictedSignature } from './signatures.ts';

type DerivativeSignature = ((value: number) => number) &
  (<T extends AnyFloat32VecInstance>(value: T) => T);

const derivativeNormalError = 'Derivative builtins are not allowed on the CPU';
// WGSL derivative builtins only accept f32 and vecN<f32>
const derivativeTypes = [f32, vecOf(2, f32), vecOf(3, f32), vecOf(4, f32)] as const;
const derivativeSignature = unifyRestrictedSignature(derivativeTypes);

/*#__NO_SIDE_EFFECTS__*/
function derivative(name: string) {
  return builtin<DerivativeSignature>(name, derivativeSignature, derivativeNormalError);
}

export const dpdx = derivative('dpdx');
export const dpdxCoarse = derivative('dpdxCoarse');
export const dpdxFine = derivative('dpdxFine');
export const dpdy = derivative('dpdy');
export const dpdyCoarse = derivative('dpdyCoarse');
export const dpdyFine = derivative('dpdyFine');
export const fwidth = derivative('fwidth');
export const fwidthCoarse = derivative('fwidthCoarse');
export const fwidthFine = derivative('fwidthFine');
