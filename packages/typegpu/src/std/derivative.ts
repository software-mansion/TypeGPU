import { builtin } from '../core/function/dualImpl.ts';
import { f32 } from '../wgsir/index.ts';
import { vecOf } from '../wgsir/typeNodes.ts';
import type { AnyFloat32VecInstance } from '../data/wgslTypes.ts';
import { unifyRestrictedSignature } from './signatures.ts';

type DerivativeSignature = ((value: number) => number) &
  (<T extends AnyFloat32VecInstance>(value: T) => T);

const derivativeNormalError = 'Derivative builtins are not allowed on the CPU';
// WGSL derivative builtins only accept f32 and vecN<f32>
const derivativeTypes = [
  f32,
  /* @__PURE__ */ vecOf(2, f32),
  /* @__PURE__ */ vecOf(3, f32),
  /* @__PURE__ */ vecOf(4, f32),
] as const;
const derivativeSignature = /* @__PURE__ */ unifyRestrictedSignature(derivativeTypes);

/*#__NO_SIDE_EFFECTS__*/
function derivative(name: string) {
  return builtin<DerivativeSignature>(name, derivativeSignature, derivativeNormalError);
}

export const dpdx = /* @__PURE__ */ derivative('dpdx');
export const dpdxCoarse = /* @__PURE__ */ derivative('dpdxCoarse');
export const dpdxFine = /* @__PURE__ */ derivative('dpdxFine');
export const dpdy = /* @__PURE__ */ derivative('dpdy');
export const dpdyCoarse = /* @__PURE__ */ derivative('dpdyCoarse');
export const dpdyFine = /* @__PURE__ */ derivative('dpdyFine');
export const fwidth = /* @__PURE__ */ derivative('fwidth');
export const fwidthCoarse = /* @__PURE__ */ derivative('fwidthCoarse');
export const fwidthFine = /* @__PURE__ */ derivative('fwidthFine');
