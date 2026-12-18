import type * as tinyest from 'tinyest';
import { NodeTypeCatalog as NODE } from 'tinyest';
import * as ir from '../../wgsir/index.ts';
import * as typing from '../../wgsir/typing.ts';
import { convertNode, knownValue } from '../../core/function/callArguments.ts';
import { isComptimeFn } from '../../core/function/comptime.ts';
import { type AnyFn, isGenericFn } from '../../core/function/fnTypes.ts';
import { refCall } from './ref.ts';
import { ResolutionError, WgslTypeError } from '../../errors.ts';
import { getName } from '../../shared/meta.ts';
import {
  $comptimeValueOf,
  $gpuCallable,
  $gpuCallableStrictSignature,
  isMarkedInternal,
} from '../../shared/symbols.ts';
import { stringifyNode } from '../../shared/diagnosticSource.ts';
import { isGPUCallable, type ResolutionCtx, runtimeOnly } from '../../types.ts';
import { BoundOperator } from '../accessProp.ts';
import { mathToStd, supportedLogOps } from '../jsPolyfills.ts';
import { $notInShader, $writesArgument } from './hooks.ts';
import type { Generator } from './generator.ts';
import { DEV } from '../../shared/env.ts';
import { box, isBox, noteSource, type Value, withCallSources } from './value.ts';
import { callShellless } from './functions.ts';
import { constructKnown } from './construct.ts';
import { isCopy, ownNode } from './copy.ts';
import { arrayLiteral, isArrayExpression } from './expressions.ts';
import { isWgslArray, isWgslStruct } from '../../data/wgslTypes.ts';

// Work package `gen-expr`: calls of every kind of callee. Std functions, operators, schemas
// (constructors) and TypeGPU functions are `GPUCallable`, and the typed ones go through the
// choke point in `core/function/callArguments.ts`.

/** The name an expression like `a`, `a.b` or `a[i]` is rooted in, as written */
export function rootIdentifier(node: tinyest.Expression): string | undefined {
  let object = node;
  while (
    Array.isArray(object) &&
    (object[0] === NODE.memberAccess || object[0] === NODE.indexAccess)
  ) {
    object = object[1] as tinyest.Expression;
  }
  if (typeof object === 'string') {
    return object;
  }
  return Array.isArray(object) && object[0] === NODE.identifier ? (object[1] as string) : undefined;
}

/** `d.ref(x)` and `tgpu.unroll(x)` need `x` to stay in memory, so its local is written to */
function markMutated(g: Generator, node: tinyest.Expression | undefined): void {
  const id = node === undefined ? undefined : rootIdentifier(node);
  const bound = id === undefined ? undefined : g.ctx.fn?.lookup(id);
  if (bound !== undefined && !isBox(bound) && ir.isValueDecl(bound)) {
    g.ctx.fn?.markMutated(bound);
  }
}

/**
 * The arguments of a call. A callee whose signature doesn't depend on the arguments tells them
 * what type is expected (struct and array literals need it).
 */
function callArguments(g: Generator, callee: unknown, node: tinyest.Call): Value[] {
  const argNodes = node[2];
  if (isComptimeFn(callee)) {
    return g.ordered(argNodes, (arg) => comptimeArgument(g, arg));
  }
  const strict = isGPUCallable(callee) ? callee[$gpuCallableStrictSignature] : undefined;
  if (!strict) {
    return g.ordered(argNodes, (arg) => {
      const value = g.expression(arg);
      if (DEV) noteSource(value, arg);
      return value;
    });
  }
  const ctx = g.ctx;
  const schema = isWgslArray(callee) || isWgslStruct(callee);
  return g.ordered(argNodes, (arg, i) => {
    const argType = strict.argTypes[i];
    if (argType === undefined) {
      const length = strict.argTypes.length;
      throw new WgslTypeError(
        `Call '${stringifyNode(node)}' is invalid, the function expected at most ${length} argument${length === 1 ? '' : 's'}`,
      );
    }
    return g.withExpectedType(argType, () => {
      const value =
        isWgslArray(callee) && isArrayExpression(arg)
          ? arrayLiteral(g, arg, true)
          : g.expression(arg);
      if (typing.isPtr(argType) && (isCopy(value) || (!isBox(value) && !typing.isPtr(value[1])))) {
        // A value passed for a pointer is referenced implicitly, by `d.ref`'s rules
        return refCall(ctx, [ownNode(g, value)]);
      }
      const known = knownAsArgument(ctx, value, argType);
      if (DEV) noteSource(known, arg);
      // A struct or array schema converts its argument (a cast between structs), and an error in
      // that conversion is the caller's
      return schema && !isBox(known) ? convertNode(ctx, known, argType, true, false, arg) : known;
    });
  });
}

/**
 * An argument of a comptime function. An array literal whose elements are all known at
 * generation time is passed as a plain JavaScript array, nested ones too, and never becomes a
 * shader array: its elements need no common type. A runtime-known argument is replaced by its
 * source text, which the comptime function rejects.
 */
