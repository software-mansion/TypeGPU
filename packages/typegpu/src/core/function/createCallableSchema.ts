import { type MapValueToSnippet, noSideEffects, type ResolvedSnippet } from '../../data/snippet.ts';
import type { BaseData } from '../../data/wgslTypes.ts';
import { setName } from '../../shared/meta.ts';
import { $gpuCallable } from '../../shared/symbols.ts';
import { asComptime, type DualFn, type ResolutionCtx } from '../../types.ts';
import {
  argumentTypes,
  convertArguments,
  type MapValueToDataType,
  tryFold,
} from './callArguments.ts';
import type { AnyFn } from './fnTypes.ts';

interface CallableSchemaOptions<T extends AnyFn> {
  readonly name: string;
  readonly schema: () => BaseData;
  readonly normalImpl: T;
  readonly codegenImpl?: (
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
    const argTypes = options.argTypes(...argumentTypes<Parameters<T>>(args));
    const converted = convertArguments<Parameters<T>>(ctx, args, argTypes, false);
    const schema = options.schema();
    const result =
      tryFold(ctx, converted.map(asComptime), options.normalImpl, schema, /* sideEffects */ true) ??
      (options.codegenImpl
        ? options.codegenImpl(ctx, converted)
        : ctx.gen.typeInstantiation(schema, converted));

    if (!args.some((a) => a.possibleSideEffects)) {
      return noSideEffects(result);
    }
    return result;
  };

  return impl;
}
