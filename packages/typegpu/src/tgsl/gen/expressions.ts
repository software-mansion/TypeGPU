import type * as tinyest from 'tinyest';
import * as ir from '../../wgsir/index.ts';
import * as typing from '../../wgsir/typing.ts';
import { WgslTypeError } from '../../errors.ts';
import { add, div, mod, mul, sub } from '../../std/operators.ts';
import { eq, ge, gt, le, lt, ne } from '../../std/boolean.ts';
import { $gpuCallable } from '../../shared/symbols.ts';
import type { GPUCallable } from '../../types.ts';
import { argumentType } from '../../core/function/callArguments.ts';
import type { Generator } from './generator.ts';
import { isBox, notPorted, undefinedBox, type Value } from './value.ts';

// Work package `gen-expr`. Ported: identifiers (locals and externals), numeric and boolean
// literals, member access on structs and vectors, arithmetic and comparison operators.

export function identifier(g: Generator, id: string): Value {
  const scope = g.ctx.fn;
  const bound = scope?.lookup(id);
  if (bound !== undefined) {
    return bound;
  }
  const externals = scope?.externals;
  if (externals && id in externals) {
    return g.ctx.valueOf(externals[id]);
  }
  if (id === 'undefined') {
    return undefinedBox;
  }
  return notPorted('gen-expr', `identifier '${id}' (JavaScript globals)`);
}

export function numericLiteral(_g: Generator, node: tinyest.Num): ir.LiteralNode {
  const text = node[1];
  const isInt = /^0[xXbBoO]/.test(text) || !/[.eE]/.test(text);
  if (isInt) {
    const big = BigInt(text);
    const value =
      big >= BigInt(Number.MIN_SAFE_INTEGER) && big <= BigInt(Number.MAX_SAFE_INTEGER)
        ? Number(big)
        : big;
    return [ir.literalKind, ir.abstractInt, value];
  }
  return [ir.literalKind, ir.abstractFloat, Number.parseFloat(text)];
}

export function booleanLiteral(_g: Generator, value: boolean): ir.LiteralNode {
  return [ir.literalKind, ir.bool, value];
}

export function stringLiteral(_g: Generator, _node: tinyest.Str): Value {
  return notPorted('gen-expr', 'string literals');
}

export function nullLiteral(_g: Generator, _node: tinyest.Null): Value {
  return notPorted('gen-expr', 'null');
}

const binaryOperators: Partial<Record<tinyest.BinaryOperator, GPUCallable>> = {
  '+': add,
  '-': sub,
  '*': mul,
  '/': div,
  '%': mod,
  '==': eq,
  '===': eq,
  '!=': ne,
  '!==': ne,
  '<': lt,
  '<=': le,
  '>': gt,
  '>=': ge,
};

/**
 * Operators are std functions, so they go through the typed-call choke point like any call.
 * The std functions' lowerings build the binary node.
 */
export function binary(g: Generator, node: tinyest.BinaryExpression): Value {
  const op = binaryOperators[node[2]];
  if (!op) {
    return notPorted('gen-expr', `binary operator '${node[2]}'`);
  }
  const lhs = g.expression(node[1]);
  const rhs = g.expression(node[3]);
  return op[$gpuCallable](g.ctx, [lhs, rhs]);
}

export function logical(_g: Generator, node: tinyest.LogicalExpression): Value {
  return notPorted('gen-expr', `logical operator '${node[2]}'`);
}

export function unary(_g: Generator, node: tinyest.UnaryExpression): Value {
  return notPorted('gen-expr', `unary operator '${node[1]}'`);
}

export function member(g: Generator, node: tinyest.MemberAccess): Value {
  const target = g.expression(node[1]);
  const prop = typeof node[2] === 'string' ? node[2] : node[2][1];
  if (isBox(target)) {
    // A property of a JavaScript value, e.g. `layout.$` or `Particle.pos`
    return g.ctx.valueOf((target.value as Record<string, unknown>)?.[prop]);
  }
  let type = argumentType(g.ctx, target);
  if (typing.isPtr(type)) {
    type = typing.derefType(type);
  }
  const struct = typing.structOf(type);
  if (struct) {
    const memberType = typing.memberType(struct, prop);
    if (memberType === undefined) {
      throw new WgslTypeError(`'${prop}' is not a member of struct ${struct[1] ?? '<unnamed>'}`);
    }
    return [ir.memberKind, memberType, target, prop];
  }
  if (typing.isVector(type) && typing.isValidSwizzle(prop)) {
    return [ir.swizzleKind, typing.swizzleType(type, prop.length), target, prop];
  }
  return notPorted('gen-expr', `access '.${prop}' on this type (arrays, matrices, functions)`);
}

export function index(_g: Generator, _node: tinyest.IndexAccess): Value {
  return notPorted('gen-expr', 'index access');
}

export function arrayLiteral(_g: Generator, _node: tinyest.ArrayExpression): Value {
  return notPorted('gen-expr', 'array literals');
}

export function objectLiteral(_g: Generator, _node: tinyest.ObjectExpression): Value {
  return notPorted('gen-expr', 'object literals');
}

export function conditional(_g: Generator, _node: tinyest.ConditionalExpression): Value {
  return notPorted('gen-expr', 'conditional expressions');
}
