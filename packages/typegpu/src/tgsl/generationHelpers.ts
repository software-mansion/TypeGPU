import { f32, i32 } from '../data/numeric.ts';
import type { BaseData, F32, I32 } from '../data/wgslTypes.ts';
import * as ir from '../wgsir/index.ts';
import { notPorted } from './gen/value.ts';

/**
 * The literal node of a JavaScript number with no other type information: an AbstractInt for an
 * integer that fits 64 bits, an AbstractFloat otherwise.
 */
export function numberLiteral(value: number): ir.LiteralNode {
  if (Number.isInteger(value) && value < 2 ** 63 && value >= -(2 ** 63)) {
    return [ir.literalKind, ir.abstractInt, Number.isSafeInteger(value) ? value : BigInt(value)];
  }
  return [ir.literalKind, ir.abstractFloat, value];
}

/** The literal node of a JavaScript number or boolean as a value of a scalar type. */
export function typedLiteral(type: ir.TypeNode, value: number | boolean): ir.LiteralNode {
  if (type === ir.abstractInt || type === ir.abstractFloat) {
    return typeof value === 'number' ? numberLiteral(value) : [ir.literalKind, ir.bool, value];
  }
  return [ir.literalKind, type, value];
}

export const trueLiteral: ir.LiteralNode = [ir.literalKind, ir.bool, true];
export const falseLiteral: ir.LiteralNode = [ir.literalKind, ir.bool, false];

export function boolLiteral(value: boolean): ir.LiteralNode {
  return value ? trueLiteral : falseLiteral;
}

/** The schema WGSL's concretization turns an abstract schema into. */
export function concretize<T extends BaseData>(type: T): T | F32 | I32 {
  if (type.type === 'abstractFloat') {
    return f32;
  }
  if (type.type === 'abstractInt') {
    return i32;
  }
  return type;
}

// Entry points of the string generator that other packages still import. They stay so that the
// package links; generation values are `Value`s now (`tgsl/gen/value.ts`).

/** @deprecated Use `ctx.valueOf`. */
export function coerceToSnippet(_value: unknown): never {
  return notPorted('gen-expr', 'coerceToSnippet (use ctx.valueOf)');
}

/** @deprecated Use `numberLiteral`. */
export function numericLiteralToSnippet(_value: number): never {
  return notPorted('gen-expr', 'numericLiteralToSnippet (use numberLiteral)');
}

/** @deprecated Types are nodes, use `typing.concretize`. */
export function concretizeSnippet(_snippet: unknown): never {
  return notPorted('gen-expr', 'concretizeSnippet (use typing.concretize on the node type)');
}

/** @deprecated An array literal is a `constructKind` node of an array type. */
export class ArrayExpression {
  constructor() {
    notPorted('gen-expr', 'ArrayExpression (array literals are construct nodes)');
  }
}
