import { DEV } from '../shared/env.ts';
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
export function unifyRestrictedSignature(
  restrict: readonly TypeNode[],
  /** The types the error message lists, when they differ from `restrict`. */
  listed: readonly TypeNode[] = restrict,
) {
  if (!DEV) return (...args: TypeNode[]) => restricted(args, restrict);
  return (...args: TypeNode[]): Signature => {
    try {
      return restricted(args, restrict);
    } catch (error) {
      if (!(error instanceof SignatureError)) throw error;
      throw unsupportedTypes(args, listed);
    }
  };
}

/**
 * Names the arguments that no type of `allowed` takes, or, when each one is taken on its own,
 * explains that they have no common type.
 */
export function unsupportedTypes(args: readonly TypeNode[], allowed: readonly TypeNode[]) {
  if (!DEV) return new SignatureError('Unsupported data types');
  const culprits = args.filter((arg) => !unify([arg], allowed));
  const message =
    culprits.length === 0 && args.length > 1
      ? `Data types ${args.map(typeName).join(', ')} cannot be used together, because they have no common type. Use arguments of the same type.`
      : `Unsupported data types: ${(culprits.length ? culprits : args).map(typeName).join(', ')}.`;
  return new SignatureError(`${message} Supported types are: ${allowed.map(typeName).join(', ')}.`);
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