function comptimeArgument(g: Generator, node: tinyest.Expression): Value {
  const value = isArrayExpression(node) ? knownArray(g, node) : g.expression(node);
  return value !== undefined && knownValue(value) !== undefined
    ? value
    : box(new RuntimeArgument(node));
}

function knownArray(g: Generator, node: tinyest.ArrayExpression): Value | undefined {
  const known: unknown[] = [];
  for (const element of node[1]) {
    const k = knownValue(comptimeArgument(g, element));
    if (k === undefined) {
      return undefined;
    }
    known.push(k.value);
  }
  return box(known);
}

/** A runtime-known argument of a comptime function, described by its source text */
class RuntimeArgument {
  readonly [$comptimeValueOf] = runtimeOnly;
  readonly #node: tinyest.Expression;

  constructor(node: tinyest.Expression) {
    this.#node = node;
  }

  toString(): string {
    return stringifyNode(this.#node);
  }
}

/**
 * A plain JavaScript object or array passed where a struct or an array is expected is given that
 * type here: the callee converts arguments later, without knowing what was expected.
 */
function knownAsArgument(ctx: ResolutionCtx, value: Value, type: ir.TypeNode): Value {
  if (!isBox(value) || !(typing.structOf(type) || typing.isArray(type))) {
    return value;
  }
  const known = value.value;
  const plain =
    Array.isArray(known) ||
    (typeof known === 'object' &&
      known !== null &&
      Object.getPrototypeOf(known) === Object.prototype);
  return (plain && constructKnown(ctx, known, type)) || value;
}

export function call(g: Generator, node: tinyest.Call, calleeValue = g.expression(node[1])): Value {
  if (!isBox(calleeValue)) {
    throw new WgslTypeError(`'${stringifyNode(node[1])}' is not a function and cannot be called`);
  }
  const callee = mathToStd.get(calleeValue.value as AnyFn) ?? calleeValue.value;
  if ((callee as { [$writesArgument]?: true } | null | undefined)?.[$writesArgument]) {
    markMutated(g, node[2][0]);
  }
  if (callee instanceof BoundOperator) {
    const receiver: [Value] = [callee.lhs];
    const args = g.after(receiver, () => callArguments(g, callee, node));
    const bound = receiver[0] === callee.lhs ? callee : new BoundOperator(callee.key, receiver[0]);
    return callValue(g, bound, args, node);
  }
  const args = callArguments(g, callee, node);
  return callValue(g, callee, args, node);
}

/** Calls a JavaScript value known at generation time with generated arguments */
export function callValue(
  g: Generator,
  callee: unknown,
  args: readonly Value[],
  node?: tinyest.Call,
): Value {
  const ctx = g.ctx;

  if ((supportedLogOps() as readonly unknown[]).includes(callee)) {
    return ctx.generateLog(callee as never, args);
  }

  // `tgpu.const` says why it can't be called here
  const refusal = (callee as { [$notInShader]?: string } | null | undefined)?.[$notInShader];
  if (refusal) {
    throw new Error(refusal);
  }

  if (isGPUCallable(callee)) {
    try {
      return DEV && node
        ? withCallSources(ctx.fn, args, node[2], () => callee[$gpuCallable](ctx, args))
        : callee[$gpuCallable](ctx, args);
    } catch (err) {
      if (err instanceof ResolutionError) {
        throw err;
      }
      throw new ResolutionError(err, [{ toString: () => `fn:${getName(callee)}` }]);
    }
  }

  if (typeof callee === 'function' && (!isMarkedInternal(callee) || isGenericFn(callee))) {
    const result = callShellless(g, callee as AnyFn, args, node?.[2]);
    if (result !== undefined) {
      return result;
    }
  }

  // Words the error for Math and console methods, production reports any function the same way
  if (DEV) {
    const maybeMathMethod = Object.getOwnPropertyNames(Math).find(
      (prop) => Math[prop as keyof typeof Math] === callee,
    );
    if (maybeMathMethod) {
      throw new Error(
        `Unsupported Math functionality 'Math.${maybeMathMethod}()'. Use an std alternative, or implement the function manually.`,
      );
    }

    const maybeConsoleMethod = Object.getOwnPropertyNames(console).find(
      (prop) => console[prop as keyof typeof console] === callee,
    );
    if (maybeConsoleMethod) {
      throw new Error(`Unsupported console functionality 'console.${maybeConsoleMethod}()'.`);
    }
  }

  throw new Error(
    `Function '${getName(callee) ?? (node ? stringifyNode(node[1]) : String(callee))}' is not marked with the 'use gpu' directive and cannot be used in a shader`,
  );
}

/** A value converted to `type`. Conversion rules live in the choke point (`convertNode`). */
export function convert(
  g: Generator,
  value: Value,
  type: ir.TypeNode,
  source: tinyest.Expression,
): ir.ExprNode {
  if (isBox(value) && value.value === null) {
    throw new WgslTypeError(`'null' is not resolvable. 'null' is only allowed in comptime checks.`);
  }
  return convertNode(g.ctx, g.ctx.toNode(value), type, true, false, source);
}
