import type * as tinyest from 'tinyest';
import { NodeTypeCatalog as NODE } from 'tinyest';
import * as ir from '../wgsir/index.ts';
import * as typing from '../wgsir/typing.ts';
import { WgslTypeError } from '../errors.ts';
import { stringifyNode } from '../shared/tseynit.ts';
import { $gpuCallable } from '../shared/symbols.ts';
import { isVecInstance } from '../data/wgslTypes.ts';
import { arrayLength } from '../std/array.ts';
import { isTgpuRange } from '../std/range.ts';
import { UnrollableIterable, unroll } from '../core/unroll/tgpuUnroll.ts';
import { convertNode } from '../core/function/callArguments.ts';
import { ALIAS, type FnScope, IMPLICIT_PTR, isValueOrigin, originOf } from './gen/facts.ts';
import type { Generator } from './gen/generator.ts';
import {
  asBlock,
  copyExpr,
  endsControlFlow,
  fnScope,
  identifierOf,
  inLoop,
  pushInlined,
  statementsOf,
} from './gen/statements.ts';
import { call } from './gen/calls.ts';
import { isCopy, ownNode } from './gen/copy.ts';
import { deref } from './accessProp.ts';
import { isBox, type Value } from './gen/value.ts';

// Work package `gen-stmt`: `for (const x of iterable)`, as a counted loop or unrolled.

type Origin = ReturnType<typeof originOf>;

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

const sideEffectsError =
  '`for ... of ...` loops do not support iterables with possible side effects. Store the iterable in a variable first.';
const iterableKindError = '`for ... of ...` loops only support array or vector iterables';
const components = 'xyzw';

