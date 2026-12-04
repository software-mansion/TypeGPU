import { type TgpuBuffer, type UniformFlag } from './core/buffer/buffer.ts';
import { isBufferRegion, type TgpuBufferRegion } from './core/buffer/bufferRegionTypes.ts';
import { isBuffer, isUsableAsStorage, isUsableAsUniform } from './types.ts';
import {
  isComparisonSampler,
  isSampler,
  type TgpuComparisonSampler,
  TgpuLaidOutSamplerImpl,
  type TgpuSampler,
} from './core/sampler/sampler.ts';
import {
  comparisonSampler as wgslComparisonSampler,
  sampler as wgslSampler,
} from './data/sampler.ts';
import { TgpuExternalTextureImpl } from './core/texture/externalTexture.ts';
import {
  isTexture,
  isTextureView,
  type PropsForSchema,
  TgpuLaidOutTextureViewImpl,
  type TgpuTexture,
  type TgpuTextureView,
} from './core/texture/texture.ts';
import {
  isUsableAsSampled,
  NotSampledError,
  type SampledFlag,
} from './core/texture/usageExtension.ts';
import {
  texture2d,
  type WgslExternalTexture,
  type WgslStorageTexture,
  type WgslTexture,
  type WgslTexture2d,
} from './data/texture.ts';
import type { TgpuRoot } from './core/root/rootTypes.ts';
import type { RestoreContext } from './serial/types.ts';
import type { BaseData, F32 } from './data/wgslTypes.ts';
import { invariant, NotUniformError } from './errors.ts';
import { NotStorageError, type StorageFlag } from './extension.ts';
import type { TgpuNamable } from './shared/meta.ts';
import { getName, setName } from './shared/meta.ts';
import type { InferGPU, MemIdentity } from './shared/repr.ts';
import type { WgslBuffer } from './data/buffer.ts';
import { safeStringify } from './shared/stringify.ts';
import type { TgpuDeviceOwningSoul, TgpuSoul } from './shared/soul.ts';
import { $gpuValueOf, $internal, $soul } from './shared/symbols.ts';
import type { NullableToOptional, Prettify } from './shared/utilityTypes.ts';
import type { ResolvableObject, ShaderStage } from './types.ts';
import type { Unwrapper } from './unwrapper.ts';
import type { WgslComparisonSampler, WgslSampler } from './data/sampler.ts';
import { TgpuLaidOutBufferImpl } from './core/buffer/laidOutBuffer.ts';
import {
  isMutableBinding,
  isReadonlyBinding,
  isUniformBinding,
  type BindableBuffer,
  type TgpuBufferBinding,
  type TgpuMutable,
  type TgpuReadonly,
  type TgpuUniform,
} from './core/buffer/bufferBinding.ts';

// ----------
// Public API
// ----------

export interface LayoutMembership {
  layout: TgpuBindGroupLayout;
  key: string;
  idx: number;
}

export type TgpuLayoutEntryBase = {
  /**
   * Limits this resource's visibility to specific shader stages.
   *
   * By default, each resource is visible to all shader stage types, but
   * depending on the underlying implementation, this may have performance implications.
   *
   * @default ['compute','fragment'] for mutable storage buffers and writable storage textures
   * @default ['compute','vertex','fragment'] for everything else
   */
  visibility?: ShaderStage[];
};

export type TgpuLayoutUniform = TgpuLayoutEntryBase & {
  uniform: BaseData;
};

export type TgpuLayoutStorage = TgpuLayoutEntryBase & {
  storage: BaseData | ((arrayLength: number) => BaseData);
  /** @default 'readonly' */
  access?: 'mutable' | 'readonly';
};

export type TgpuLayoutSampler = TgpuLayoutEntryBase & {
  sampler: 'filtering' | 'non-filtering';
};

export type TgpuLayoutComparisonSampler = TgpuLayoutEntryBase & {
  sampler: 'comparison';
};

export type TgpuLayoutTexture<TSchema extends WgslTexture = WgslTexture> = TgpuLayoutEntryBase & {
  texture: TSchema;
  sampleType?: GPUTextureSampleType;
};

export type TgpuLayoutStorageTexture<TSchema extends WgslStorageTexture = WgslStorageTexture> =
  TgpuLayoutEntryBase & {
    storageTexture: TSchema;
  };

