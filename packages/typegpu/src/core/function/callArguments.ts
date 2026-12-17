import * as ir from '../../wgsir/index.ts';
import * as typing from '../../wgsir/typing.ts';
import { WgslTypeError } from '../../errors.ts';
import { $comptimeValueOf } from '../../shared/symbols.ts';
import { NormalState, type ResolutionCtx, type WithComptimeValue } from '../../types.ts';
import { effectfulBuiltins, IMPLICIT_PTR } from '../../tgsl/gen/facts.ts';
import { isBox, notPorted, type Value } from '../../tgsl/gen/value.ts';
import type { AnyFn } from './fnTypes.ts';

/** Builds the node of a call from arguments already converted to the overload's types. */
export type Lowering = (
  ctx: ResolutionCtx,
  args: readonly ir.ExprNode[],
  returnType: ir.TypeNode,
) => ir.ExprNode;

/** What the choke point needs to know about something callable with types. */
export interface TypedCallee {
  readonly name: string | undefined;
  readonly signature: typing.Signature | ((...argTypes: ir.TypeNode[]) => typing.Signature);
  /** A WGSL builtin name, or a lowering for calls that need more than a name */
  readonly lower: string | Lowering;
  /** The CPU implementation, used to fold calls whose arguments are all known */
  readonly cpu?: AnyFn | undefined;
  readonly noComptime?: boolean | undefined;
  /** Whether calling it is an effect in itself (`atomicAdd`, `workgroupBarrier`) */
  readonly sideEffects: boolean;
}

/** Thrown by a CPU implementation that declines a particular overload. */
export class MissingCpuImplError extends Error {
  constructor(message: string | undefined) {
    super(message);
    this.name = this.constructor.name;
  }
}

/**
 * The one place typed calls go through (decision 5): std functions, operators and constructors.
 * It chooses the overload, converts the arguments, folds on the CPU when every argument is
 * known, and builds the call node with its result type. No call site supplies a result type or
 * converts arguments on its own.
 */
export function callTyped(ctx: ResolutionCtx, callee: TypedCallee, args: readonly Value[]): Value {
  if (callee.sideEffects && typeof callee.lower === 'string') {
    effectfulBuiltins.add(callee.lower);
  }

  const nodes = args.map((arg) => ctx.toNode(arg));
  const argTypes = nodes.map((node) => argumentType(ctx, node));
  const { signature } = callee;
  const chosen = typeof signature === 'function' ? signature(...argTypes) : signature;

  if (!callee.noComptime && callee.cpu) {
    const folded = foldOnCpu(ctx, callee.cpu, args, chosen.returnType);
    if (folded !== undefined) {
      return folded;
    }
  }

  const converted = nodes.map((node, i) => {
    const target = chosen.argTypes[i];
    if (target === undefined) {
      throw new WgslTypeError(`${callee.name ?? 'Function'} called with too many arguments`);
    }
    return convertNode(ctx, node, target);
  });

  const returnType = typing.concretize(chosen.returnType);
  return typeof callee.lower === 'string'
    ? [ir.builtinCallKind, returnType, callee.lower, converted]
    : callee.lower(ctx, converted, returnType);
}

/** The type an argument is matched with: an implicit pointer counts as its pointee. */
export function argumentType(ctx: ResolutionCtx, node: ir.ExprNode): ir.TypeNode {
  const type = node[1];
  if (ctx.fn && ctx.fn.flags(node) & IMPLICIT_PTR && typing.isPtr(type)) {
    return typing.derefType(type);
  }
  return type;
}

/** The JavaScript value of a value known at generation time, `undefined` otherwise. */
export function knownValue(value: Value): { value: unknown } | undefined {
  if (isBox(value)) {
    const getter = (value.value as WithComptimeValue | undefined)?.[$comptimeValueOf];
    if (!getter) {
      return { value: value.value };
    }
    const result = getter.call(value.value);
    return result.comptime ? { value: result.value } : undefined;
  }
  if (value[0] === ir.literalKind) {
    const literal = value[2];
    return { value: typeof literal === 'bigint' ? Number(literal) : literal };
  }
  return undefined;
}

