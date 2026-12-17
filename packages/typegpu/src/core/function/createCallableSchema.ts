import type { BaseData } from '../../data/wgslTypes.ts';
import { setName } from '../../shared/meta.ts';
import { $gpuCallable } from '../../shared/symbols.ts';
import type { DualFn } from '../../types.ts';
import type { AnyFn } from './fnTypes.ts';

export function callableSchema<T extends AnyFn>(options: {
  readonly name: string;
  readonly schema: () => BaseData;
  readonly normalImpl: T;
}): DualFn<T> {
  const { name, normalImpl } = options;
  const impl = normalImpl as DualFn<T>;
  setName(impl, name);
  impl.toString = () => name;
  // A descriptor the generator runs (`tgsl/gen/schemaCalls.ts`)
  impl[$gpuCallable] = (ctx, args) =>
    ctx.gen.callSchema(ctx, name, options.schema(), normalImpl, args);
  return impl;
}
