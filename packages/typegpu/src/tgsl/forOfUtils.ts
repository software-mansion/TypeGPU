import type * as tinyest from 'tinyest';
import { NodeTypeCatalog as NODE } from 'tinyest';
import * as ir from '../wgsir/index.ts';
import * as typing from '../wgsir/typing.ts';
import { WgslTypeError } from '../errors.ts';
import { $gpuCallable } from '../shared/symbols.ts';
import { arrayLength } from '../std/array.ts';
import { convertNode } from '../core/function/callArguments.ts';
import { ALIAS, type FnScope, IMPLICIT_PTR, isValueOrigin, originOf } from './gen/facts.ts';
import type { Generator } from './gen/generator.ts';
import { copyExpr, fnScope, identifierOf, pushInlined } from './gen/statements.ts';
import { call } from './gen/calls.ts';
import { ownNode } from './gen/copy.ts';
import { deref } from './accessProp.ts';
import { isBox, type Value } from './gen/value.ts';
import { $forOf, $forOfCall } from './gen/hooks.ts';

// Work package `gen-stmt`: `for (const x of iterable)` over an array or a vector, as a counted
// loop. `std.range` and `tgpu.unroll` generate their own loops through the hooks in `gen/hooks.ts`
// (`tgsl/gen/rangeLoop.ts`, `tgsl/gen/unroll.ts`).

type Origin = ReturnType<typeof originOf>;

/** The arguments of a `$forOfCall` hook, see `gen/hooks.ts` */
export type ForOfCallHook = (
  g: Generator,
  scope: FnScope,
  call: tinyest.Call,
  name: string,
  body: tinyest.Statement,
  out: ir.StmtNode[],
) => boolean;

/** The arguments of a `$forOf` hook, see `gen/hooks.ts` */
export type ForOfHook = (
  g: Generator,
  scope: FnScope,
  name: string,
  body: tinyest.Statement,
  out: ir.StmtNode[],
  source: tinyest.Expression,
) => void;

type ForOfCallee = { [$forOfCall]?: ForOfCallHook } | null | undefined;
type ForOfIterable = { [$forOf]?: ForOfHook } | null | undefined;

/** Origins of memory a pointer can point at */
const addressableOrigins: ReadonlySet<Origin> = new Set<Origin>([
  'uniform',
  'immediate',
  'readonly',
  'mutable',
  'workgroup',
  'private',
  'function',
  'local-def',
]);

export const sideEffectsError =
  '`for ... of ...` loops do not support iterables with possible side effects. Store the iterable in a variable first.';
export const iterableKindError = '`for ... of ...` loops only support array or vector iterables';
export function literal(type: ir.TypeNode, value: number): ir.LiteralNode {
  return [ir.literalKind, type, value];
}

export function forOfStatement(g: Generator, node: tinyest.ForOf, out: ir.StmtNode[]): void {
  const scope = fnScope(g);
  const [, loopVar, iterableNode, body] = node;
  if (loopVar[0] !== NODE.const) {
    throw new WgslTypeError('Only `for (const ... of ... )` loops are supported');
  }
  const name = identifierOf(loopVar[1]);

  scope.pushBlock();
  try {
    let iterable: Value;
    if (typeof iterableNode === 'object' && iterableNode[0] === NODE.call) {
      const callee = g.expression(iterableNode[1]);
      // `tgpu.unroll([a, b])` unrolls over the elements as written
      const forOfCall = isBox(callee) ? (callee.value as ForOfCallee)?.[$forOfCall] : undefined;
      if (forOfCall?.(g, scope, iterableNode, name, body, out)) {
        return;
      }
      iterable = call(g, iterableNode, callee);
    } else {
      iterable = g.expression(iterableNode);
    }
    // `std.range(...)` and `tgpu.unroll(...)` generate their loops
    const known = isBox(iterable) ? (iterable.value as ForOfIterable) : undefined;
    if (known?.[$forOf]) {
      known[$forOf](g, scope, name, body, out, iterableNode);
      return;
    }
    iterable = iterated(g, iterable);
    if (g.mayHaveSideEffects(iterable)) {
      throw new Error(sideEffectsError);
    }
    if (isValueOrigin(originOf(scope, iterable))) {
      throw new Error(`\`for ... of ...\` loops only support std.range or iterables stored in variables.
-----
You can wrap iterable with \`tgpu.unroll(...)\`. If iterable is known at comptime, the loop will be unrolled.
-----`);
    }
    if (isNamedPlace(iterableNode) && !typing.isPtr(iterable[1])) {
      // Like v1: an iterable named in the loop header becomes a `var`, even if only read
      scope.markWritten(iterable);
    }
    elementLoop(g, scope, name, stableIterable(g, iterable), body, out);
  } finally {
    scope.popBlock();
  }
}

