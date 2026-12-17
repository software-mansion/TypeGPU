import type * as tinyest from 'tinyest';
import { NodeTypeCatalog as NODE } from 'tinyest';
import * as ir from '../../wgsir/index.ts';
import * as typing from '../../wgsir/typing.ts';
import { WgslTypeError } from '../../errors.ts';
import { stringifyNode } from '../../shared/tseynit.ts';
import { isVecInstance } from '../../data/wgslTypes.ts';
import { type FnScope, isValueOrigin, originOf } from './facts.ts';
import type { Generator } from './generator.ts';
import { asBlock, copyExpr, endsControlFlow, pushInlined, statementsOf } from './statements.ts';
import { isCopy } from './copy.ts';
import { deref } from '../accessProp.ts';
import { isBox, type Value } from './value.ts';
import {
  type ForOfCallHook,
  iterableKindError,
  iterated,
  literal,
  sideEffectsError,
  stableIterable,
} from '../forOfUtils.ts';

// Work package `gen-stmt`: `for (const x of tgpu.unroll(iterable))`, the body once per element.
// Only `tgpu.unroll` imports this module (`core/unroll/tgpuUnroll.ts`), through the hooks in
// `hooks.ts`.

/** `tgpu.unroll([a, b, c])`: the elements as written, each evaluated once */
export const unrollCall: ForOfCallHook = (g, scope, node, name, body, out) => {
  const [arg] = node[2];
  if (node[2].length !== 1 || typeof arg !== 'object' || arg[0] !== NODE.arrayExpr) {
    return false;
  }
  const items = g.withoutHoisting(() => arg[1].map((item) => g.expression(item)));
  checkElements(g, items, node);
  const values = items.map((item) => snapshotScalar(g, item, name));
  unrolledOver(g, scope, name, values, body, out);
  return true;
};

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

/** Element `i` of an array (`a[i]`) or a vector (`v[i]`, or `v.x` for a known `i`) */
function elementOf(target: ir.ExprNode, index: ir.ExprNode): ir.ExprNode {
  const type = target[1];
  const elementType = typing.indexType(type);
  if (elementType === undefined) {
    throw new WgslTypeError(iterableKindError);
  }
  if (typing.isVector(type) && index[0] === ir.literalKind) {
    return [ir.swizzleKind, elementType, target, 'xyzw'[index[2] as number] as string];
  }
  return [ir.indexKind, elementType, target, index];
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
export function unrolled(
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
