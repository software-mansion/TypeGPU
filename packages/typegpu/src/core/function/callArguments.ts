import { type MapValueToSnippet, snip, type Snippet } from '../../data/snippet.ts';
import { type BaseData, isPtr } from '../../data/wgslTypes.ts';
import { tryConvertSnippet } from '../../tgsl/conversion.ts';
import { asComptime, NormalState, type ResolutionCtx } from '../../types.ts';
import type { AnyFn } from './fnTypes.ts';

export type MapValueToDataType<T> = { [K in keyof T]: BaseData };

export function argumentTypes<T extends unknown[]>(args: MapValueToSnippet<T>) {
  return args.map(({ dataType }) =>
    isPtr(dataType) && dataType.implicit ? dataType.inner : dataType,
  ) as MapValueToDataType<T>;
}

export function convertArguments<T extends unknown[]>(
  ctx: ResolutionCtx,
  args: MapValueToSnippet<T>,
  argTypes: (BaseData | BaseData[])[],
  warn: boolean,
): MapValueToSnippet<T> {
  return args.map((s, idx) => {
    const argType = argTypes[idx];
    if (!argType) {
      throw new Error('Function called with invalid arguments');
    }
    return tryConvertSnippet(ctx, s, argType, warn);
  }) as MapValueToSnippet<T>;
}

export function tryFold(
  ctx: ResolutionCtx,
  args: readonly Snippet[],
  cpu: AnyFn,
  returnType: BaseData,
  sideEffects: boolean,
) {
  const known = args.map(asComptime);
  if (!known.every((arg) => arg !== undefined)) {
    return undefined;
  }
  ctx.pushMode(new NormalState());
  try {
    return snip(
      cpu(...(known.map((arg) => arg.value) as never[])),
      returnType,
      'constant',
      sideEffects,
    );
  } finally {
    ctx.popMode('normal');
  }
}
