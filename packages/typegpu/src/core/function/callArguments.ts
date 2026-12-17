import type * as tinyest from 'tinyest';
import { copyOf } from '../../tgsl/gen/construct.ts';
import { typeName } from '../../tgsl/gen/typeName.ts';
import * as ir from '../../wgsir/index.ts';
import * as typing from '../../wgsir/typing.ts';
import { roundToF16 } from '../../data/halfBits.ts';
import { DEV } from '../../shared/env.ts';
import { logger } from '../../tgpuLogger.ts';
import { WgslTypeError } from '../../errors.ts';
import { $comptimeValueOf } from '../../shared/symbols.ts';
import { NormalState, type ResolutionCtx, type WithComptimeValue } from '../../types.ts';
import { IMPLICIT_PTR } from '../../tgsl/gen/facts.ts';
import { isBox, type Value } from '../../tgsl/gen/value.ts';
import type { AnyFn } from './fnTypes.ts';
import { MissingCpuImplError } from './dualImpl.ts';
import type { SignatureFamily } from './signatureFamilies.ts';

export { MissingCpuImplError };

/** Builds the node of a call from arguments already converted to the overload's types. */
export type Lowering = (
  ctx: ResolutionCtx,
  args: readonly ir.ExprNode[],
  returnType: ir.TypeNode,
) => Value;

export type Arity = number | readonly [min: number, max: number];

/** What the choke point needs to know about something callable with types. */
export interface TypedCallee {
  readonly name: string | undefined;
  /** Fixed or bounded number of arguments. Constructors validate their own overload shapes. */
  readonly arity?: Arity | undefined;
  /** An overload, a function choosing one, or the key of a family the generator holds */
  readonly signature:
    | typing.Signature
    | ((...argTypes: ir.TypeNode[]) => typing.Signature)
    | SignatureFamily;
  /** A WGSL builtin name, a constructor, or a lowering for calls that need more than a name */
  readonly lower: string | typeof ir.constructKind | Lowering;
  /** The CPU implementation, used to fold calls whose arguments are all known */
  readonly cpu?: AnyFn | undefined;
  readonly noComptime?: boolean | undefined;
  readonly ignoreImplicitCastWarning?: boolean | undefined;
  /** Whether calling it is an effect in itself (`atomicAdd`, `workgroupBarrier`) */
  readonly sideEffects: boolean;
}

/**
 * The one place typed calls go through (decision 5): std functions, operators and constructors.
 * It chooses the overload, converts the arguments, folds on the CPU when every argument is
 * known, and builds the call node with its result type. No call site supplies a result type or
 * converts arguments on its own.
 */
export function callTyped(ctx: ResolutionCtx, callee: TypedCallee, args: readonly Value[]): Value {
  const { arity } = callee;
  if (arity !== undefined) {
    const min = typeof arity === 'number' ? arity : arity[0];
    const max = typeof arity === 'number' ? arity : arity[1];
    if (args.length < min || args.length > max) {
      const expected =
        min === max ? min : max === Infinity ? `at least ${min}` : `${min} to ${max}`;
      throw new WgslTypeError(
        `${callee.name ?? 'Function'} expects ${expected} argument${min === 1 && (max === 1 || max === Infinity) ? '' : 's'}, got ${args.length}.`,
      );
    }
  }
  if (callee.sideEffects && typeof callee.lower === 'string') {
    ctx.fn?.effectfulBuiltins.add(callee.lower);
  }

  const converted = args.map((arg) => ctx.toNode(arg));
  // Families are reached through the generator, so a call with its own signature doesn't carry them
  const signature =
    typeof callee.signature === 'string'
      ? ctx.gen.signatureFamilies[callee.signature]
      : callee.signature;
  const chosen =
    typeof signature === 'function'
      ? signature(...converted.map((node) => argumentType(ctx, node)))
      : signature;

  for (let i = 0; i < converted.length; ++i) {
    const target = chosen.argTypes[i];
    if (target === undefined) {
      throw new WgslTypeError(`${callee.name ?? 'Function'} called with too many arguments`);
    }
    const node = converted[i] as ir.ExprNode;
    // A buffer parameter views the same memory. This is a layout check, not a pointer cast.
    if (
      typing.isPtr(target) &&
      typing.isPtr(node[1]) &&
      target[3] === node[1][3] &&
      ctx.gen.bufferViewAccepts(node[1], target)
    ) {
      continue;
    }
    converted[i] = convertNode(
      ctx,
      node,
      target,
      !callee.ignoreImplicitCastWarning,
      callee.lower === ir.constructKind,
    );
  }

  const folded = foldOnCpu(ctx, callee, args, converted, chosen.returnType);
  if (folded !== undefined) return folded;

  // An abstract frexp/modf result remains observable by typeOf until it is stored.
  const result = chosen.returnType;
  const returnType =
    typeof result === 'object' && result[0] === ir.intrinsicTypeKind
      ? result
      : typing.concretize(result);
  if (callee.lower === ir.constructKind) {
    const first = converted[0];
    // A copy of the same type needs no WGSL conversion. The binding owns the copy.
    if (converted.length === 1 && first && first[1] === returnType) {
      return copyOf(ctx, first);
    }
    return [ir.constructKind, returnType, converted];
  }
  // WGSL chooses the overload from the operands, never from the result's context.
  // Materialize the signature only after folding: JS-only abstract arithmetic stays abstract.
  if (typing.isAbstract(result)) {
    for (let i = 0; i < converted.length; ++i) {
      const target = chosen.argTypes[i] as ir.TypeNode;
      if (typing.isAbstract(target)) {
        converted[i] = convertNode(
          ctx,
          converted[i] as ir.ExprNode,
          typing.concretize(target),
          true,
          true,
        );
      }
    }
  }
  return typeof callee.lower === 'string'
    ? [ir.builtinCallKind, returnType, callee.lower, converted]
    : callee.lower(ctx, converted, returnType);
}