export type TgpuLayoutExternalTexture = TgpuLayoutEntryBase & {
  externalTexture: WgslExternalTexture;
};

export type TgpuLayoutEntry =
  | TgpuLayoutUniform
  | TgpuLayoutStorage
  | TgpuLayoutSampler
  | TgpuLayoutComparisonSampler
  | TgpuLayoutTexture
  | TgpuLayoutStorageTexture
  | TgpuLayoutExternalTexture;

type UnwrapRuntimeConstructorInner<T extends BaseData | ((_: number) => BaseData)> = T extends (
  _: number,
) => BaseData
  ? ReturnType<T>
  : T;

export type UnwrapRuntimeConstructor<T extends BaseData | ((_: number) => BaseData)> =
  T extends unknown ? UnwrapRuntimeConstructorInner<T> : never;

export interface TgpuBindGroupLayoutSoul extends TgpuSoul<'bind-group-layout'> {
  readonly entries: Record<string, TgpuLayoutEntry | null>;
  index?: number | undefined;
}

/**
 * A residue soul: entries may hold runtime-local resources (texture views), so
 * the soul holds the layout and the created bind group instead of the recipe.
 * It is completed by `[$internal].materialize()`.
 */
export interface TgpuBindGroupSoul<
  Entries extends Record<string, TgpuLayoutEntry | null> = Record<string, TgpuLayoutEntry | null>,
> extends TgpuDeviceOwningSoul<'bind-group', GPUBindGroup> {
  readonly layout: TgpuBindGroupLayout<Entries>;
}

export interface TgpuBindGroupLayout<
  Entries extends Record<string, TgpuLayoutEntry | null> = Record<string, TgpuLayoutEntry | null>,
> extends TgpuNamable {
  readonly [$internal]: ResolvableObject[];
  readonly [$soul]: TgpuBindGroupLayoutSoul;
  readonly resourceType: 'bind-group-layout';
  readonly entries: Entries;
  readonly [$gpuValueOf]: {
    [K in keyof Entries]: InferLayoutEntry<Entries[K]>;
  };
  readonly $: {
    [K in keyof Entries]: InferLayoutEntry<Entries[K]>;
  };

  /**
   * An explicit numeric index assigned to this bind group layout. If undefined, a unique
   * index is assigned automatically during resolution. This can be changed with the
   * `.$idx()` method.
   */
  readonly index: number | undefined;

  /**
   * Associates this bind group layout with an explicit numeric index. When a call to this
   * method is omitted, a unique numeric index is assigned to it automatically.
   *
   * Used when generating WGSL code: `@group(${index}) @binding(...) ...;`
   */
  $idx(index?: number): this;

  /**
   * Creates a raw WebGPU resource based on the typed descriptor.
   * NOTE: This creates a new resource every time, better to use `root.unwrap(...)` instead.
   * @param unwrapper Used to unwrap any resources that this resource depends on.
   */
  unwrap(unwrapper: Unwrapper): GPUBindGroupLayout;
}

/**
 * The schema of buffers an entry takes. Entries of `d.buffer` take buffers of any schema,
 * since shaders view their bytes as any type.
 */
type BoundSchema<T extends BaseData> = T extends WgslBuffer ? BaseData : MemIdentity<T>;

