import type * as tinyest from 'tinyest';
import { copyOf, isCopy } from '../../tgsl/gen/copy.ts';
import { typeName } from '../../tgsl/gen/typeName.ts';
import * as ir from '../../wgsir/index.ts';
import * as typing from '../../wgsir/typing.ts';
import { roundToF16 } from '../../data/halfBits.ts';
import { DEV } from '../../shared/env.ts';
import { logger } from '../../tgpuLogger.ts';
import { WgslTypeError } from '../../errors.ts';
import { $comptimeValueOf } from '../../shared/symbols.ts';
import type { ResolutionCtx, WithComptimeValue } from '../../types.ts';
import { IMPLICIT_PTR } from '../../tgsl/gen/facts.ts';
import { checkNumber, isBox, type Value } from '../../tgsl/gen/value.ts';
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
const unknownOperand: ir.ExprNode = [ir.literalKind, ir.unknownType as never, 0];

export function callTyped(ctx: ResolutionCtx, callee: TypedCallee, args: readonly Value[]): Value {
  const { arity, lower, name = 'Function' } = callee;
  const construct = lower === ir.constructKind;
  if (arity !== undefined) {
    const min = typeof arity === 'number' ? arity : arity[0];
    const max = typeof arity === 'number' ? arity : arity[1];
    if (args.length < min || args.length > max) {
      if (!DEV) throw new WgslTypeError(`${name} called with the wrong number of arguments`);
      const expected =
        min === max ? min : max === Infinity ? `at least ${min}` : `${min} to ${max}`;
      throw new WgslTypeError(
        `${name} expects ${expected} argument${min === 1 && (max === 1 || max === Infinity) ? '' : 's'}, got ${args.length}.`,
      );
    }
  }
  if (callee.sideEffects && typeof lower === 'string') {
    ctx.fn?.effectfulBuiltins.add(lower);
  }

  // A string has no shader representation. The signature names it as an unknown argument.
  const converted = args.map((arg) =>
    DEV && isBox(arg) && typeof arg.value === 'string' ? unknownOperand : ctx.toNode(arg),
  );
  // Families are reached through the generator, so a call with its own signature doesn't carry them
  const signature =
    typeof callee.signature === 'string'
      ? ctx.gen.signatureFamilies[callee.signature]
      : callee.signature;
  let { argTypes, returnType } =
    typeof signature === 'function' ? signature(...operandTypes(ctx, converted)) : signature;
  if (DEV) {
    const unknown = converted.indexOf(unknownOperand);
    if (unknown !== -1) ctx.toNode(args[unknown] as Value);
  }

  for (let i = 0; i < converted.length; ++i) {
    const target = argTypes[i];
    if (target === undefined) {
      throw new WgslTypeError(`${name} called with too many arguments`);
    }
    const node = converted[i] as ir.ExprNode;
    // A buffer parameter views the same memory. This is a layout check, not a pointer cast.
    if (
      typing.isPtr(target) &&
      typing.isPtr(node[1]) &&
      ctx.gen.bufferViewAccepts(node[1], target)
    ) {
      continue;
    }
    if (
      node[1] === ir.abstractInt &&
      !construct &&
      typeof signature === 'function' &&
      inferredFromPeer(ctx, node, target, converted, i)
    ) {
      continue;
    }
    converted[i] = convertNode(ctx, node, target, !callee.ignoreImplicitCastWarning, construct);
  }

  const folded = foldOnCpu(ctx, callee, args, converted, returnType);
  if (folded !== undefined) return folded;

  if (construct) {
    const first = converted[0];
    const literal = first && checkMaterialization(first, returnType);
    if (literal) return convertNode(ctx, literal, returnType, false);
    // A copy of the same type needs no WGSL conversion. The binding owns the copy.
    if (converted.length === 1 && first?.[1] === returnType) {
      return copyOf(ctx, first);
    }
    return [ir.constructKind, returnType, converted];
  }
  // A local const used to give a peer literal its default concrete type. The literal
  // fixes the overload in WGSL. Two names alone still compute at abstract precision.
  if (typing.isAbstract(returnType) || returnType === ir.bool) {
    let literal = false;
    let expression = false;
    let integers = converted.length > 0;
    for (const arg of converted) {
      if (arg[1] !== ir.abstractInt) integers = false;
      if (!typing.isAbstract(arg[1])) continue;
      if (arg[0] === ir.literalKind) literal = true;
      else expression = true;
    }
    if (literal && expression) {
      for (let i = 0; i < converted.length; ++i) {
        const arg = converted[i] as ir.ExprNode;
        const target = typing.concretize(argTypes[i] as ir.TypeNode);
        if (arg[0] === ir.literalKind || checkMaterialization(arg, target)) {
          converted[i] = convertNode(ctx, arg, target);
        }
      }
      returnType = typing.concretize(returnType);
    } else if (returnType === ir.abstractFloat && integers) {
      // A floating-point overload on integer names needs a float operand (notably for /).
      converted[0] = convertNode(ctx, converted[0] as ir.ExprNode, ir.f32, false, true);
      returnType = ir.f32;
    }
  }
  return typeof lower === 'string'
    ? [ir.builtinCallKind, returnType, lower, converted]
    : lower(ctx, converted, returnType);
}

