import { setName } from '../../shared/meta.ts';
import { $gpuCallable, $gpuCallableStrictSignature } from '../../shared/symbols.ts';
import type { DualFn } from '../../types.ts';
import * as ir from '../../wgsir/index.ts';
import type { Signature } from '../../wgsir/typing.ts';
import type { Arity, Lowering, TypedCallee } from './callArguments.ts';
import type { AnyFn } from './fnTypes.ts';
import type { SignatureFamily } from './signatureFamilies.ts';

/** Thrown by a CPU implementation that declines a particular overload. */
export class MissingCpuImplError extends Error {
  constructor(message: string | undefined) {
    super(message);
    this.name = this.constructor.name;
  }
}

interface DualImplOptions<T extends AnyFn> {
  readonly name: string | undefined;
  readonly normalImpl: T | string;
  readonly arity?: Arity | undefined;
  /** A WGSL builtin, or a lowering that builds the node from the converted arguments. */
  readonly codegenImpl: string | Lowering;
  /**
   * The overload for the argument types, on type nodes (`wgsir/typing.ts` has the families), or
   * the key of a family the generator looks up (`signatureFamilies.ts`).
   */
  readonly signature: Signature | ((...argTypes: ir.TypeNode[]) => Signature) | SignatureFamily;
  /**
   * Whether the function should skip trying to execute the "normal" implementation if
   * all arguments are known at compile time.
   * @default false
   */
  readonly noComptime?: boolean | undefined;
  readonly ignoreImplicitCastWarning?: boolean | undefined;
  /**
   * Whether calling this function is a side-effect in itself, irrespective of
   * its arguments. Examples:
   *
   * - `discard` -> `true` - it discards the fragment.
   * - `workgroupBarrier()` -> `true` - the barrier synchronizes threads.
   * - `sin(x)`, `abs(x)` -> `false` - these are purely value-producing.
   */
  readonly sideEffects: boolean;
}

/*#__NO_SIDE_EFFECTS__*/
export function dualImpl<T extends AnyFn>(options: DualImplOptions<T>): DualFn<T> {
  const { name, normalImpl } = options;
  const impl = ((...args: Parameters<T>) => {
    if (typeof normalImpl === 'string') {
      throw new MissingCpuImplError(normalImpl);
    }
    return normalImpl(...args);
  }) as DualFn<T>;

  if (name) {
    setName(impl, name);
  }
  impl.toString = () => name ?? '<unknown>';
  Object.defineProperty(impl, $gpuCallableStrictSignature, {
    get() {
      return typeof options.signature === 'object' ? options.signature : undefined;
    },
  });

  // Some signatures are getters on `options`, read on every call to break initialization cycles
  const callee: TypedCallee = {
    name,
    get signature() {
      return options.signature;
    },
    arity: options.arity,
    lower: options.codegenImpl,
    cpu: typeof normalImpl === 'function' ? normalImpl : undefined,
    noComptime: options.noComptime,
    ignoreImplicitCastWarning: options.ignoreImplicitCastWarning,
    sideEffects: options.sideEffects,
  };
  // A descriptor the generator runs: the typed-call path stays out of data-only bundles.
  impl[$gpuCallable] = (ctx, args) => ctx.gen.callTyped(ctx, callee, args);

  return impl;
}

/*#__NO_SIDE_EFFECTS__*/
export function binaryOperator<T extends AnyFn>(
  name: string,
  op: ir.BinaryOperator,
  signature: TypedCallee['signature'],
  normalImpl: T,
  ignoreImplicitCastWarning = false,
) {
  return dualImpl({
    name,
    arity: 2,
    signature,
    normalImpl,
    codegenImpl: (_ctx, [lhs, rhs], type) => [
      ir.binaryKind,
      type,
      op,
      lhs as ir.ExprNode,
      rhs as ir.ExprNode,
    ],
    ignoreImplicitCastWarning,
    sideEffects: false,
  });
}

/*#__NO_SIDE_EFFECTS__*/
export function builtin<T extends AnyFn>(
  name: string,
  signature: Signature | ((...argTypes: ir.TypeNode[]) => Signature),
  normalImpl: T | string,
  arity: Arity = typeof signature === 'function' ? 1 : signature.argTypes.length,
  sideEffects = false,
): DualFn<T> {
  return dualImpl<T>({ name, signature, arity, normalImpl, sideEffects, codegenImpl: name });
}
