import type { BaseData } from '../../data/wgslTypes.ts';
import { setName } from '../../shared/meta.ts';
import { $gpuCallable } from '../../shared/symbols.ts';
import type { DualFn } from '../../types.ts';
import { typeName } from '../../tgsl/gen/typeName.ts';
import { WgslTypeError } from '../../errors.ts';
import { constructKind } from '../../wgsir/index.ts';
import { castConstructorSignature, isScalar } from '../../wgsir/typing.ts';
import { callTyped } from './callArguments.ts';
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
  impl[$gpuCallable] = (ctx, args) => {
    const type = ctx.resolveType(options.schema());
    return callTyped(
      ctx,
      {
        name,
        signature: (...types) => {
          const [arg] = types;
          if (isScalar(type) && types.length === 1 && arg !== undefined && !isScalar(arg)) {
            throw new WgslTypeError(
              `Unsupported data types: ${typeName(arg)}. Supported types are: bool, u32, i32, f32, f16.`,
            );
          }
          return castConstructorSignature(type, types);
        },
        lower: constructKind,
        cpu: normalImpl,
        ignoreImplicitCastWarning: true,
        sideEffects: false,
      },
      args,
    );
  };
  return impl;
}
