import type { BaseData, WgslArray } from '../../data/wgslTypes.ts';
import type { StorageFlag } from '../../extension.ts';
import type { TgpuNamable } from '../../shared/meta.ts';
import type {
  Infer,
  InferInput,
  InferPatch,
  IsValidIndexSchema,
  IsValidStorageSchema,
  IsValidUniformSchema,
  IsValidVertexSchema,
  MemIdentity,
} from '../../shared/repr.ts';
import type { TgpuSoul } from '../../shared/soul.ts';
import type { $internal, $soul } from '../../shared/symbols.ts';
import type { TgpuCommandEncoder } from '../commandEncoder/commandEncoder.ts';
import type {
  BufferWriteOptions,
  IndexFlag,
  IndirectFlag,
  TgpuBuffer,
  UniformFlag,
  VertexFlag,
  UsageTypeToBufferBinding,
  ViewUsages,
} from './buffer.ts';

// ----------
// Public API
// ----------

export interface TgpuBufferRegionSoul<
  TData extends BaseData = BaseData,
> extends TgpuSoul<'buffer-region'> {
  readonly buffer: TgpuBuffer<BaseData>;
  readonly dataType: TData;
  readonly offset: number;
}

interface UsageFlagCarrier {
  readonly usableAsUniform: boolean;
  readonly usableAsStorage: boolean;
  readonly usableAsVertex: boolean;
  readonly usableAsIndex: boolean;
  readonly usableAsIndirect: boolean;
}

export type InheritedUsageFlags<
  TBuffer extends UsageFlagCarrier,
  TData extends BaseData,
> = (boolean extends TBuffer['usableAsUniform']
  ? unknown
  : IsValidUniformSchema<TData> extends true
    ? UniformFlag
    : unknown) &
  (boolean extends TBuffer['usableAsStorage']
    ? unknown
    : IsValidStorageSchema<TData> extends true
      ? StorageFlag
      : unknown) &
  (boolean extends TBuffer['usableAsVertex']
    ? unknown
    : IsValidVertexSchema<TData> extends true
      ? VertexFlag
      : unknown) &
  (boolean extends TBuffer['usableAsIndex']
    ? unknown
    : IsValidIndexSchema<TData> extends true
      ? IndexFlag
      : unknown) &
  (boolean extends TBuffer['usableAsIndirect'] ? unknown : IndirectFlag);

/** An array region's accessor may also return the first element it runs over */
export type RegionAccessorResult<TRegion extends BaseData> =
  | Infer<TRegion>
  | (TRegion extends WgslArray<infer TElement> ? Infer<TElement> : never)
  | undefined;

/**
 * Selects where a region starts in its buffer, without an accessor: the
 * caller states that the bytes there hold data laid out as the region's schema.
 */
export interface BufferRegionOptions {
  /**
   * Where the region starts, in bytes from the start of the buffer.
   * @default 0
   */
  offsetBytes?: number;
}

/**
 * A typed range of bytes in a {@link TgpuBuffer}, created with `tgpu.bufferRegion(...)`.
 *
 * A region reads, writes, clears, copies and binds only its own bytes. Like a buffer, it can
 * be bound in bind groups, bound as a fixed resource through
 * `.as('uniform' | 'readonly' | 'mutable')`, and used as a vertex, index or indirect buffer.
 * A region takes the usage flags of its buffer that its schema supports.
 *
 * Reading, writing, clearing and copying put no requirement on the region's offset beyond the
 * 4-byte granularity of WebGPU copies. Binding a region as a uniform or storage buffer
 * requires its offset to be a multiple of the device's `minUniformBufferOffsetAlignment`
 * or `minStorageBufferOffsetAlignment` (at most 256 bytes).
 */
export interface TgpuBufferRegion<TData extends BaseData> extends TgpuNamable, UsageFlagCarrier {
  readonly [$internal]: {
    /**
     * Where a copy of `size` bytes from this region into `destination` reads from.
     * Throws if WebGPU can't make that copy.
     */
    readonly copySource: (destination: TgpuBuffer<BaseData>, size: number) => [GPUBuffer, number];
    /**
     * The bytes a bind group entry of this region binds. Throws if the region's offset
     * is not aligned for `usage`.
     */
    readonly binding: (usage: 'uniform' | 'storage') => GPUBufferBinding;
  };
  readonly [$soul]: TgpuBufferRegionSoul<TData>;
  readonly resourceType: 'buffer-region';
  readonly dataType: TData;
  /** The buffer this region is part of. */
  readonly buffer: TgpuBuffer<BaseData>;
  /** Where the region starts, in bytes from the start of {@link buffer}. */
  readonly offset: number;
  /** The size of the region in bytes, `sizeOf(dataType)`. */
  readonly size: number;
  readonly destroyed: boolean;

  as<T extends ViewUsages<this>>(
    usage: T,
  ): UsageTypeToBufferBinding<TData, TgpuBufferRegion<TData>>[T];

  write(data: InferInput<TData>, options?: BufferWriteOptions): void;
  write(data: ArrayBuffer | ArrayBufferView, options?: BufferWriteOptions): void;
  patch(data: InferPatch<TData>): void;
  clear(encoder?: TgpuCommandEncoder): void;
  copyFrom(
    source: TgpuBuffer<MemIdentity<TData>> | TgpuBufferRegion<MemIdentity<TData>>,
    encoder?: TgpuCommandEncoder,
  ): void;
  read(): Promise<Infer<TData>>;
  toString(): string;
}

export function isBufferRegion<TData extends BaseData = BaseData>(
  value: unknown,
): value is TgpuBufferRegion<TData> {
  return (value as TgpuBufferRegion<TData> | undefined)?.resourceType === 'buffer-region';
}
