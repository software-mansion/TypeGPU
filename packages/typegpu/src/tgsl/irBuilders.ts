import { isResolved, type Snippet } from '../data/snippet.ts';
import { typeNodeOf } from '../data/wgsirNode.ts';
import type { BaseData } from '../data/wgslTypes.ts';
import type { ResolutionCtx } from '../types.ts';
import * as wgsir from '../wgsir/index.ts';

/**
 * Helpers for building IR expressions out of snippets. They resolve their operands
 * (comptime-known values become literals and constructors) and look up IR types of schemas,
 * so that code generating IR doesn't have to.
 */

/**
 * The IR expression that `snippet` evaluates to.
 */
export function exprOf(ctx: ResolutionCtx, snippet: Snippet): wgsir.Expr {
  // Same node as `ctx.resolveSnippet(snippet).value`, without wrapping it in another snippet
  return (
    isResolved(snippet) ? snippet.value : ctx.resolve(snippet.value, snippet.dataType).value
  ) as wgsir.Expr;
}

function exprsOf(ctx: ResolutionCtx, snippets: readonly (Snippet | undefined)[]): wgsir.Expr[] {
  // Omitted optional arguments are skipped. Counted first, since growing an empty array
  // allocates room for far more arguments than calls have.
  let count = 0;
  for (const snippet of snippets) {
    if (snippet !== undefined) {
      count++;
    }
  }
  // oxlint-disable-next-line unicorn/no-new-array -- exact length up front, push over-allocates
  const result = new Array<wgsir.Expr>(count);
  let i = 0;
  for (const snippet of snippets) {
    if (snippet !== undefined) {
      result[i++] = exprOf(ctx, snippet);
    }
  }
  return result;
}

/**
 * A call to a function built into WGSL, e.g. `builtinCall(ctx, 'sin', [x], d.f32)`.
 * @param name The name of the function in WGSL
 * @param args `undefined` elements (omitted optional arguments) are skipped
 * @param returnType The schema of the call's result (`Void` if there is none)
 */
export function builtinCall(
  ctx: ResolutionCtx,
  name: string,
  args: readonly (Snippet | undefined)[],
  returnType: BaseData,
): wgsir.BuiltinCallNode {
  return [wgsir.builtinCallKind, typeNodeOf(returnType), name, exprsOf(ctx, args)];
}

/**
 * e.g. `binaryOp(ctx, lhs, '+', rhs, d.f32)`
 * @param type The schema of the operation's result
 */
export function binaryOp(
  ctx: ResolutionCtx,
  lhs: Snippet,
  op: wgsir.BinaryOperator,
  rhs: Snippet,
  type: BaseData,
): wgsir.BinaryNode {
  return [wgsir.binaryKind, typeNodeOf(type), op, exprOf(ctx, lhs), exprOf(ctx, rhs)];
}

/**
 * e.g. `unaryOp(ctx, '-', value, d.f32)`
 * @param type The schema of the operation's result
 */
export function unaryOp(
  ctx: ResolutionCtx,
  op: wgsir.UnaryOperator,
  operand: Snippet,
  type: BaseData,
): wgsir.UnaryNode {
  return [wgsir.unaryKind, typeNodeOf(type), op, exprOf(ctx, operand)];
}

/**
 * A value constructor or conversion, e.g. `construct(ctx, d.vec3f, [x, y, z])` for `vec3f(x, y, z)`.
 */
export function construct(
  ctx: ResolutionCtx,
  schema: BaseData,
  args: readonly (Snippet | undefined)[],
): wgsir.ConstructNode {
  return [wgsir.constructKind, typeNodeOf(schema), exprsOf(ctx, args)];
}