/** WGSL supplies the conversion without changing either operand's node type. */
function inferredFromPeer(
  ctx: ResolutionCtx,
  node: ir.ExprNode,
  target: ir.TypeNode,
  args: readonly ir.ExprNode[],
  index: number,
): boolean {
  if (node[0] === ir.literalKind) {
    // A runtime shift defaults its abstract left operand to i32. Its peer can
    // stay unsuffixed too, provided it needs no wrapping conversion.
    const peer = args.length === 2 ? args[1 - index] : undefined;
    return (
      target === ir.i32 &&
      peer?.[0] === ir.binaryKind &&
      peer[1] === ir.i32 &&
      (peer[2] === '<<' || peer[2] === '>>') &&
      peer[3][1] === ir.abstractInt &&
      !checkMaterialization(node, target)
    );
  }
  // An omitted parameter has the conversion of a supplied argument.
  if (node[0] === ir.constKind && ctx.fn?.recordedOrigin(node) === 'argument') return false;
  return (
    typing.isFloatScalar(target) &&
    // The operand itself is abstractInt and cannot match a floating target.
    args.some((peer) => typing.componentOf(peer[1]) === target) &&
    !checkMaterialization(node, target)
  );
}

/** The type an argument is matched with: an implicit pointer counts as its pointee. */
export function argumentType(ctx: ResolutionCtx, node: ir.ExprNode): ir.TypeNode {
  const type = node[1];
  if (typing.isPtr(type) && ctx.fn && ctx.fn.flags(node) & IMPLICIT_PTR) {
    return type[2];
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
    return { value: literalValue(value) };
  }
  return undefined;
}

/** A value known at generation time that no WGSL type fits (`'abc'`, `Math.sin`, `undefined`) */
export function isUntyped(value: Value): boolean {
  if (!isBox(value) || isCopy(value)) {
    return false;
  }
  const known = knownValue(value);
  return (
    known === undefined ||
    (typeof known.value !== 'number' &&
      typeof known.value !== 'boolean' &&
      (typeof known.value !== 'object' || known.value === null))
  );
}

