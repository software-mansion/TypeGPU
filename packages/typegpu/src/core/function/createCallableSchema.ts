import {
  type MapValueToSnippet,
  noSideEffects,
  type ResolvedSnippet,
  snip,
  type Snippet,
} from '../../data/snippet.ts';
import type { BaseData } from '../../data/wgslTypes.ts';
import { setName } from '../../shared/meta.ts';
import { $gpuCallable } from '../../shared/symbols.ts';
import { tryConvertSnippet } from '../../tgsl/conversion.ts';
import { type DualFn, NormalState, type ResolutionCtx } from '../../types.ts';
import { anySideEffects, argDataTypes, comptimeValues } from './callArguments.ts';
import type { AnyFn } from './fnTypes.ts';

type MapValueToDataType<T> = { [K in keyof T]: BaseData };

interface CallableSchemaOptions<T extends AnyFn> {
  readonly name: string;
  readonly schema: () => BaseData;
  readonly normalImpl: T;
  readonly codegenImpl: (
    ctx: ResolutionCtx,
    args: MapValueToSnippet<Parameters<T>>,
  ) => ResolvedSnippet;
  readonly argTypes: (
    ...inArgTypes: MapValueToDataType<Parameters<T>>
  ) => (BaseData | BaseData[])[];
}

export function callableSchema<T extends AnyFn>(options: CallableSchemaOptions<T>): DualFn<T> {
  const impl = ((...args: Parameters<T>) => {
    return options.normalImpl(...args);
  }) as DualFn<T>;

  setName(impl, options.name);
  impl.toString = () => options.name;
  impl[$gpuCallable] = (ctx, args) => {
    const argTypes = options.argTypes(...(argDataTypes(args) as MapValueToDataType<Parameters<T>>));

    // oxlint-disable-next-line unicorn/no-new-array -- exact length up front, push over-allocates
    const converted = new Array<Snippet>(args.length);
    for (let i = 0; i < args.length; i++) {
      const argType = argTypes[i];
      if (!argType) {
        throw new Error('Function called with invalid arguments');
      }
      converted[i] = tryConvertSnippet(ctx, args[i] as Snippet, argType, false);
    }

    const possibleSideEffects = anySideEffects(args);
    const comptimeArgs = comptimeValues(converted);
    if (comptimeArgs) {
      ctx.pushMode(new NormalState());
      try {
        return snip(
          options.normalImpl(...(comptimeArgs as never[])),
          options.schema(),
          // Functions give up ownership of their return value
          /* origin */ 'constant',
          possibleSideEffects,
        );
      } finally {
        ctx.popMode('normal');
      }
    }

    const result = options.codegenImpl(ctx, converted as MapValueToSnippet<Parameters<T>>);
    return result.possibleSideEffects && !possibleSideEffects ? noSideEffects(result) : result;
  };

  return impl;
}
