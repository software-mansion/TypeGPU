import * as ir from '../wgsir/index.ts';
import * as typing from '../wgsir/typing.ts';
import { MatrixColumnsAccess } from '../data/matrixColumnsAccess.ts';
import { pointerTypeFromOrigin } from '../data/ptr.ts';
import { RefOperator } from '../data/ref.ts';
import { isMatInstance, isVecInstance } from '../data/wgslTypes.ts';
import { argumentType } from '../core/function/callArguments.ts';
import { getName, isNamable, setName } from '../shared/meta.ts';
import { $comptimeValueOf, $gpuCallable } from '../shared/symbols.ts';
import { infixOperators } from '../data/assignInfixOperators.ts';
import { getOwnSnippet, runtimeOnly, type ResolutionCtx } from '../types.ts';
import { Copy, copyOf } from './gen/construct.ts';
import { originOf } from './gen/facts.ts';
import { box, isBox, type Value } from './gen/value.ts';
import { typedLiteral } from './generationHelpers.ts';

/** `v.add` and the like: the operator with `v` bound as its left-hand side */
export class BoundOperator {
  readonly lhs: Value;
  readonly key: keyof typeof infixOperators;
  readonly [$comptimeValueOf] = runtimeOnly;

  constructor(name: keyof typeof infixOperators, lhs: Value) {
    this.key = name;
    this.lhs = lhs;
  }

  [$gpuCallable](ctx: ResolutionCtx, args: readonly Value[]): Value {
    return infixOperators[this.key][$gpuCallable](ctx, [this.lhs, ...args]);
  }

  toString() {
    return String(infixOperators[this.key]);
  }
}

/** `*node`, collapsing `*&x` into `x`. `node` is typed as a pointer. */
export function deref(node: ir.ExprNode): ir.ExprNode {
  if (node[0] === ir.unaryKind && node[2] === '&') {
    return node[3];
  }
  return [ir.unaryKind, typing.derefType(node[1]), '*', node];
}

/**
 * The value an expression is accessed through: an implicit pointer (a pointer parameter used as
 * its pointee) reads its pointee.
 */
export function accessed(ctx: ResolutionCtx, node: ir.ExprNode): ir.ExprNode {
  return argumentType(ctx, node) !== node[1] ? deref(node) : node;
}

const componentSuffixes: Partial<Record<number, string>> = {
  [ir.f32]: 'f',
  [ir.f16]: 'h',
  [ir.i32]: 'i',
  [ir.u32]: 'u',
  [ir.bool]: 'b',
};

/** A component of a vector or matrix known at generation time, typed by its schema */
export function knownComponent(ctx: ResolutionCtx, instance: object, value: unknown): Value {
  if (typeof value === 'number' || typeof value === 'boolean') {
    const type = ir.nodeOf((instance as { schema?: unknown }).schema);
    const component = type !== undefined ? typing.componentOf(type) : undefined;
    if (component !== undefined) {
      return typedLiteral(component, value);
    }
  }
  return ctx.valueOf(value);
}

/** A property of a JavaScript value known at generation time */
function jsProp(ctx: ResolutionCtx, target: unknown, propName: string): Value | undefined {
  if (target === undefined || target === null) {
    return undefined;
  }
  if (target instanceof RefOperator) {
    return propName === '$' ? target.value : accessProp(ctx, target.value, propName);
  }
  if (target instanceof MatrixColumnsAccess) {
    return undefined;
  }
  const own = getOwnSnippet(target);
  if (own !== undefined) {
    return accessProp(ctx, own, propName);
  }
  if (isMatInstance(target) && propName === 'columns') {
    return box(new MatrixColumnsAccess(target));
  }
  const prop = (target as Record<string, unknown>)[propName];
  if (isNamable(prop) && getName(prop) === undefined) {
    setName(prop, propName);
  }
  if (isVecInstance(target) || isMatInstance(target)) {
    return knownComponent(ctx, target, prop);
  }
  return ctx.valueOf(prop);
}

/**
 * `target.propName`, or `undefined` when `target` has no such property.
 *
 * Shader values are accessed by their type: struct members, vector swizzles, `array.length`,
 * `matrix.columns`, operators as methods (`v.add(w)`), `ptr.$`. JavaScript values known at
 * generation time are accessed in JavaScript.
 */
export function accessProp(ctx: ResolutionCtx, target: Value, propName: string): Value | undefined {
  if (isBox(target)) {
    if (target.value instanceof Copy) {
      const member = accessProp(ctx, target.value.node, propName);
      return member && !isBox(member) && !typing.isScalar(member[1]) ? copyOf(ctx, member) : member;
    }
    return jsProp(ctx, target.value, propName);
  }

  const type = argumentType(ctx, target);
  if (typing.isPtr(type)) {
    const pointee = deref(target);
    return propName === '$' ? pointee : accessProp(ctx, pointee, propName);
  }
  const node = type === target[1] ? target : deref(target);

  if (typing.isVector(type) || typing.isMatrix(type)) {
    if (Object.hasOwn(infixOperators, propName)) {
      return box(new BoundOperator(propName as keyof typeof infixOperators, node));
    }
  }

  if (typing.isArray(type) && propName === 'length') {
    const count = type[2];
    if (typeof count === 'object') {
      return count;
    }
    if (count !== 0) {
      return typedLiteral(ir.abstractInt, count);
    }
    // A runtime-sized array, which only a storage buffer can hold
    const pointer: ir.ExprNode =
      node !== target
        ? target
        : node[0] === ir.unaryKind && node[2] === '*'
          ? node[3]
          : [
              ir.unaryKind,
              pointerTypeFromOrigin(originOf(ctx.fn, node), type) ??
                typing.pointerTo(type, 'storage', 'read'),
              '&',
              node,
            ];
    return [ir.builtinCallKind, ir.u32, 'arrayLength', [pointer]];
  }

  if (typing.isMatrix(type) && propName === 'columns') {
    return box(new MatrixColumnsAccess(node));
  }

  const struct = typing.structOf(type);
  if (struct) {
    const memberType = typing.memberType(struct, propName);
    return memberType === undefined ? undefined : [ir.memberKind, memberType, node, propName];
  }

  if (typing.isVector(type)) {
    if (propName === 'kind') {
      return box(`vec${typing.componentCount(type)}${componentSuffixes[type[1]] ?? ''}`);
    }
    if (typing.isValidSwizzle(propName)) {
      return [ir.swizzleKind, typing.swizzleType(type, propName.length), node, propName];
    }
  }

  return undefined;
}
