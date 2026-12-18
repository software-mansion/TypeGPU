import { DEV } from '../../shared/env.ts';
import type { BaseData } from '../../data/wgslTypes.ts';
import { WgslTypeError } from '../../errors.ts';
import * as ir from '../../wgsir/index.ts';
import { schemaSignature, isScalar } from '../../wgsir/typing.ts';
import { callTyped, knownValue } from '../../core/function/callArguments.ts';
import type { AnyFn } from '../../core/function/fnTypes.ts';
import type { ResolutionCtx } from '../../types.ts';
import { typeName } from './typeName.ts';
import { isBox, type Value } from './value.ts';

// Callable schemas and comptime functions are descriptors: the generator runs them here, so a
// data-only import does not carry the typed-call path.

/** A call of a scalar, vector or matrix schema (`d.vec3f(...)`) */
export function callSchema(
  ctx: ResolutionCtx,
  name: string,
  schema: BaseData,
  cpu: AnyFn,
  args: readonly Value[],
): Value {
  const type = ctx.resolveType(schema);
  return callTyped(
    ctx,
    {
      name,
      signature: (...types) => {
        const [arg] = types;
        if (isScalar(type) && types.length === 1 && arg !== undefined && !isScalar(arg)) {
          throw new WgslTypeError(
            `Unsupported data types: ${typeName(arg)}.${DEV ? ' Supported types are: bool, u32, i32, f32, f16.' : ''}`,
          );
        }
        return schemaSignature(type, types);
      },
      lower: ir.constructKind,
      cpu,
      ignoreImplicitCastWarning: true,
      sideEffects: false,
    },
    args,
  );
}

/** A call of a `comptime` function: every argument has to be known */
export function callComptime(ctx: ResolutionCtx, func: AnyFn, args: readonly Value[]): Value {
  const known = args.map((arg) => knownValue(arg));
  if (!known.every((k) => k !== undefined)) {
    throw new WgslTypeError(
      DEV
        ? `Called comptime function with runtime-known values: ${args
            .filter((_, idx) => known[idx] === undefined)
            .map((arg) => `'${describeValue(arg)}'`)
            .join(', ')}`
        : 'Called comptime function with runtime-known values.',
    );
  }

  ctx.pushMode('normal');
  try {
    return ctx.valueOf(func.apply(undefined, known.map((k) => k.value) as never[]));
  } finally {
    ctx.popMode();
  }
}

/** A value for an error message: the hint of a declaration, or its kind */
function describeValue(value: Value): string {
  if (isBox(value)) {
    return String(value.value);
  }
  const hint = ir.isValueDecl(value) ? value[2] : undefined;
  return hint ?? `<${typeName(value[1])} expression>`;
}
