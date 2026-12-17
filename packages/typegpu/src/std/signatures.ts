import { typeName } from '../tgsl/gen/typeName.ts';
import { type TypeNode, u32 } from '../wgsir/index.ts';
import {
  type BinaryOperator,
  binarySignature,
  isNumericScalar,
  unify,
  SignatureError,
  type Signature,
  unifyRestrictedSignature as restricted,
} from '../wgsir/typing.ts';

export function unaryIdentitySignature(arg: TypeNode): Signature {
  return { argTypes: [arg], returnType: arg };
}

/*#__NO_SIDE_EFFECTS__*/
export function returns(returnType: TypeNode) {
  return (...argTypes: TypeNode[]): Signature => ({ argTypes, returnType });
}

/*#__NO_SIDE_EFFECTS__*/
export function unifyRestrictedSignature(restrict: readonly TypeNode[]) {
  return (...args: TypeNode[]): Signature => {
    try {
      return restricted(args, restrict);
    } catch (error) {
      if (!(error instanceof SignatureError)) throw error;
      throw unsupportedTypes(args, restrict);
    }
  };
}

export function unsupportedTypes(args: readonly TypeNode[], allowed: readonly TypeNode[]) {
  return new SignatureError(
    `Unsupported data types: ${args.map(typeName).join(', ')}. Supported types are: ${allowed.map(typeName).join(', ')}.`,
  );
}

/** TypeGPU can cast numeric scalars before matching WGSL operators. */
export function operatorSignature(op: BinaryOperator, lhs: TypeNode, rhs: TypeNode): Signature {
  if (isNumericScalar(lhs) && isNumericScalar(rhs)) {
    if (op === '<<' || op === '>>') return binarySignature(op, lhs, u32);
    if (lhs !== rhs) {
      const common = unify([lhs, rhs])?.[0];
      if (common !== undefined) return binarySignature(op, common, common);
    }
  }
  return binarySignature(op, lhs, rhs);
}