/** The type an argument is matched with: an implicit pointer counts as its pointee. */
export function argumentType(ctx: ResolutionCtx, node: ir.ExprNode): ir.TypeNode {
  const type = node[1];
  if (typing.isPtr(type) && ctx.fn && ctx.fn.flags(node) & IMPLICIT_PTR) {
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
  callee: TypedCallee,
  args: readonly Value[],
  converted: readonly ir.ExprNode[],
  returnType: ir.TypeNode,
): Value | undefined {
  if (callee.noComptime || !callee.cpu) return undefined;
  const known: unknown[] = [];
  for (let i = 0; i < args.length; i++) {
    const node = converted[i] as ir.ExprNode;
    const arg = args[i] as Value;
    if (node[0] === ir.literalKind) {
      if (typeof node[2] === 'bigint') return undefined;
      known.push(
        callee.lower !== ir.constructKind && (node[1] === ir.f32 || node[1] === ir.f16)
          ? castLiteral(node[2], node[1])
          : node[2],
      );
    } else if (isBox(arg) && node[0] === ir.constructKind) {
      const k = knownValue(arg);
      if (!k) return undefined;
      known.push(k.value);
    } else {
      return undefined;
    }
  }
  ctx.pushMode(new NormalState());
  let result: unknown;
  try {
    result = callee.cpu(...(known as never[]));
  } catch (e) {
    if (e instanceof MissingCpuImplError) {
      return undefined;
    }
    throw e;
  } finally {
    ctx.popMode('normal');
  }
  if (typeof result === 'number' || typeof result === 'boolean') {
    return [
      ir.literalKind,
      returnType,
      typing.isNumericScalar(returnType) && !typing.isAbstract(returnType)
        ? castLiteral(result, returnType)
        : result,
    ];
  }
  return ctx.valueOf(result);
}

// WGSL rejects out-of-range abstract integers even inside an explicit i32(...).
// At default materialization sites apply TypeGPU's integer conversion while the
// exact literal is available. Representable values can default in WGSL.
export function defaultInitializer(ctx: ResolutionCtx, node: ir.ExprNode): ir.ExprNode {
  if (node[1] !== ir.abstractInt) return node;
  const init = node[0] === ir.constKind || node[0] === ir.globalConstKind ? node[3] : node;
  return init[0] === ir.literalKind &&
    (Number(init[2]) < -2147483648 || Number(init[2]) > 2147483647)
    ? convertNode(ctx, init, ir.i32)
    : node;
}

export function diagnosticType(type: ir.TypeNode): string {
  if (typing.isStruct(type)) return `struct:${type[1] ?? '<unnamed>'}`;
  if (typing.isArray(type) && typeof type[2] === 'number') {
    return `arrayOf(${diagnosticType(type[1])}, ${type[2]})`;
  }
  return typeName(type);
}

export function warnConversions(
  ctx: ResolutionCtx,
  nodes: readonly ir.ExprNode[],
  target: ir.TypeNode,
  sources: readonly (tinyest.Expression | undefined)[],
): void {
  const values = nodes.map(
    (node, i) => `  ${ctx.gen.describe(node, sources[i])}: ${diagnosticType(node[1])}`,
  );
  logger.warn(
    'implicit-conversion',
    `Implicit conversions from [\n${values.join(',\n')}\n] to ${typeName(target)} are supported, but not recommended.\nConsider using explicit conversions instead.`,
  );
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
  warn = true,
  explicit = false,
  source?: tinyest.Expression,
): ir.ExprNode {
  const src = node[1];
  if (src === target) {
    return node;
  }
  if (typing.isPtr(src) && !typing.isPtr(target) && ctx.fn && ctx.fn.flags(node) & IMPLICIT_PTR) {
    return convertNode(ctx, [ir.unaryKind, src[2], '*', node], target, warn, explicit, source);
  }
  const conv = typing.conversion(src, target, true);
  if (conv === typing.NO_CONVERSION) {
    // A component vector in vec3f(xy, z) may itself need an explicit conversion.
    if (explicit && typing.isVector(src) && typing.isVector(target) && src[0] === target[0]) {
      return [ir.constructKind, target, [node]];
    }
    throw new WgslTypeError(
      `Cannot convert '${ctx.gen.describe(node, source)}' of type '${diagnosticType(src)}' to any of the target types: [${typeName(target)}]`,
    );
  }
  switch (typing.actionOf(conv)) {
    case typing.ACTION_NONE:
      if (node[0] === ir.literalKind) {
        const value = typeof node[2] === 'bigint' ? Number(node[2]) : node[2];
        return [ir.literalKind, target, value];
      }
      // A named abstract constant still selects abstract overloads in the lowered expression.
      // Materialize the chosen precision before a lowering uses it, e.g. sin(f32(angle)).
      return typing.isAbstract(src) && !typing.isAbstract(target)
        ? [ir.constructKind, target, [node]]
        : node;
    case typing.ACTION_ABSTRACT_CAST:
    case typing.ACTION_CAST: {
      const castTo = typing.castTarget(target);
      if (typing.isStruct(src) && typing.isStruct(castTo)) {
        return castStruct(ctx, node, src, castTo);
      }
      if (DEV && warn && typing.actionOf(conv) === typing.ACTION_CAST) {
        warnConversions(ctx, [node], castTo, [source]);
      }
      if (node[0] === ir.literalKind) {
        const value = castLiteral(node[2], castTo);
        if (
          DEV &&
          warn &&
          typing.actionOf(conv) === typing.ACTION_ABSTRACT_CAST &&
          value !== node[2]
        ) {
          logger.warn(
            'implicit-conversion',
            `Implicit abstract conversion from ${node[2]}: abstractInt to ${typeName(castTo)} changes the value to ${value}. Use an explicit conversion if this behavior is intended.`,
          );
        }
        return [ir.literalKind, castTo, value];
      }
      if (!explicit && typing.actionOf(conv) === typing.ACTION_ABSTRACT_CAST) {
        // An abstract expression is a constant expression, which WGSL converts by itself
        return node;
      }
      return [ir.constructKind, castTo, [node]];
    }
    case typing.ACTION_DEREF:
      return [ir.unaryKind, typing.derefType(src), '*', node];
    case typing.ACTION_REF:
      // A local whose address is taken has to be a `var`
      ctx.fn?.markWritten(node);
      return [ir.unaryKind, target, '&', node];
    default:
      throw new Error(`Unknown conversion action ${typing.actionOf(conv)}`);
  }
}

function castStruct(
  ctx: ResolutionCtx,
  node: ir.ExprNode,
  src: ir.StructTypeNode,
  to: ir.StructTypeNode,
): ir.ConstructNode {
  if (ctx.gen.mayHaveSideEffects(node)) {
    throw new WgslTypeError(
      `Cannot resolve struct cast from '${src[1]}' to '${to[1]}'. Store the value to a variable first, then cast it.`,
    );
  }
  const members = to[2].map(([key, target]) => {
    const type = typing.memberType(src, key);
    if (type === undefined) {
      throw new WgslTypeError(
        `Cannot auto-convert struct '${src[1]}' to '${to[1]}' because the property '${key}' is missing.`,
      );
    }
    return convertNode(ctx, [ir.memberKind, type, node, key], target);
  });
  return [ir.constructKind, to, members];
}

function castLiteral(value: number | boolean | bigint, to: ir.TypeNode): number | boolean {
  if (to === ir.bool) return Boolean(value);
  if (typeof value === 'bigint') {
    if (to === ir.i32) return Number(BigInt.asIntN(32, value));
    if (to === ir.u32) return Number(BigInt.asUintN(32, value));
  }
  const n = Number(value);
  if (to === ir.i32) return n | 0;
  if (to === ir.u32)
    return Number.isInteger(n) ? n >>> 0 : Math.max(0, Math.min(0xffffffff, Math.trunc(n)));
  if (to === ir.f16) return roundToF16(n);
  return Math.fround(n);
}
