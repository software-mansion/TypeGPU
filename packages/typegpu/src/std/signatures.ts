import type { BaseData } from '../data/wgslTypes.ts';
import { SignatureNotSupportedError } from '../errors.ts';
import { unify } from '../tgsl/conversion.ts';

export function unaryIdentitySignature(arg: BaseData) {
  return { argTypes: [arg], returnType: arg };
}

/*#__NO_SIDE_EFFECTS__*/
export function returns(returnType: BaseData) {
  return (...argTypes: (BaseData | undefined)[]) => ({
    argTypes: argTypes as BaseData[],
    returnType,
  });
}

/*#__NO_SIDE_EFFECTS__*/
export function unifyRestrictedSignature(restrict: BaseData[]) {
  return (...args: BaseData[]) => {
    const argTypes = unify(args, restrict);
    if (!argTypes) {
      throw new SignatureNotSupportedError(args, restrict);
    }
    return { argTypes, returnType: argTypes[0] as BaseData };
  };
}
