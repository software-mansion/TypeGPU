import { createPtrFromOrigin, ptrFn } from '../data/ptr.ts';
import { derefSnippet } from '../data/ref.ts';
import type { Snippet } from '../data/snippet.ts';
import { typeNodeOf } from '../data/wgsirNode.ts';
import { type BaseData, isPtr, type StorableData } from '../data/wgslTypes.ts';
import { binaryOp, exprOf } from '../tgsl/irBuilders.ts';
import type { ResolutionCtx } from '../types.ts';
import * as wgsir from '../wgsir/index.ts';

/**
 * Helpers shared by the `codegenImpl`s of std functions.
 * (A one-argument builtin call doesn't need one, see the string form of `codegenImpl`)
 */

/**
 * A `codegenImpl` that applies a binary operator to both arguments, e.g. `infix('+')`.
 */
/*#__NO_SIDE_EFFECTS__*/
export function infix(op: wgsir.BinaryOperator) {
  return (
    ctx: ResolutionCtx,
    [lhs, rhs]: readonly [Snippet, Snippet],
    returnType: BaseData,
  ): wgsir.BinaryNode => binaryOp(ctx, lhs, op, rhs, returnType);
}

/**
 * A `codegenImpl` for builtins that take two arguments, called with any number of them,
 * e.g. `max(a, b, c)` becomes `max(max(a, b), c)`.
 */
/*#__NO_SIDE_EFFECTS__*/
export function variadicBuiltin(name: string) {
  return (
    ctx: ResolutionCtx,
    [fst, ...rest]: readonly [fst: Snippet, ...rest: Snippet[]],
    returnType: BaseData,
  ): wgsir.Expr => {
    const type = typeNodeOf(returnType);
    let acc = exprOf(ctx, fst);
    for (const r of rest) {
      acc = [wgsir.builtinCallKind, type, name, [acc, exprOf(ctx, r)]];
    }
    return acc;
  };
}

/**
 * `&value` passed to a builtin that takes a pointer (atomics, `bufferLength`, ...). If `value`
 * is already a pointer, it gets dereferenced first, which spells it `&(*p)`.
 *
 * This is raw code and not an `addressOfKind` node only because those are spelled with
 * parentheses (`(&x)`), and these arguments never had them.
 */
export function addressOfArg(ctx: ResolutionCtx, value: Snippet): wgsir.RawExprNode {
  const ptrType = isPtr(value.dataType)
    ? value.dataType
    : (createPtrFromOrigin(value.origin, value.dataType as StorableData) ??
      ptrFn(value.dataType as StorableData));
  return [wgsir.rawExprKind, typeNodeOf(ptrType), ['&', exprOf(ctx, derefSnippet(value))]];
}

/**
 * A `codegenImpl` for builtins whose first parameter is a pointer, given the value it points
 * to, e.g. `pointerBuiltin('atomicAdd')` for `atomicAdd(&counter, 1u)`.
 */
/*#__NO_SIDE_EFFECTS__*/
export function pointerBuiltin(name: string) {
  return (
    ctx: ResolutionCtx,
    [target, ...rest]: readonly [target: Snippet, ...rest: Snippet[]],
    returnType: BaseData,
  ): wgsir.BuiltinCallNode => [
    wgsir.builtinCallKind,
    typeNodeOf(returnType),
    name,
    [addressOfArg(ctx, target), ...rest.map((arg) => exprOf(ctx, arg))],
  ];
}
