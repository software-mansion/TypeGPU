import type { BaseData } from '../../data/wgslTypes.ts';
import { setName } from '../../shared/meta.ts';
import { $gpuCallable } from '../../shared/symbols.ts';
import type { DualFn } from '../../types.ts';
import { constructKind } from '../../wgsir/index.ts';
import { constructorSignature } from '../../wgsir/typing.ts';
import { callTyped, type Lowering } from './callArguments.ts';
import type { AnyFn } from './fnTypes.ts';

const construct: Lowering = (_ctx, args, type) => [constructKind, type, args];

export function callableSchema<T extends AnyFn>(options: {
  readonly name: string;
  readonly schema: () => BaseData;
  readonly normalImpl: T;
}): DualFn<T> {
  const { name, normalImpl } = options;
  const impl = normalImpl as DualFn<T>;
  setName(impl, name);
  impl.toString = () => name;
  impl[$gpuCallable] = (ctx, args) => {
    const type = ctx.resolveType(options.schema());
    return callTyped(
      ctx,
      {
        name,
        signature: (...types) => constructorSignature(type, types),
        lower: construct,
        cpu: normalImpl,
        ignoreImplicitCastWarning: true,
        sideEffects: false,
      },
      args,
    );
  };
  return impl;
}
