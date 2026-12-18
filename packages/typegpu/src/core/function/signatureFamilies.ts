import { DEV } from '../../shared/env.ts';
import { WgslTypeError } from '../../errors.ts';
import { typeName } from '../../tgsl/gen/typeName.ts';
import { abstractFloat, f16, f32, u32, type TypeNode } from '../../wgsir/index.ts';
import { unsupportedTypes } from '../../std/signatures.ts';
import * as typing from '../../wgsir/typing.ts';

function negSignature(arg: TypeNode): typing.Signature {
  try {
    return typing.unarySignature('-', arg);
  } catch (error) {
    if (!(error instanceof typing.SignatureError)) throw error;
    throw new WgslTypeError(
      `Unsupported signature. Unary operator - cannot be applied to argument of kind '${typeName(arg)}'.`,
    );
  }
}

// The lowering splats a scalar count after it is converted to u32.
function shiftSignature(lhs: TypeNode, rhs: TypeNode): typing.Signature {
  const match = typing.bitShiftSignature(lhs, rhs);
  return typing.isVector(rhs)
    ? match
    : { argTypes: [match.returnType, u32], returnType: match.returnType };
}

/** Names the operands of an arithmetic operator that has no overload for them */
function arithmetic(
  signature: (lhs: TypeNode, rhs: TypeNode) => typing.Signature,
  restrict?: readonly TypeNode[],
) {
  return (lhs: TypeNode, rhs: TypeNode): typing.Signature => {
    try {
      return signature(lhs, rhs);
    } catch (error) {
      if (!(error instanceof typing.SignatureError)) throw error;
      const lhsC = typing.isVector(lhs) || typing.isMatrix(lhs);
      const rhsC = typing.isVector(rhs) || typing.isMatrix(rhs);
      // `restrict` only applies to scalars, so it's only worth listing for them
      if (restrict && !lhsC && !rhsC) throw unsupportedTypes([lhs, rhs], restrict);
      const reason =
        lhsC !== rhsC && error.message.startsWith('scalar not convertible')
          ? `scalar not convertible to ${typeName(typing.componentOf(lhsC ? lhs : rhs) as TypeNode)}`
          : error.message;
      throw new typing.SignatureError(
        `Cannot apply operator to ${typeName(lhs)} and ${typeName(rhs)}: ${reason}`,
      );
    }
  };
}

/**
 * Overload families that descriptors outside the generator name by key, so that importing an
 * operator (every vector does) does not import the typing rules.
 */
export const signatureFamilies = {
  add: DEV ? arithmetic(typing.addSignature) : typing.addSignature,
  mul: DEV ? arithmetic(typing.mulSignature) : typing.mulSignature,
  div: DEV ? arithmetic(typing.divSignature, [f32, f16, abstractFloat]) : typing.divSignature,
  neg: DEV ? negSignature : (arg: TypeNode) => typing.unarySignature('-', arg),
  shift: shiftSignature,
};

export type SignatureFamily = keyof typeof signatureFamilies;
