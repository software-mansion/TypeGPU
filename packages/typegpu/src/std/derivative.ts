import { builtin } from '../core/function/dualImpl.ts';
import { typeName } from '../tgsl/gen/typeName.ts';
import { SignatureError } from '../wgsir/typing.ts';
import { f32, type TypeNode } from '../wgsir/index.ts';
import { vecOf } from '../wgsir/typeNodes.ts';
import type { AnyFloat32VecInstance } from '../data/wgslTypes.ts';
import { unifyRestrictedSignature } from './signatures.ts';

type DerivativeSignature = ((value: number) => number) &
  (<T extends AnyFloat32VecInstance>(value: T) => T);

const derivativeNormalError = 'Derivative builtins are not allowed on the CPU';
// WGSL derivative builtins only accept f32 and vecN<f32>
const derivativeTypes = [f32, vecOf(2, f32), vecOf(3, f32), vecOf(4, f32)] as const;
const matchDerivative = unifyRestrictedSignature(derivativeTypes);

function derivativeSignature(value: TypeNode) {
  try {
    return matchDerivative(value);
  } catch (error) {
    if (!(error instanceof SignatureError)) throw error;
    throw new SignatureError(
      `Unsupported data types: ${typeName(value)}. Supported types are: ${derivativeTypes.map(typeName).join(', ')}.`,
    );
  }
}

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