export type LayoutEntryToInput<T extends TgpuLayoutEntry | null> =
  // Widest type
  TgpuLayoutEntry | null extends T
    ?
        | TgpuBuffer<BaseData>
        | TgpuBufferRegion<BaseData>
        | TgpuBufferBinding<BaseData>
        | GPUBuffer
        | TgpuSampler
        | GPUSampler
        | TgpuComparisonSampler
        | TgpuTexture
        | GPUTextureView
        | GPUExternalTexture
    : // Strict type-checking
      T extends TgpuLayoutUniform
      ?
          | (TgpuBuffer<BoundSchema<UnwrapRuntimeConstructor<T['uniform']>>> & UniformFlag)
          | (TgpuBufferRegion<BoundSchema<UnwrapRuntimeConstructor<T['uniform']>>> & UniformFlag)
          | TgpuUniform<
              BoundSchema<UnwrapRuntimeConstructor<T['uniform']>>,
              BindableBuffer<BoundSchema<UnwrapRuntimeConstructor<T['uniform']>>> & UniformFlag
            >
          | GPUBuffer
      : T extends TgpuLayoutStorage
        ?
            | (TgpuBuffer<BoundSchema<UnwrapRuntimeConstructor<T['storage']>>> & StorageFlag)
            | (TgpuBufferRegion<BoundSchema<UnwrapRuntimeConstructor<T['storage']>>> & StorageFlag)
            | (T extends { access: 'mutable' }
                ? TgpuMutable<
                    BoundSchema<UnwrapRuntimeConstructor<T['storage']>>,
                    BindableBuffer<BoundSchema<UnwrapRuntimeConstructor<T['storage']>>> &
                      StorageFlag
                  >
                : TgpuReadonly<
                    BoundSchema<UnwrapRuntimeConstructor<T['storage']>>,
                    BindableBuffer<BoundSchema<UnwrapRuntimeConstructor<T['storage']>>> &
                      StorageFlag
                  >)
            | GPUBuffer
        : T extends TgpuLayoutSampler
          ? TgpuSampler | GPUSampler
          : T extends TgpuLayoutComparisonSampler
            ? TgpuComparisonSampler | GPUSampler
            : T extends TgpuLayoutTexture
              ?
                  | GPUTextureView
                  | GPUTexture
                  | (SampledFlag & TgpuTexture<Prettify<PropsForSchema<T['texture']>>>)
                  | TgpuTextureView<WgslTexture>
              : T extends TgpuLayoutStorageTexture
                ?
                    | GPUTextureView
                    | GPUTexture
                    | (StorageFlag & TgpuTexture<Prettify<PropsForSchema<T['storageTexture']>>>)
                    | TgpuTextureView<WgslStorageTexture>
                : T extends TgpuLayoutExternalTexture
                  ?
                      | GPUExternalTexture
                      | GPUTextureView
                      | GPUTexture
                      | (SampledFlag &
                          TgpuTexture<{
                            size: readonly number[];
                            format: 'rgba8unorm' | 'bgra8unorm' | 'rgba16float';
                          }>)
                      | TgpuTextureView<WgslTexture2d<F32>>
                  : never;

export type InferLayoutEntry<T extends TgpuLayoutEntry | null> = T extends TgpuLayoutUniform
  ? InferGPU<T['uniform']>
  : T extends TgpuLayoutStorage
    ? InferGPU<UnwrapRuntimeConstructor<T['storage']>>
    : T extends TgpuLayoutSampler
      ? InferGPU<WgslSampler>
      : T extends TgpuLayoutComparisonSampler
        ? InferGPU<WgslComparisonSampler>
        : T extends TgpuLayoutTexture<infer TSchema>
          ? InferGPU<TSchema>
          : T extends TgpuLayoutStorageTexture<infer TSchema>
            ? InferGPU<TSchema>
            : T extends TgpuLayoutExternalTexture
              ? InferGPU<T['externalTexture']>
              : never;

export type ExtractBindGroupInputFromLayout<T extends Record<string, TgpuLayoutEntry | null>> =
  NullableToOptional<{ [K in keyof T]: LayoutEntryToInput<T[K]> }>;

export type TgpuBindGroup<
  Entries extends Record<string, TgpuLayoutEntry | null> = Record<string, TgpuLayoutEntry | null>,
> = {
  readonly [$internal]: { readonly materialize: () => GPUBindGroup };
  readonly [$soul]: TgpuBindGroupSoul<Entries>;
  readonly resourceType: 'bind-group';
  readonly layout: TgpuBindGroupLayout<Entries>;
  unwrap(unwrapper: Unwrapper): GPUBindGroup;
};

export function bindGroupLayout<Entries extends Record<string, TgpuLayoutEntry | null>>(
  entries: Entries,
): TgpuBindGroupLayout<Prettify<Entries>> {
  return new TgpuBindGroupLayoutImpl({ ...entries } as Prettify<Entries>);
}

export function INTERNAL_restoreBindGroupLayout(
  soul: TgpuBindGroupLayoutSoul,
): TgpuBindGroupLayout {
  return bindGroupLayout({ ...soul.entries }).$idx(soul.index);
}

