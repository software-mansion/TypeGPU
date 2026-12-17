import type { BaseData } from '../data/wgslTypes.ts';
import { SignatureNotSupportedError } from '../errors.ts';
import * as ir from '../wgsir/index.ts';
import type { Signature } from '../wgsir/typing.ts';
import { unifyRestrictedSignature as unifyRestricted } from '../wgsir/typing.ts';

export function unaryIdentitySignature(arg: ir.TypeNode): Signature {
  return { argTypes: [arg], returnType: arg };
}

/*#__NO_SIDE_EFFECTS__*/
export function returns(returnType: BaseData) {
  return (...argTypes: ir.TypeNode[]): Signature => ({
    argTypes,
    returnType: ir.nodeOf(returnType) as ir.TypeNode,
  });
}

/*#__NO_SIDE_EFFECTS__*/
export function unifyRestrictedSignature(restrict: readonly BaseData[]) {
  let nodes: ir.TypeNode[] | undefined;
  return (...args: ir.TypeNode[]): Signature => {
    nodes ??= restrict.map((schema) => ir.nodeOf(schema) as ir.TypeNode);
    try {
      return unifyRestricted(args, nodes);
    } catch {
      throw new SignatureNotSupportedError(args as never, restrict as never);
    }
  };
}
