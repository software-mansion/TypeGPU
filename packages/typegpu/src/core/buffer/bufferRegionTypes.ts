import type { BaseData, WgslArray } from '../../data/wgslTypes.ts';
import type { TgpuNamable } from '../../shared/meta.ts';
import type { Infer, InferInput, InferPatch, MemIdentity } from '../../shared/repr.ts';
import type { TgpuSoul } from '../../shared/soul.ts';
import type { $internal, $soul } from '../../shared/symbols.ts';
import type { TgpuCommandEncoder } from '../commandEncoder/commandEncoder.ts';
import type { BufferWriteOptions, TgpuBuffer } from './buffer.ts';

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
 * A region reads, writes, clears and copies only its own bytes. This puts no
 * requirement on the region's offset beyond the 4-byte granularity of WebGPU copies.
 */
export interface TgpuBufferRegion<TData extends BaseData> extends TgpuNamable {
  readonly [$internal]: {
    /**
     * Where a copy of `size` bytes from this region into `destination` reads from.
     * Throws if WebGPU can't make that copy.
     */
    readonly copySource: (destination: TgpuBuffer<BaseData>, size: number) => [GPUBuffer, number];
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
