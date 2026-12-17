import { type MapValueToSnippet, snip, type Snippet } from '../../data/snippet.ts';
import { setName } from '../../shared/meta.ts';
import { $gpuCallable, $gpuCallableStrictSignature } from '../../shared/symbols.ts';
import { concretize } from '../../tgsl/generationHelpers.ts';
import {
  asComptime,
  type DualFn,
  type GPUCallableStrictSignature,
  type ResolutionCtx,
} from '../../types.ts';
import type { BaseData } from '../../data/wgslTypes.ts';
import {
  argumentTypes,
  convertArguments,
  type MapValueToDataType,
  tryFold,
} from './callArguments.ts';
import type { AnyFn } from './fnTypes.ts';

interface DualImplOptions<T extends AnyFn> {
  readonly name: string | undefined;
  readonly normalImpl: T | string;
  /** A WGSL builtin, or a lowering for calls that need more than a name. */
  readonly codegenImpl:
    | string
    | ((
        ctx: ResolutionCtx,
        args: MapValueToSnippet<Parameters<T>>,
        returnType: BaseData,
      ) => string);
  readonly signature:
    | GPUCallableStrictSignature
    | ((...inArgTypes: MapValueToDataType<Parameters<T>>) => GPUCallableStrictSignature);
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
   * - `sin(x)`, `abs(x)` -> `false` - these are purely value-producing; the
   *   call itself has no observable effect beyond the returned value.
   *
   * When `false`, the result inherits side-effects from its arguments: it
   * only has `possibleSideEffects: true` if at least one argument does.
   */
  readonly sideEffects: boolean;
}

export class MissingCpuImplError extends Error {
  constructor(message: string | undefined) {
    super(message);
    this.name = this.constructor.name;
  }
}

/*#__NO_SIDE_EFFECTS__*/
export function dualImpl<T extends AnyFn>(options: DualImplOptions<T>): DualFn<T> {
  // Some schemas expose signature through a getter to break initialization cycles.
  const { name, normalImpl, codegenImpl, sideEffects } = options;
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
  impl[$gpuCallable] = (ctx, args) => {
    const { signature } = options;
    const { argTypes, returnType } =
      typeof signature === 'function'
        ? signature(...argumentTypes<Parameters<T>>(args))
        : signature;
    const converted = convertArguments<Parameters<T>>(
      ctx,
      args,
      argTypes,
      !options.ignoreImplicitCastWarning,
    );

    if (!options.noComptime && typeof normalImpl === 'function') {
      const known = converted.map(asComptime);
      try {
        const folded = tryFold(ctx, known, normalImpl, returnType, sideEffects);
        if (folded) {
          return folded;
        }
      } catch (e) {
        // A partial CPU implementation can decline a particular overload.
        if (!(e instanceof MissingCpuImplError)) {
          throw e;
        }
      }
    }

    const possibleSideEffects = sideEffects || args.some((a) => a.possibleSideEffects);

    const concreteReturnType = concretize(returnType);
    return snip(
      typeof codegenImpl === 'string'
        ? emitBuiltin(ctx, codegenImpl, converted, concreteReturnType)
        : codegenImpl(ctx, converted, concreteReturnType),
      concreteReturnType,
      // Functions give up ownership of their return value
      /* origin */ 'runtime',
      possibleSideEffects,
    );
  };

  return impl;
}

/** The result type and converted arguments come from the same overload. */
export function emitBuiltin(
  ctx: ResolutionCtx,
  name: string,
  args: readonly Snippet[],
  _returnType: BaseData,
  templateParams: readonly Snippet[] = [],
): string {
  return ctx.gen.emitCall(name, templateParams, args);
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