/** An identifier, or members and indices of one, as written in the source. */
function isNamedPlace(node: tinyest.Expression): boolean {
  while (
    typeof node === 'object' &&
    (node[0] === NODE.memberAccess || node[0] === NODE.indexAccess)
  ) {
    node = node[1];
  }
  return typeof node === 'string' || (typeof node === 'object' && node[0] === NODE.identifier);
}

/** The node of an iterable. A copy whose elements the loop variable aliases is a local of its own. */
export function iterated(g: Generator, iterable: Value): ir.ExprNode {
  const node = g.ctx.toNode(iterable);
  const element = typing.indexType(node[1]);
  return element && !typing.isScalar(element) ? ownNode(g, iterable) : node;
}

/** Select an indexed iterable once, without copying the elements it aliases. */
export function stableIterable(g: Generator, node: ir.ExprNode): ir.ExprNode {
  let base = node;
  while (base[0] === ir.memberKind) base = base[2];
  if (base[0] !== ir.indexKind) return node;
  const scope = fnScope(g);
  if (!addressableOrigins.has(originOf(scope, node))) return g.hoist(node, 'iterable');
  scope.markWritten(node);
  const ptr = g.hoist([ir.unaryKind, typing.addressOf(node), '&', node], 'iterable');
  scope.setOrigin(ptr, originOf(scope, node));
  return deref(ptr);
}

/** The number of elements of an array or vector, as a node */
function lengthOf(g: Generator, iterable: ir.ExprNode, type: ir.TypeNode): ir.ExprNode {
  if (typing.isArray(type)) {
    const count = type[2];
    if (typeof count === 'object') {
      return convertNode(g.ctx, count, ir.u32);
    }
    if (count > 0) {
      return literal(ir.u32, count);
    }
    return g.ctx.toNode(arrayLength[$gpuCallable](g.ctx, [iterable]));
  }
  if (typing.isVector(type)) {
    return literal(ir.u32, typing.componentCount(type));
  }
  throw new WgslTypeError(iterableKindError);
}

/**
 * `for (var i = 0u; i < length; i += 1u) { let x = iterable[i]; ... }`. An element that lives in
 * memory and isn't a scalar is taken by an implicit pointer, so writes go through to it.
 */
function elementLoop(
  g: Generator,
  scope: FnScope,
  name: string,
  iterable: ir.ExprNode,
  body: tinyest.Statement,
  out: ir.StmtNode[],
): void {
  const target: ir.ExprNode = typing.isPtr(iterable[1])
    ? [ir.unaryKind, iterable[1][2], '*', iterable]
    : iterable;
  const end = lengthOf(g, copyExpr(iterable), target[1]);
  const index: ir.VarDecl = [ir.varKind, ir.u32, 'i', literal(ir.u32, 0)];
  scope.setOrigin(index, 'runtime');
  const condition: ir.BinaryNode = [ir.binaryKind, ir.bool, '<', index, end];
  const update: ir.AssignNode = [ir.assignKind, '+=', index, literal(ir.u32, 1)];

  const element: ir.ExprNode = [
    ir.indexKind,
    typing.indexType(target[1]) as ir.TypeNode,
    target,
    index,
  ];
  const origin = originOf(scope, element);
  let decl: ir.LetDecl;
  if (typing.isScalar(element[1]) || !addressableOrigins.has(origin)) {
    decl = [ir.letKind, element[1], name, element];
  } else {
    // The loop variable aliases an element, so a local iterable has to be a `var`
    scope.markWritten(element);
    const ptr = typing.addressOf(element);
    decl = [ir.letKind, ptr, name, [ir.unaryKind, ptr, '&', element]];
    scope.setFlags(decl, IMPLICIT_PTR | ALIAS);
  }
  scope.setOrigin(decl, origin);

  scope.pushBlock();
  try {
    scope.define(name, decl);
    const statements: ir.StmtNode[] = [decl];
    pushInlined(statements, g.loopBody(body));
    out.push([ir.forKind, index, condition, update, [ir.blockKind, statements]]);
  } finally {
    scope.popBlock();
  }
}
