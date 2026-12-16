import { type MapValueToSnippet, rsnip, snip } from '../../data/snippet.ts';
import { setName } from '../../shared/meta.ts';
import { $gpuCallable, $gpuCallableStrictSignature } from '../../shared/symbols.ts';
import { tryConvertSnippet } from '../../tgsl/conversion.ts';
import { concretize } from '../../tgsl/generationHelpers.ts';
import { builtinCall } from '../../tgsl/irBuilders.ts';
import { asComptime, type DualFn, NormalState, type ResolutionCtx } from '../../types.ts';
import { type BaseData, isPtr } from '../../data/wgslTypes.ts';
import type * as wgsir from '../../wgsir/index.ts';

type MapValueToDataType<T> = { [K in keyof T]: BaseData };
type AnyFn = (...args: never[]) => unknown;

interface DualImplOptions<T extends AnyFn> {
  readonly name: string | undefined;
  readonly normalImpl: T | string;
  /**
   * Builds the IR of a call made in shader code. The result can be any node that is valid in a
   * resolved snippet (usually an expression, or a statement for things like `discard`).
   *
   * A string is a shorthand for calling the WGSL builtin function of that name with every
   * argument that was passed (omitted optional arguments are skipped), e.g. `'sin'`.
   */
  readonly codegenImpl:
    | string
    | ((
        ctx: ResolutionCtx,
        args: MapValueToSnippet<Parameters<T>>,
        returnType: BaseData,
      ) => wgsir.Node);
  readonly signature:
    | {
        argTypes: (BaseData | BaseData[])[];
        returnType: BaseData;
      }
    | ((...inArgTypes: MapValueToDataType<Parameters<T>>) => {
        argTypes: (BaseData | BaseData[])[];
        returnType: BaseData;
      });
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
  const impl = ((...args: Parameters<T>) => {
    if (typeof options.normalImpl === 'string') {
      throw new MissingCpuImplError(options.normalImpl);
    }
    return options.normalImpl(...args);
  }) as DualFn<T>;

  if (options.name) {
    setName(impl, options.name);
  }
  impl.toString = () => options.name ?? '<unknown>';
  Object.defineProperty(impl, $gpuCallableStrictSignature, {
    get() {
      return typeof options.signature !== 'function' ? options.signature : undefined;
    },
  });
  impl[$gpuCallable] = (ctx, args) => {
    const { argTypes, returnType } =
      typeof options.signature === 'function'
        ? options.signature(
            ...(args.map((s) => {
              // Dereference implicit pointers
              if (isPtr(s.dataType) && s.dataType.implicit) {
                return s.dataType.inner;
              }
              return s.dataType;
            }) as MapValueToDataType<Parameters<T>>),
          )
        : options.signature;

    const converted = args.map((s, idx) => {
      const argType = argTypes[idx];
      if (!argType) {
        throw new Error('Function called with invalid arguments');
      }
      return tryConvertSnippet(ctx, s, argType, !options.ignoreImplicitCastWarning);
    }) as MapValueToSnippet<Parameters<T>>;

    if (!options.noComptime && typeof options.normalImpl === 'function') {
      const comptimeArgs = converted.map((s) => asComptime(s));
      if (comptimeArgs.every((s) => s !== undefined)) {
        ctx.pushMode(new NormalState());
        try {
          return snip(
            options.normalImpl(...(comptimeArgs.map((s) => s.value) as never[])),
            returnType,
            // Functions give up ownership of their return value
            /* origin */ 'constant',
            options.sideEffects,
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

    const possibleSideEffects = options.sideEffects || args.some((a) => a.possibleSideEffects);

    const concreteReturnType = concretize(returnType);
    const { codegenImpl } = options;
    return rsnip(
      typeof codegenImpl === 'string'
        ? builtinCall(ctx, codegenImpl, converted, concreteReturnType)
        : codegenImpl(ctx, converted, concreteReturnType),
      concreteReturnType,
      // Functions give up ownership of their return value
      /* origin */ 'runtime',
      possibleSideEffects,
    );
  };

  return impl;
}