function foldOnCpu(
  ctx: ResolutionCtx,
  cpu: AnyFn,
  args: readonly Value[],
  returnType: ir.TypeNode,
): Value | undefined {
  const known: unknown[] = [];
  for (const arg of args) {
    const k = knownValue(arg);
    if (!k) {
      return undefined;
    }
    known.push(k.value);
  }
  ctx.pushMode(new NormalState());
  let result: unknown;
  try {
    result = cpu(...(known as never[]));
  } catch (e) {
    if (e instanceof MissingCpuImplError) {
      return undefined;
    }
    throw e;
  } finally {
    ctx.popMode('normal');
  }
  if (typeof result === 'number' || typeof result === 'boolean') {
    return [ir.literalKind, returnType, result];
  }
  return ctx.valueOf(result);
}

/**
 * `node` converted to `target` by WGSL's rules plus the implicit conversions TypeGPU inserts
 * (scalar casts, taking a reference, reading an implicit pointer). Abstract literals are retyped
 * in place of a cast. Throws when no conversion exists.
 */
export function convertNode(
  ctx: ResolutionCtx,
  node: ir.ExprNode,
  target: ir.TypeNode,
): ir.ExprNode {
  const src = node[1];
  if (src === target) {
    return node;
  }
  const implicitPtr = !!ctx.fn && (ctx.fn.flags(node) & IMPLICIT_PTR) !== 0;
  const conv = typing.conversion(src, target, true, implicitPtr);
  if (conv === typing.NO_CONVERSION) {
    if (typing.legacyTagCompatible(src, target)) {
      return node;
    }
    throw new WgslTypeError(
      `Cannot convert a value of type ${describeType(src)} to ${describeType(target)}`,
    );
  }
  switch (typing.actionOf(conv)) {
    case typing.ACTION_NONE:
      // An abstract literal takes the concrete type, so `1` prints as `1f` where a f32 is meant
      return node[0] === ir.literalKind ? [ir.literalKind, target, node[2]] : node;
    case typing.ACTION_ABSTRACT_CAST:
    case typing.ACTION_CAST: {
      const castTo = typing.castTarget(target);
      if (node[0] === ir.literalKind && typeof node[2] !== 'boolean') {
        return [ir.literalKind, castTo, castLiteral(node[2], castTo)];
      }
      return [ir.constructKind, castTo, [node]];
    }
    case typing.ACTION_DEREF:
      return [ir.unaryKind, typing.derefType(src), '*', node];
    case typing.ACTION_REF:
      return [ir.unaryKind, target, '&', node];
    default:
      throw new Error(`Unknown conversion action ${typing.actionOf(conv)}`);
  }
}

function castLiteral(value: number | bigint, to: ir.TypeNode): number {
  const n = Number(value);
  if (to === ir.i32) return n | 0;
  if (to === ir.u32) return n >>> 0;
  return n;
}

function describeType(t: ir.TypeNode): string {
  return typeof t === 'number' ? `#${t}` : `[${t[0]}, ...]`;
}

// Entry points of the string generator that `createCallableSchema.ts` and std still import.
// They stay so that the package links; the `std` package replaces their callers with `callTyped`.

/** @deprecated Replaced by `callTyped`. */
export function argumentTypes(_args: unknown): never {
  return notPorted('std', 'argumentTypes (use callTyped)');
}

/** @deprecated Replaced by `callTyped`. */
export function convertArguments(..._args: unknown[]): never {
  return notPorted('std', 'convertArguments (use callTyped)');
}

/** @deprecated Replaced by `callTyped`. */
export function tryFold(..._args: unknown[]): never {
  return notPorted('std', 'tryFold (use callTyped)');
}