function literal(type: ir.TypeNode, value: number): ir.LiteralNode {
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
      const [arg] = iterableNode[2];
      if (
        isBox(callee) &&
        callee.value === unroll &&
        iterableNode[2].length === 1 &&
        typeof arg === 'object' &&
        arg[0] === NODE.arrayExpr
      ) {
        const items = g.withoutHoisting(() => arg[1].map((item) => g.expression(item)));
        checkElements(g, items, iterableNode);
        const values = items.map((item) => snapshotScalar(g, item, name));
        unrolledOver(g, scope, name, values, body, out);
        return;
      }
      iterable = call(g, iterableNode, callee);
    } else {
      iterable = g.expression(iterableNode);
    }
    if (isBox(iterable) && iterable.value instanceof UnrollableIterable) {
      unrolled(g, scope, name, iterable.value.iterable, iterableNode, body, out);
      return;
    }
    if (isBox(iterable) && isTgpuRange(iterable.value)) {
      rangeLoop(g, scope, name, iterable.value, body, out);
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

/** `for (var i = start; i < end; i += step)`, the loop variable bound to `i` */
function rangeLoop(
  g: Generator,
  scope: FnScope,
  name: string,
  range: { start: number; end: number; step: number; length: number },
  body: tinyest.Statement,
  out: ir.StmtNode[],
): void {
  const { start, end, step } = range;
  const type = start >= 0 && end >= 0 && step >= 0 ? ir.u32 : ir.i32;
  const min = type === ir.u32 ? 0 : -0x8000_0000;
  const max = type === ir.u32 ? 0xffff_ffff : 0x7fff_ffff;
  if ([start, end, step, start + range.length * step].some((n) => n < min || n > max)) {
    throw new WgslTypeError('std.range would overflow its 32-bit loop variable.');
  }
  const index: ir.VarDecl = [ir.varKind, type, name, literal(type, start)];
  scope.setOrigin(index, 'runtime');
  scope.define(name, index);
  const condition: ir.BinaryNode = [
    ir.binaryKind,
    ir.bool,
    step < 0 ? '>' : '<',
    index,
    literal(type, end),
  ];
  const update: ir.AssignNode = [ir.assignKind, '+=', index, literal(type, step)];
  const block = inLoop(scope, () => g.block(asBlock(body)));
  out.push([ir.forKind, index, condition, update, block]);
}

/** The node of an iterable. A copy whose elements the loop variable aliases is a local of its own. */
function iterated(g: Generator, iterable: Value): ir.ExprNode {
  const node = g.ctx.toNode(iterable);
  const element = typing.indexType(node[1]);
  return element && !typing.isScalar(element) ? ownNode(g, iterable) : node;
}

/** Select an indexed iterable once, without copying the elements it aliases. */
function stableIterable(g: Generator, node: ir.ExprNode): ir.ExprNode {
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

/** Literal elements are evaluated at construction, named elements at iteration entry. */
function snapshotScalar(g: Generator, value: Value, name: string): Value {
  if (isBox(value) && !isCopy(value)) return value;
  const node = g.ctx.toNode(value);
  if (
    !typing.isScalar(node[1]) ||
    node[0] === ir.literalKind ||
    node[0] === ir.constKind ||
    node[0] === ir.globalConstKind ||
    node[0] === ir.paramKind ||
    (node[0] === ir.letKind && originOf(g.ctx.fn, node) === 'runtime')
  )
    return value;
  return g.hoist(node, name);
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

/** Element `i` of an array (`a[i]`) or a vector (`v[i]`, or `v.x` for a known `i`) */
function elementOf(target: ir.ExprNode, index: ir.ExprNode): ir.ExprNode {
  const type = target[1];
  const elementType = typing.indexType(type);
  if (elementType === undefined) {
    throw new WgslTypeError(iterableKindError);
  }
  if (typing.isVector(type) && index[0] === ir.literalKind) {
    return [ir.swizzleKind, elementType, target, components[index[2] as number] as string];
  }
  return [ir.indexKind, elementType, target, index];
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
    const block = inLoop(scope, () => g.block(asBlock(body)));
    const statements: ir.StmtNode[] = [decl];
    pushInlined(statements, block);
    out.push([ir.forKind, index, condition, update, [ir.blockKind, statements]]);
  } finally {
    scope.popBlock();
  }
}

/**
 * The elements of an iterable that is unrolled: values known at generation time, the arguments
 * of an array constructed in place, or `iterable[i]` for each index. Each is used by one
 * iteration only, `iterable[i]` gets its own copy of the iterable's expression.
 */
function unrolledElements(g: Generator, iterable: Value, source: tinyest.Expression): Value[] {
  if (isBox(iterable)) {
    const value = iterable.value;
    if (Array.isArray(value)) {
      return value.map((v) => g.ctx.valueOf(v));
    }
    if (isVecInstance(value)) {
      return Array.from(value as ArrayLike<number>, (v) => g.ctx.valueOf(v));
    }
  }
  const node = iterated(g, iterable);
  if (g.mayHaveSideEffects(node)) {
    throw new Error(sideEffectsError);
  }
  const target = stableIterable(g, typing.isPtr(node[1]) ? deref(node) : node);
  const type = target[1];
  let elements: ir.ExprNode[];
  if (node[0] === ir.constructKind && node[2].length > 0 && typing.isArray(type)) {
    elements = node[2].map((element) => snapshotScalar(g, element, 'element') as ir.ExprNode);
  } else {
    let count: number;
    if (typing.isArray(type) && typeof type[2] === 'number' && type[2] > 0) {
      count = type[2];
    } else if (typing.isVector(type)) {
      count = typing.componentCount(type);
    } else if (typing.isArray(type)) {
      throw new Error('Cannot unroll loop. Length of iterable is unknown at comptime.');
    } else {
      throw new WgslTypeError(iterableKindError);
    }
    elements = Array.from({ length: count }, (_, i) =>
      elementOf(i === 0 ? target : copyExpr(target), literal(ir.u32, i)),
    );
  }
  return checkElements(g, elements, source);
}

function checkElements<T extends Value>(
  g: Generator,
  elements: T[],
  source: tinyest.Expression,
): T[] {
  const scope = g.ctx.fn;
  for (const element of elements) {
    if ((!isBox(element) || isCopy(element)) && g.mayHaveSideEffects(g.ctx.toNode(element))) {
      throw new Error(sideEffectsError);
    }
  }
  const constructedInPlace = (e: Value) =>
    isCopy(e)
      ? !typing.isScalar(g.ctx.toNode(e)[1])
      : !isBox(e) &&
        e[0] !== ir.literalKind &&
        !typing.isScalar(e[1]) &&
        isValueOrigin(originOf(scope, e));
  if (elements.some(constructedInPlace)) {
    throw new WgslTypeError(
      `Cannot unroll '${stringifyNode(source)}'. The elements of iterable are constructed in place but are not value types.`,
    );
  }
  return elements;
}

/**
 * The body once per element, with the loop variable bound to the element itself. An iteration
 * that declares something is a block of its own. Iterations stop after one that ends control
 * flow, and `break` and `continue` can't be unrolled.
 */
function unrolled(
  g: Generator,
  scope: FnScope,
  name: string,
  iterable: Value,
  source: tinyest.Expression,
  body: tinyest.Statement,
  out: ir.StmtNode[],
): void {
  unrolledOver(g, scope, name, unrolledElements(g, iterable, source), body, out);
}

function unrolledOver(
  g: Generator,
  scope: FnScope,
  name: string,
  elements: readonly Value[],
  body: tinyest.Statement,
  out: ir.StmtNode[],
): void {
  const statements = asBlock(body)[1];
  for (const element of elements) {
    scope.pushBlock();
    scope.unrolling++;
    let iteration: ir.StmtNode[];
    try {
      scope.define(name, snapshotScalar(g, element, name));
      iteration = statementsOf(g, statements);
    } finally {
      scope.unrolling--;
      scope.popBlock();
    }
    pushInlined(out, [ir.blockKind, iteration]);
    const last = iteration[iteration.length - 1];
    if (last !== undefined && endsControlFlow(last)) {
      break;
    }
  }
}
