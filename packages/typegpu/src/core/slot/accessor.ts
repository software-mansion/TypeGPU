import { type AnyData, isData } from '../../data/dataTypes.ts';
import { schemaCallWrapper } from '../../data/schemaCallWrapper.ts';
import { originOf } from '../../tgsl/gen/facts.ts';
import { callShellless } from '../../tgsl/gen/functions.ts';
import { initializer } from '../../tgsl/gen/resources.ts';
import { box, isBox, type Value } from '../../tgsl/gen/value.ts';
import { typeName } from '../../tgsl/gen/typeName.ts';
import { isAbstract, matchesAccessor } from '../../wgsir/typing.ts';
import { literalKind } from '../../wgsir/index.ts';
import { arrayOf } from '../../data/array.ts';
import {
  type AnyWgslData,
  type BaseData,
  isWgslArray,
  isVecInstance,
  isMatInstance,
} from '../../data/wgslTypes.ts';
import { getResolutionCtx } from '../../execMode.ts';
import { makeDereferenceable } from '../../tgsl/makeDereferenceable.ts';
import { makeResolvable } from '../../tgsl/makeResolvable.ts';
import { getName, setName } from '../../shared/meta.ts';
import type { InferGPU } from '../../shared/repr.ts';
import {
  $getNameForward,
  $gpuCallable,
  $gpuValueOf,
  $internal,
  $resolve,
  $soul,
} from '../../shared/symbols.ts';
import type { UnwrapRuntimeConstructor } from '../../tgpuBindGroupLayout.ts';
import {
  getOwnSnippet,
  isGPUCallable,
  NormalState,
  type ResolutionCtx,
  type SelfResolvable,
} from '../../types.ts';
import { getGpuValueRecursively } from '../valueProxyUtils.ts';
import { slot } from './slot.ts';
import type { TgpuAccessor, TgpuAccessorSoul, TgpuMutableAccessor, TgpuSlot } from './slotTypes.ts';

// ----------
// Public API
// ----------

export function accessor<T extends AnyData>(
  schema: T,
  defaultValue?: TgpuAccessor.In<NoInfer<T>>,
): TgpuAccessor<UnwrapRuntimeConstructor<T>>;
export function accessor<T extends (count: number) => AnyData>(
  schema: T,
  defaultValue?: TgpuAccessor.In<NoInfer<T>>,
): TgpuAccessor<UnwrapRuntimeConstructor<T>>;
/*#__NO_SIDE_EFFECTS__*/
export function accessor<T extends AnyData | ((count: number) => AnyData)>(
  schemaOrConstructor: T,
  defaultValue?: TgpuAccessor.In<NoInfer<T>>,
): TgpuAccessor<UnwrapRuntimeConstructor<T>> {
  return new TgpuAccessorImpl(schemaOrConstructor, defaultValue) as unknown as TgpuAccessor<
    UnwrapRuntimeConstructor<T>
  >;
}

export function mutableAccessor<T extends AnyData>(
  schema: T,
  defaultValue?: TgpuMutableAccessor.In<NoInfer<T>>,
): TgpuMutableAccessor<UnwrapRuntimeConstructor<T>>;
export function mutableAccessor<T extends (count: number) => AnyData>(
  schema: T,
  defaultValue?: TgpuMutableAccessor.In<NoInfer<T>>,
): TgpuMutableAccessor<UnwrapRuntimeConstructor<T>>;
/*#__NO_SIDE_EFFECTS__*/
export function mutableAccessor<T extends AnyData | ((count: number) => AnyData)>(
  schemaOrConstructor: T,
  defaultValue?: TgpuMutableAccessor.In<NoInfer<T>>,
): TgpuMutableAccessor<UnwrapRuntimeConstructor<T>> {
  return new TgpuMutableAccessorImpl(
    schemaOrConstructor,
    defaultValue as TgpuMutableAccessor.In<BaseData>,
  ) as unknown as TgpuMutableAccessor<UnwrapRuntimeConstructor<T>>;
}

// --------------
// Implementation
// --------------

/**
 * Accessors typed with a runtime-sized array schema (e.g. `d.arrayOf(d.f32)`) accept
 * any array of that element type. If the provided JS value has a concrete length, we
 * use a statically-sized schema so that the generated code can take advantage of it.
 */
function concretizeSchema(accessorSchema: BaseData, value: unknown): BaseData {
  if (isWgslArray(accessorSchema) && accessorSchema.elementCount === 0 && Array.isArray(value)) {
    if (value.length === 0) {
      throw new Error(
        `Cannot use empty array as an accessor value. Empty arrays aren't representable in shader code.`,
      );
    }
    return arrayOf(accessorSchema.elementType as AnyWgslData, value.length);
  }
  return accessorSchema;
}

/**
 * Origins of values that can be assigned to (or are handles, like storage textures).
 * Accessors can only refer to module-scope resources, so function-scope origins
 * ('function', 'local-def') are never provided to them.
 */
const mutableOrigins = new Set(['mutable', 'workgroup', 'private', 'handle']);

function accessorValue(ctx: ResolutionCtx, accessor: AccessorBase<BaseData, unknown>): Value {
  const value = providedValue(ctx, accessor);
  const mutable = accessor.resourceType === 'mutable-accessor';
  const description = `${mutable ? 'mutable accessor' : 'accessor'} '${getName(accessor) ?? '<unnamed>'}'`;
  const origin = isBox(value) ? 'constant' : originOf(ctx.fn, value);
  if (mutable && !mutableOrigins.has(origin)) {
    throw new Error(
      `Values provided to ${description} must be mutable (e.g. mutable buffers, private or workgroup variables), got a value with origin '${origin}'. Use tgpu.accessor for read-only access.`,
    );
  }
  if (!isBox(value) && !matchesAccessor(ctx.resolveType(accessor.schema), value[1])) {
    throw new Error(
      `Value of type '${typeName(value[1])}' does not match the schema of ${description}: '${String(accessor.schema)}'.`,
    );
  }
  return value;
}

