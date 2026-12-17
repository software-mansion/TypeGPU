import { type MapValueToSnippet, snip, type Snippet } from '../../data/snippet.ts';
import { setName } from '../../shared/meta.ts';
import { $gpuCallable, $gpuCallableStrictSignature } from '../../shared/symbols.ts';
import { tryConvertSnippet } from '../../tgsl/conversion.ts';
import { concretize } from '../../tgsl/generationHelpers.ts';
import {
  asComptime,
  type DualFn,
  type GPUCallableStrictSignature,
  NormalState,
  type ResolutionCtx,
} from '../../types.ts';
import { type BaseData, isPtr } from '../../data/wgslTypes.ts';

type MapValueToDataType<T> = { [K in keyof T]: BaseData };
export type AnyFn = (...args: never[]) => unknown;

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
        ? signature(
            ...(args.map(({ dataType }) =>
              isPtr(dataType) && dataType.implicit ? dataType.inner : dataType,
            ) as MapValueToDataType<Parameters<T>>),
          )
        : signature;

    const converted = args.map((s, idx) => {
      const argType = argTypes[idx];
      if (!argType) {
        throw new Error('Function called with invalid arguments');
      }
      return tryConvertSnippet(ctx, s, argType, !options.ignoreImplicitCastWarning);
    }) as MapValueToSnippet<Parameters<T>>;

    if (!options.noComptime && typeof normalImpl === 'function') {
      const comptimeArgs = converted.map(asComptime);
      if (comptimeArgs.every((s) => s !== undefined)) {
        ctx.pushMode(new NormalState());
        try {
          return snip(
            normalImpl(...(comptimeArgs.map((s) => s.value) as never[])),
            returnType,
            // Functions give up ownership of their return value
            /* origin */ 'constant',
            sideEffects,
          );
        } catch (e) {
          // cpuImpl may in some cases be present but implemented only partially.
          // In that case, if the MissingCpuImplError is thrown, we fallback to codegenImpl.
          // If it is any other error, we just rethrow.
          if (!(e instanceof MissingCpuImplError)) {
            throw e;
          }
        } finally {
          ctx.popMode('normal');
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