export function INTERNAL_restoreBindGroup(
  soul: TgpuBindGroupSoul,
  ctx: RestoreContext,
): TgpuBindGroup {
  invariant(soul.raw, 'A bind group soul is only complete once materialized.');
  return new TgpuBindGroupImpl(ctx.getRoot(soul.device), soul.layout, {}, soul.raw);
}

export function isBindGroupLayout(value: unknown): value is TgpuBindGroupLayout {
  return !!value && (value as TgpuBindGroupLayout).resourceType === 'bind-group-layout';
}

export function isBindGroup(value: unknown): value is TgpuBindGroup {
  return !!value && (value as TgpuBindGroup).resourceType === 'bind-group';
}

/**
 * @category Errors
 */
export class MissingBindingError extends Error {
  constructor(groupLabel: string | undefined, key: string) {
    super(`Bind group '${groupLabel ?? '<unnamed>'}' is missing a required binding '${key}'`);

    // Set the prototype explicitly.
    Object.setPrototypeOf(this, MissingBindingError.prototype);
  }
}

// --------------
// Implementation
// --------------

const DEFAULT_MUTABLE_VISIBILITY: ShaderStage[] = ['compute', 'fragment'];
const DEFAULT_READONLY_VISIBILITY: ShaderStage[] = ['compute', 'vertex', 'fragment'];

export function visibilityOf(entry: TgpuLayoutEntry): ShaderStage[] {
  if (entry.visibility) {
    return entry.visibility;
  }
  const writable =
    ('storage' in entry && entry.access === 'mutable') ||
    ('storageTexture' in entry && entry.storageTexture.access !== 'read-only');
  return writable ? DEFAULT_MUTABLE_VISIBILITY : DEFAULT_READONLY_VISIBILITY;
}

class TgpuBindGroupLayoutImpl<
  Entries extends Record<string, TgpuLayoutEntry | null>,
> implements TgpuBindGroupLayout<Entries> {
  readonly [$internal]: ResolvableObject[];
  readonly [$soul]: TgpuBindGroupLayoutSoul;
  readonly resourceType = 'bind-group-layout' as const;

  readonly $ = {} as {
    [K in keyof Entries]: InferLayoutEntry<Entries[K]>;
  };

  readonly entries: Entries;

  get [$gpuValueOf]() {
    return this.$;
  }

  constructor(entries: Entries) {
    this.entries = entries;
    this[$internal] = [];
    const normalizedEntries: Record<string, TgpuLayoutEntry | null> = {};
    this[$soul] = {
      type: 'bind-group-layout',
      entries: normalizedEntries,
      index: undefined,
      label: undefined,
    };

    let idx = 0;

    for (const [key, entry] of Object.entries(entries)) {
      if (entry === null) {
        normalizedEntries[key] = null;
        idx++;
        continue;
      }

      const membership: LayoutMembership = { layout: this, key, idx };
      let item: undefined | (ResolvableObject & { $: unknown }) = undefined;
      normalizedEntries[key] = entry;

      if ('uniform' in entry) {
        item = new TgpuLaidOutBufferImpl('uniform', entry.uniform, membership);
      }

      if ('storage' in entry) {
        const dataType = 'type' in entry.storage ? entry.storage : entry.storage(0);
        item = new TgpuLaidOutBufferImpl(entry.access ?? 'readonly', dataType, membership);
        normalizedEntries[key] = { ...entry, storage: dataType };
      }

      if ('texture' in entry) {
        item = new TgpuLaidOutTextureViewImpl(entry.texture, membership);
      }

      if ('storageTexture' in entry) {
        item = new TgpuLaidOutTextureViewImpl(entry.storageTexture, membership);
      }

      if ('externalTexture' in entry) {
        item = new TgpuExternalTextureImpl(entry.externalTexture, membership);
      }

      if ('sampler' in entry) {
        item = new TgpuLaidOutSamplerImpl(
          entry.sampler === 'comparison' ? wgslComparisonSampler() : wgslSampler(),
          membership,
        );
      }

      invariant(item !== undefined, 'Internal error, expected item to be defined');
      Object.defineProperty(this.$, key, {
        get: () => {
          return item.$;
        },
      });
      this[$internal].push(item);

      idx++;
    }
  }

  toString(): string {
    return `bindGroupLayout:${getName(this) ?? '<unnamed>'}`;
  }

  get index(): number | undefined {
    return this[$soul].index;
  }

  $name(label: string): this {
    setName(this, label);
    return this;
  }

  $idx(index?: number): this {
    this[$soul].index = index;
    return this;
  }

  unwrap(unwrapper: Unwrapper) {
    const unwrapped = unwrapper.device.createBindGroupLayout({
      label: getName(this) ?? '<unnamed>',
      entries: Object.values(this.entries)
        .map((entry, idx) => {
          if (entry === null) {
            return null;
          }

          const visibility = visibilityOf(entry);
          const binding: GPUBindGroupLayoutEntry = {
            binding: idx,
            visibility: 0,
          };

          if ('uniform' in entry) {
            binding.buffer = {
              type: 'uniform' as const,
            };
          } else if ('storage' in entry) {
            binding.buffer = {
              type:
                entry.access === 'mutable' ? ('storage' as const) : ('read-only-storage' as const),
            };
          } else if ('sampler' in entry) {
            binding.sampler = {
              type: entry.sampler,
            };
          } else if ('texture' in entry) {
            const { multisampled, dimension, bindingSampleType } = entry.texture;
            binding.texture = {
              sampleType: entry.sampleType ?? bindingSampleType[0],
              viewDimension: dimension,
              multisampled,
            } satisfies Required<GPUTextureBindingLayout>;
          } else if ('storageTexture' in entry) {
            const { dimension, access, format } = entry.storageTexture;
            binding.storageTexture = {
              access,
              format,
              viewDimension: dimension,
            } satisfies Required<GPUStorageTextureBindingLayout>;
          } else if ('externalTexture' in entry) {
            binding.externalTexture = {};
          }

          if (visibility.includes('compute')) {
            binding.visibility |= GPUShaderStage.COMPUTE;
          }
          if (visibility.includes('vertex')) {
            binding.visibility |= GPUShaderStage.VERTEX;
          }
          if (visibility.includes('fragment')) {
            binding.visibility |= GPUShaderStage.FRAGMENT;
          }

          return binding;
        })
        .filter((v): v is Exclude<typeof v, null> => v !== null),
    });

    return unwrapped;
  }
}

