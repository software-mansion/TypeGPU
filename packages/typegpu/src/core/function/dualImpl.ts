import { setName } from '../../shared/meta.ts';
import { $gpuCallable, $gpuCallableStrictSignature } from '../../shared/symbols.ts';
import type { DualFn } from '../../types.ts';
import type * as ir from '../../wgsir/index.ts';
import type { Signature } from '../../wgsir/typing.ts';
import {
  callTyped,
  type Lowering,
  MissingCpuImplError,
  type TypedCallee,
} from './callArguments.ts';
import type { AnyFn } from './fnTypes.ts';
import { notPorted } from '../../tgsl/gen/value.ts';

export { MissingCpuImplError };

interface DualImplOptions<T extends AnyFn> {
  readonly name: string | undefined;
  readonly normalImpl: T | string;
  /** A WGSL builtin, or a lowering that builds the node from the converted arguments. */
  readonly codegenImpl: string | Lowering;
  /** The overload for the argument types, on type nodes (`wgsir/typing.ts` has the families). */
  readonly signature: Signature | ((...argTypes: ir.TypeNode[]) => Signature);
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
      return typeof options.signature !== 'function' ? options.signature : undefined;
    },
  });

  // Some signatures are getters on `options`, read on every call to break initialization cycles
  const callee: TypedCallee = {
    name,
    get signature() {
      return options.signature;
    },
    lower: options.codegenImpl,
    cpu: typeof normalImpl === 'function' ? normalImpl : undefined,
    noComptime: options.noComptime,
    sideEffects: options.sideEffects,
  };
  impl[$gpuCallable] = (ctx, args) => callTyped(ctx, callee, args);

  return impl;
}

/*#__NO_SIDE_EFFECTS__*/
export function builtin<T extends AnyFn>(
  name: string,
  signature: DualImplOptions<T>['signature'],
  normalImpl: T | string,
  sideEffects = false,
): DualFn<T> {
  return dualImpl<T>({ name, signature, normalImpl, sideEffects, codegenImpl: name });
}

/** @deprecated A builtin call is `[builtinCallKind, type, name, args]`, built by `callTyped`. */
export function emitBuiltin(..._args: unknown[]): never {
  return notPorted('std', 'emitBuiltin (lowerings return nodes)');
}