// An f32 literal can retain its original double. Round it when it is read as a value.
function literalValue(node: ir.LiteralNode): number | boolean {
  if (node[1] === ir.f32 || node[1] === ir.f16) return castLiteral(node[2], node[1]);
  return typeof node[2] === 'bigint' ? Number(node[2]) : node[2];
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
  let promoted: ir.LiteralNode | undefined;
  for (let i = 0; i < args.length; i++) {
    const node = converted[i] as ir.ExprNode;
    const arg = args[i] as Value;
    if (node[0] === ir.literalKind) {
      if (typeof node[2] === 'bigint') return undefined;
      if (node[1] === ir.f32 && !isBox(arg) && typing.isAbstract(arg[1])) promoted = node;
      known.push(literalValue(node));
    } else if (isBox(arg) && node[0] === ir.constructKind) {
      const k = knownValue(arg);
      if (!k) return undefined;
      known.push(k.value);
    } else {
      return undefined;
    }
  }
  ctx.pushMode('normal');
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
    if (returnType === ir.f32 && promoted) {
      // Preserve an unchanged literal (1 * 0.001), or the double produced by the
      // fold (1f / 3). The suffix and literalValue both apply the final rounding.
      const value = Object.is(result, literalValue(promoted)) ? promoted[2] : result;
      return [ir.literalKind, ir.f32, value];
    }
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

// Reject float overflow before emitting the literal or relying on a peer conversion.
// WGSL cannot materialize an out-of-range AbstractInt, even inside u32(...).
// Keep the expression when it fits. Otherwise send its exact value through the
// same conversion (and warning) as a literal at this destination.
function checkMaterialization(node: ir.ExprNode, target: ir.TypeNode): ir.LiteralNode | undefined {
  if (node[1] !== ir.abstractInt && node[1] !== ir.abstractFloat) return;
  const init = node[0] === ir.constKind || node[0] === ir.globalConstKind ? node[3] : node;
  const value = init[0] === ir.literalKind ? init[2] : typing.constantInt(init);
  if (value === undefined) return;
  if (node[1] === ir.abstractInt && (target === ir.i32 || target === ir.u32)) {
    if (castLiteral(value, target) !== value) return [ir.literalKind, ir.abstractInt, value];
  } else {
    checkNumber(Number(value), target);
  }
}

// A named negative integer used to select signed arithmetic with a u32 peer.
// Wrapping the operand instead changes comparisons, min/max and remainder.
// Literals still take the peer type, and names alone stay abstract.
export function operandTypes(ctx: ResolutionCtx, nodes: readonly ir.ExprNode[]): ir.TypeNode[] {
  const types = nodes.map((node) => argumentType(ctx, node));
  if (types.includes(ir.u32)) {
    nodes.forEach((node, i) => {
      if (node[0] !== ir.literalKind && checkMaterialization(node, ir.u32)) types[i] = ir.i32;
    });
  }
  return types;
}

export function defaultInitializer(ctx: ResolutionCtx, node: ir.ExprNode): ir.ExprNode {
  const literal = checkMaterialization(node, typing.concretize(node[1]));
  return literal ? convertNode(ctx, literal, ir.i32) : node;
}

export function diagnosticType(type: ir.TypeNode): string {
  if (!DEV) return typeName(type);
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
  if (node[0] !== ir.literalKind || typing.isFloatScalar(target)) {
    node = checkMaterialization(node, target) ?? node;
  }
  const action = typing.actionOf(conv);
  if (action === typing.ACTION_REF) {
    // A local whose address is taken has to be a `var`.
    ctx.fn?.markWritten(node);
    return [ir.unaryKind, target, '&', node];
  }
  if (action === typing.ACTION_NONE) {
    if (node[0] === ir.literalKind) {
      return [ir.literalKind, target, typeof node[2] === 'bigint' ? Number(node[2]) : node[2]];
    }
    // WGSL accepts abstract floats directly. Integer names used as floats
    // may still need a conversion, e.g. before a rotation uses sin.
    if (src !== ir.abstractInt || typing.isAbstract(target)) return node;
  } else if (action === typing.ACTION_ABSTRACT_CAST || action === typing.ACTION_CAST) {
    target = typing.castTarget(target);
    if (typing.isStruct(src) && typing.isStruct(target)) return castStruct(ctx, node, src, target);
    if (DEV && warn && action === typing.ACTION_CAST) {
      warnConversions(ctx, [node], target, [source]);
    }
    if (node[0] === ir.literalKind) {
      const value = castLiteral(typeof node[2] === 'bigint' ? node[2] : literalValue(node), target);
      if (DEV && warn && action === typing.ACTION_ABSTRACT_CAST && value !== node[2]) {
        logger.warn(
          'implicit-conversion',
          `Implicit abstract conversion from ${node[2]}: abstractInt to ${typeName(target)} changes the value to ${value}. Use an explicit conversion if this behavior is intended.`,
        );
      }
      return [ir.literalKind, target, value];
    }
    // WGSL converts an abstract constant expression by itself.
    if (!explicit && action === typing.ACTION_ABSTRACT_CAST) return node;
  } else if (action === typing.ACTION_DEREF) {
    return [ir.unaryKind, typing.derefType(src), '*', node];
  } else {
    throw new Error(`Unknown conversion action ${action}`);
  }
  return [ir.constructKind, target, [node]];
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
  checkNumber(n, to);
  if (to === ir.i32) return n | 0;
  if (to === ir.u32)
    return Number.isInteger(n) ? n >>> 0 : Math.max(0, Math.min(0xffffffff, Math.trunc(n)));
  if (to === ir.f16) return roundToF16(n);
  return Math.fround(n);
}