function providedValue(ctx: ResolutionCtx, accessor: AccessorBase<BaseData, unknown>): Value {
  let value: unknown = ctx.unwrap(accessor.slot);
  // A callback, including a comptime callback, can itself return a callback or a resource.
  while (true) {
    value = getGpuValueRecursively(value);
    const own = getOwnSnippet(value);
    if (own !== undefined) return ctx.toNode(own);
    if (isGPUCallable(value)) {
      const result = value[$gpuCallable](ctx, []);
      if (isBox(result)) {
        value = result.value;
        continue;
      }
      if (result[0] !== literalKind || !isAbstract(result[1])) return result;
      value = result[2];
      break;
    }
    if (typeof value !== 'function') break;
    const call = callShellless(ctx.gen, value as () => unknown, []);
    if (call) return call;
    value = value();
  }

  ctx.pushMode(new NormalState());
  try {
    const schema = concretizeSchema(accessor.schema, value);
    const known = schemaCallWrapper(schema, value);
    // Keep typed components available to subsequent property access and folding.
    if (isVecInstance(known) || isMatInstance(known)) return box(known);
    return initializer(ctx, ctx.resolveType(schema), known);
  } finally {
    ctx.popMode('normal');
  }
}

abstract class AccessorBase<
  T extends BaseData,
  TValue extends TgpuAccessor.In<T> | TgpuMutableAccessor.In<T>,
> {
  readonly [$getNameForward]: unknown;
  readonly [$soul]: TgpuAccessorSoul<T, TValue>;
  readonly slot: TgpuSlot<TValue>;

  abstract readonly resourceType: string;

  // prototype properties
  declare [$internal]: true;
  declare [$resolve]: SelfResolvable[typeof $resolve];
  declare readonly [$gpuValueOf]: InferGPU<T>;
  abstract readonly $: InferGPU<T>;

  static {
    AccessorBase.prototype[$internal] = true;

    makeResolvable(AccessorBase.prototype, {
      asString() {
        return `${this.resourceType}:${getName(this) ?? '<unnamed>'}`;
      },
      resolve(ctx) {
        const value = accessorValue(ctx, this);
        return isBox(value) ? initializer(ctx, ctx.resolveType(this.schema), value.value) : value;
      },
    });
  }

  constructor(
    type: 'accessor' | 'mutable-accessor',
    schemaOrConstructor: T | ((count: number) => T),
    defaultValue: TValue | undefined = undefined,
  ) {
    this[$soul] = {
      type,
      schema: isData(schemaOrConstructor)
        ? schemaOrConstructor
        : (schemaOrConstructor as (count: number) => T)(0),
      defaultValue,
      label: undefined,
    };

    // NOTE: in certain setups, unplugin can run on package typegpu, so we have to avoid auto-naming triggering here
    this.slot = (() => slot(defaultValue))();
    this[$getNameForward] = this.slot;
  }

  get schema(): T {
    return this[$soul].schema;
  }

  get defaultValue(): TValue | undefined {
    return this[$soul].defaultValue;
  }

  $name(label: string) {
    setName(this, label);

    // Passing the name down to the default callback, if it has no name yet
    if (
      this.defaultValue &&
      typeof this.defaultValue === 'function' &&
      !getName(this.defaultValue)
    ) {
      setName(this.defaultValue as object, label);
    }

    return this;
  }
}

export class TgpuAccessorImpl<T extends BaseData>
  extends AccessorBase<T, TgpuAccessor.In<T>>
  implements TgpuAccessor<T>
{
  // prototype properties
  declare resourceType: 'accessor';
  declare readonly $: InferGPU<T>;

  static {
    TgpuAccessorImpl.prototype.resourceType = 'accessor';

    makeDereferenceable(TgpuAccessorImpl.prototype, {
      codegenMode: {
        getBaseSnippet() {
          return accessorValue(getResolutionCtx() as ResolutionCtx, this);
        },
      },
      normalMode: {
        get() {
          throw new Error(
            '`tgpu.accessor` relies on GPU resources and cannot be accessed outside of a compute dispatch or draw call. Use `tgpu.slot` for non-WGSL values instead.',
          );
        },
      },
    });
  }

  constructor(
    schemaOrConstructor: T | ((count: number) => T),
    defaultValue: TgpuAccessor.In<T> | undefined = undefined,
  ) {
    super('accessor', schemaOrConstructor, defaultValue);
  }
}

export class TgpuMutableAccessorImpl<T extends BaseData>
  extends AccessorBase<T, TgpuMutableAccessor.In<T>>
  implements TgpuMutableAccessor<T>
{
  // prototype properties
  declare resourceType: 'mutable-accessor';
  declare $: InferGPU<T>;

  static {
    TgpuMutableAccessorImpl.prototype.resourceType = 'mutable-accessor';

    makeDereferenceable(TgpuMutableAccessorImpl.prototype, {
      codegenMode: {
        getBaseSnippet() {
          return accessorValue(getResolutionCtx() as ResolutionCtx, this);
        },
      },
      normalMode: {
        get() {
          throw new Error(
            '`tgpu.mutableAccessor` relies on GPU resources and cannot be accessed outside of a compute dispatch or draw call. Use `tgpu.slot` for non-WGSL values instead.',
          );
        },
      },
    });
  }

  constructor(
    schemaOrConstructor: T | ((count: number) => T),
    defaultValue: TgpuMutableAccessor.In<T> | undefined = undefined,
  ) {
    super('mutable-accessor', schemaOrConstructor, defaultValue);
  }
}
