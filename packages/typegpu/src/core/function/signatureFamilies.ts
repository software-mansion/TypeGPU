import { WgslTypeError } from '../../errors.ts';
import { typeName } from '../../tgsl/gen/typeName.ts';
import { u32, type TypeNode } from '../../wgsir/index.ts';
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

/**
 * Overload families that descriptors outside the generator name by key, so that importing an
 * operator (every vector does) does not import the typing rules.
 */
export const signatureFamilies = {
  add: typing.addSignature,
  mul: typing.mulSignature,
  div: typing.divSignature,
  neg: negSignature,
  shift: shiftSignature,
};

export type SignatureFamily = keyof typeof signatureFamilies;
