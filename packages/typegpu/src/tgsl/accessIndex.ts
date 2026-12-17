import * as ir from '../wgsir/index.ts';
import * as typing from '../wgsir/typing.ts';
import { MatrixColumnsAccess } from '../data/matrixColumnsAccess.ts';
import { isMatInstance, isVecInstance } from '../data/wgslTypes.ts';
import { argumentType, convertNode, knownValue } from '../core/function/callArguments.ts';
import { getOwnSnippet, type ResolutionCtx } from '../types.ts';
import { RefOperator } from '../data/ref.ts';
import { accessProp, deref, knownComponent } from './accessProp.ts';
import { Copy, copyOf } from './gen/construct.ts';
import { originOf } from './gen/facts.ts';
import { box, isBox, type Value } from './gen/value.ts';

const indexTypes: readonly ir.TypeNode[] = [ir.u32, ir.i32];

/** An index converted to `i32` or `u32` (abstract integers stay abstract) */
function indexNode(ctx: ResolutionCtx, index: Value): ir.ExprNode {
  const node = ctx.toNode(index);
  const type = argumentType(ctx, node);
  if (type === ir.abstractInt) {
    return node;
  }
  const target = typing.unify([type], indexTypes)?.[0];
  return target === undefined ? node : convertNode(ctx, node, target);
}

/** An element of a vector, matrix or array known at generation time */
function jsIndex(ctx: ResolutionCtx, target: object, index: number | string): Value | undefined {
  const element = (target as Record<string | number, unknown>)[index];
  return isVecInstance(target) || isMatInstance(target)
    ? knownComponent(ctx, target, element)
    : ctx.valueOf(element);
}

/**
 * `target[index]`, or `undefined` when `target` can't be indexed with `index`.
 *
 * Arrays, vectors, `matrix.columns` and pointers to them are indexed in the shader. A vector
 * indexed with a number known at generation time is a swizzle, an array literal indexed with one
 * is its element. JavaScript values known at generation time are indexed in JavaScript.
 */
export function accessIndex(ctx: ResolutionCtx, target: Value, index: Value): Value | undefined {
  const known = knownValue(index);
  const knownIndex =
    known && (typeof known.value === 'number' || typeof known.value === 'string')
      ? known.value
      : undefined;

  if (isBox(target)) {
    if (target.value instanceof Copy) {
      const member = accessIndex(ctx, target.value.node, index);
      return member && !isBox(member) && !typing.isScalar(member[1]) ? copyOf(ctx, member) : member;
    }
    const value = target.value;
    if (value instanceof MatrixColumnsAccess) {
      const matrix = value.matrix;
      if (isMatInstance(matrix)) {
        if (knownIndex !== undefined) {
          return jsIndex(ctx, matrix.columns, knownIndex);
        }
        return accessIndex(ctx, box(new MatrixColumnsAccess(ctx.toNode(box(matrix)))), index);
      }
      return [
        ir.indexKind,
        typing.matrixColumnType(matrix[1] as ir.MatrixTypeNode),
        matrix,
        indexNode(ctx, index),
      ];
    }
    if (knownIndex === undefined && isVecInstance(value)) {
      // A vector known at generation time, indexed at runtime
      return accessIndex(ctx, ctx.toNode(target), index);
    }
    const own = value instanceof RefOperator ? undefined : getOwnSnippet(value);
    if (own !== undefined) {
      return accessIndex(ctx, own, index);
    }
    if (knownIndex === undefined || value === null || typeof value !== 'object') {
      return typeof value === 'string' && typeof knownIndex === 'number'
        ? ctx.valueOf(value[knownIndex])
        : undefined;
    }
    return jsIndex(ctx, value, knownIndex);
  }

  const type = argumentType(ctx, target);
  if (typing.isPtr(type)) {
    return accessIndex(ctx, deref(target), index);
  }
  const node = type === target[1] ? target : deref(target);

  if (typing.isArray(type)) {
    // Only an array of constants can drop its other elements
    if (
      node[0] === ir.constructKind &&
      typeof knownIndex === 'number' &&
      originOf(ctx.fn, node) === 'constant'
    ) {
      const element = node[2][knownIndex];
      if (element !== undefined) {
        return element;
      }
    }
    return [ir.indexKind, type[1], node, indexNode(ctx, index)];
  }

  if (typing.isVector(type)) {
    if (typeof knownIndex === 'number') {
      const component = 'xyzw'[knownIndex];
      if (component === undefined || knownIndex >= typing.componentCount(type)) {
        return undefined;
      }
      return [ir.swizzleKind, type[1], node, component];
    }
    if (typeof knownIndex === 'string') {
      const accessed = accessProp(ctx, node, knownIndex);
      if (accessed === undefined) {
        throw new Error(`The swizzle '${knownIndex}' is invalid.`);
      }
      return accessed;
    }
    return [ir.indexKind, type[1], node, indexNode(ctx, index)];
  }

  if (typing.isMatrix(type)) {
    throw new Error(
      "The only way of accessing matrix elements in TypeGPU functions is through the 'columns' property.",
    );
  }

  if (typeof knownIndex === 'string') {
    return accessProp(ctx, node, knownIndex);
  }

  return undefined;
}
