import * as ir from '../../wgsir/index.ts';
import * as typing from '../../wgsir/typing.ts';
import { isMatInstance, isVecInstance } from '../../data/wgslTypes.ts';
import { getOwnSnippet, type ResolutionCtx } from '../../types.ts';
import { $comptimeValueOf, $ownSnippet } from '../../shared/symbols.ts';
import { numberLiteral, typedLiteral } from '../generationHelpers.ts';
import { originOf } from './facts.ts';
import { box, isBox, type Value } from './value.ts';
import { convertNode } from '../../core/function/callArguments.ts';
import { WgslTypeError } from '../../errors.ts';
import { safeStringify } from '../../shared/stringify.ts';

// Work package `gen-expr`: values known at generation time as nodes. `ctx.toNode` calls this for
// a box that has no node of its own.

function componentLiteral(component: ir.TypeNode, value: unknown): ir.LiteralNode {
  return component === ir.bool ? [ir.literalKind, ir.bool, !!value] : numberLiteral(Number(value));
}

/**
 * `vecN<T>(...)` of a vector known at generation time. Its components are abstract literals, so
 * they print as written (`vec3f(1, 2.5, 3)`). A zero vector is the zero value, equal components
 * are a splat.
 */
function constructVector(type: ir.VectorTypeNode, components: readonly unknown[]): ir.ExprNode {
  const component = type[1];
  if (components.every((c) => !c)) {
    return [ir.constructKind, type, []];
  }
  if (components.every((c) => c === components[0])) {
    return [ir.constructKind, type, [componentLiteral(component, components[0])]];
  }
  return [ir.constructKind, type, components.map((c) => componentLiteral(component, c))];
}

function constructMatrix(type: ir.MatrixTypeNode, columns: readonly unknown[][]): ir.ExprNode {
  const args: ir.ExprNode[] = [];
  for (const column of columns) {
    for (const c of column) {
      args.push(componentLiteral(type[1], c));
    }
  }
  return [ir.constructKind, type, args];
}

/**
 * The node of a JavaScript value known at generation time: a vector or matrix instance becomes
 * a `constructKind` node of its type, a struct or array instance given its type (or of the
 * expected type, `ctx.expectedType`) the same, with literal arguments. `undefined` when the value
 * has no shader representation.
 */
export function constructKnown(
  ctx: ResolutionCtx,
  value: unknown,
  type: ir.TypeNode | undefined = ctx.expectedType as ir.TypeNode | undefined,
): ir.ExprNode | undefined {
  const own = getOwnSnippet(value);
  if (own !== undefined) {
    return ctx.toNode(own);
  }
  if (isVecInstance(value) || isMatInstance(value)) {
    const own = ctx.resolveType((value as unknown as { schema: never }).schema);
    if (typing.isVector(own)) {
      return constructVector(own, [...(value as Iterable<unknown>)]);
    }
    if (typing.isMatrix(own)) {
      const columns = (value as unknown as { columns: Iterable<unknown>[] }).columns;
      return constructMatrix(
        own,
        [...columns].map((column) => [...column]),
      );
    }
    return undefined;
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return type !== undefined && typing.isScalar(type)
      ? typedLiteral(type, value)
      : typeof value === 'number'
        ? numberLiteral(value)
        : [ir.literalKind, ir.bool, value];
  }

  if (type === undefined || value === null || typeof value !== 'object') {
    return undefined;
  }

  const struct = typing.structOf(type);
  if (struct) {
    const args: ir.ExprNode[] = [];
    for (const [name, memberType] of struct[2]) {
      const arg = constructKnown(ctx, (value as Record<string, unknown>)[name], memberType);
      if (arg === undefined) {
        return undefined;
      }
      args.push(arg);
    }
    return [ir.constructKind, type, args];
  }

  if (typing.isArray(type) && Array.isArray(value)) {
    if (typeof type[2] === 'number' && type[2] !== value.length) {
      throw new WgslTypeError(
        `Cannot create value of type '${ctx.gen.describe(type)}' from an array of length: ${value.length}`,
      );
    }
    const args: ir.ExprNode[] = [];
    for (const element of value) {
      const arg = constructKnown(ctx, element, type[1]);
      if (arg === undefined) {
        return undefined;
      }
      args.push(arg);
    }
    return [ir.constructKind, type, args];
  }

  return undefined;
}

/**
 * A copy of a struct or an array, `Schema(value)`. WGSL has no constructor that copies them, so
 * the copy is the value itself. When the value is a reference, a declaration has to know it was
 * copied (it owns the copy, `OWNS_COPY`), so the result is a box holding the reference: it reads
 * as the reference anywhere else.
 */
export class Copy {
  [$comptimeValueOf]() {
    return { comptime: false } as const;
  }

  readonly node: ir.ExprNode;

  constructor(node: ir.ExprNode) {
    this.node = node;
  }

  get [$ownSnippet](): Value {
    return this.node;
  }
}

/** Whether `value` is an explicit copy of a reference (see `Copy`) */
export function isCopy(value: Value): boolean {
  return isBox(value) && value.value instanceof Copy;
}

export function copyOf(ctx: ResolutionCtx, node: ir.ExprNode): Value {
  if (node[0] === ir.literalKind || node[0] === ir.constructKind) return node;
  // A copy of a named constant can have its own address, as in d.ref(d.f32(a)).
  return originOf(ctx.fn, node) === 'runtime' ? node : box(new Copy(node));
}

/**
 * `Schema(arg)` of a struct or array schema: the zero value without an argument, the value
 * itself converted to `type` otherwise (an object or array literal was generated with `type` as
 * the expected type, so it's already a constructor), a copy of a reference.
 */
export function constructFrom(
  ctx: ResolutionCtx,
  type: ir.TypeNode,
  arg: Value | undefined,
): Value {
  if (arg === undefined || (isBox(arg) && arg.value === undefined)) {
    return [ir.constructKind, type, []];
  }
  if (isBox(arg) && getOwnSnippet(arg.value) === undefined) {
    const constructed = constructKnown(ctx, arg.value, type);
    if (constructed === undefined) {
      throw new WgslTypeError(
        `${safeStringify(arg.value)} cannot be converted to ${ctx.gen.describe(type)}`,
      );
    }
    return constructed;
  }
  const node = convertNode(ctx, ctx.toNode(arg), type);
  return node[0] === ir.constructKind ? node : copyOf(ctx, node);
}