function bufferBindingOf(
  target: BindableBuffer,
  usage: 'uniform' | 'storage',
  unwrapper: Unwrapper,
): GPUBufferBinding {
  return isBufferRegion(target)
    ? target[$internal].binding(usage)
    : { buffer: unwrapper.unwrap(target) };
}

export class TgpuBindGroupImpl<
  Entries extends Record<string, TgpuLayoutEntry | null> = Record<string, TgpuLayoutEntry | null>,
> implements TgpuBindGroup<Entries> {
  readonly [$internal]: { readonly materialize: () => GPUBindGroup };
  readonly [$soul]: TgpuBindGroupSoul<Entries>;
  readonly resourceType = 'bind-group' as const;

  readonly #entries: ExtractBindGroupInputFromLayout<Entries>;

  constructor(
    root: TgpuRoot | undefined,
    layout: TgpuBindGroupLayout<Entries>,
    entries: ExtractBindGroupInputFromLayout<Entries>,
    raw?: GPUBindGroup,
  ) {
    this.#entries = entries;
    this[$soul] = {
      type: 'bind-group',
      // Undefined only in rootless `tgpu.resolve()`, where the group is never unwrapped
      device: root?.device as GPUDevice,
      layout,
      raw,
      label: undefined,
    };
    this[$internal] = {
      materialize: () => {
        const soul = this[$soul];
        if (!soul.raw) {
          invariant(root, 'Cannot unwrap a bind group created outside of a root.');
          soul.raw = root.unwrap(this);
        }
        return soul.raw;
      },
    };

    if (!raw) {
      // Checking if all entries are present.
      for (const key of Object.keys(layout.entries)) {
        if (layout.entries[key] !== null && !(key in entries)) {
          throw new MissingBindingError(getName(layout), key);
        }
      }
    }
  }

  get layout(): TgpuBindGroupLayout<Entries> {
    return this[$soul].layout;
  }

  get entries(): ExtractBindGroupInputFromLayout<Entries> {
    return this.#entries;
  }

  public unwrap(unwrapper: Unwrapper): GPUBindGroup {
    const raw = this[$soul].raw;
    if (raw) {
      return raw;
    }

    const unwrapped = unwrapper.device.createBindGroup({
      label: getName(this.layout) ?? '<unnamed>',
      layout: unwrapper.unwrap(this.layout),
      entries: Object.entries(this.layout.entries)
        .map(([key, entry], idx) => {
          if (entry === null) {
            return null;
          }

          const value = this.entries[key as keyof typeof this.entries];

          if (value === undefined) {
            throw new Error(
              `'${key}' is a resource required to populate bind group layout '${
                getName(this.layout) ?? '<unnamed>'
              }'.`,
            );
          }

          if ('uniform' in entry) {
            let resource: GPUBufferBinding;

            if (isBuffer(value) || isBufferRegion(value)) {
              if (!isUsableAsUniform(value)) {
                throw new NotUniformError(value);
              }
              resource = bufferBindingOf(value, 'uniform', unwrapper);
            } else if (isUniformBinding(value)) {
              resource = bufferBindingOf(value.buffer, 'uniform', unwrapper);
            } else {
              resource = { buffer: value as GPUBuffer };
            }

            return {
              binding: idx,
              resource,
            };
          }

          if ('storage' in entry) {
            let resource: GPUBufferBinding;

            if (isBuffer(value) || isBufferRegion(value)) {
              if (!isUsableAsStorage(value)) {
                throw new NotStorageError(value);
              }
              resource = bufferBindingOf(value, 'storage', unwrapper);
            } else if (isMutableBinding(value) || isReadonlyBinding(value)) {
              // Types should guarantee that access is mutable if and only if the binding is mutable.
              invariant(
                (entry.access === 'mutable') === (value.resourceType === 'mutable'),
                'Invalid buffer access mode.',
              );
              resource = bufferBindingOf(value.buffer, 'storage', unwrapper);
            } else {
              resource = { buffer: value as GPUBuffer };
            }

            return {
              binding: idx,
              resource,
            };
          }

          if ('texture' in entry) {
            let resource: GPUTextureView;
            if (isTexture(value)) {
              if (!isUsableAsSampled(value)) {
                throw new NotSampledError(value);
              }

              resource = unwrapper.unwrap(
                (value as TgpuTexture & SampledFlag).createView(entry.texture),
              );
            } else if (isTextureView(value)) {
              resource = unwrapper.unwrap(value);
            } else {
              resource = value as GPUTextureView;
            }

            return {
              binding: idx,
              resource,
            };
          }

          if ('storageTexture' in entry) {
            let resource: GPUTextureView;
            if (isTexture(value)) {
              if (!isUsableAsStorage(value)) {
                throw new NotStorageError(value);
              }

              resource = unwrapper.unwrap(
                (value as TgpuTexture & StorageFlag).createView(entry.storageTexture),
              );
            } else if (isTextureView(value)) {
              resource = unwrapper.unwrap(value);
            } else {
              resource = value as GPUTextureView;
            }

            return {
              binding: idx,
              resource,
            };
          }

          if ('sampler' in entry) {
            if (isComparisonSampler(value) || isSampler(value)) {
              return {
                binding: idx,
                resource: unwrapper.unwrap(value as TgpuSampler),
              };
            }

            return {
              binding: idx,
              resource: value as GPUSampler,
            };
          }

          if ('externalTexture' in entry) {
            let resource: GPUExternalTexture | GPUTextureView | GPUTexture;
            if (isTexture(value)) {
              if (!isUsableAsSampled(value)) {
                throw new NotSampledError(value);
              }

              resource = unwrapper.unwrap(
                (value as TgpuTexture & SampledFlag).createView(texture2d(), { mipLevelCount: 1 }),
              );
            } else if (isTextureView(value)) {
              resource = unwrapper.unwrap(value);
            } else {
              resource = value as GPUExternalTexture | GPUTextureView | GPUTexture;
            }

            return {
              binding: idx,
              resource,
            };
          }

          throw new Error(`Malformed bind group entry: ${safeStringify(value)}`);
        })
        .filter((v): v is Exclude<typeof v, null> => v !== null),
    });

    return unwrapped;
  }
}
