import type { TypeNode } from '../wgsir/index.ts';
import { type Signature, unifyRestrictedSignature as restricted } from '../wgsir/typing.ts';

export function unaryIdentitySignature(arg: TypeNode): Signature {
  return { argTypes: [arg], returnType: arg };
}

/*#__NO_SIDE_EFFECTS__*/
export function returns(returnType: TypeNode) {
  return (...argTypes: TypeNode[]): Signature => ({ argTypes, returnType });
}

/*#__NO_SIDE_EFFECTS__*/
export function unifyRestrictedSignature(restrict: readonly TypeNode[]) {
  return (...args: TypeNode[]): Signature => restricted(args, restrict);
}
