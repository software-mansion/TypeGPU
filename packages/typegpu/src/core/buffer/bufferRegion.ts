import { calculateOffsets, writeToArrayBuffer } from '../../data/dataIO.ts';
import { isDisarray, isUnstruct, undecorate, type AnyData } from '../../data/dataTypes.ts';
import { navigateSchema } from '../../data/offsetUtils.ts';
import { schemasEqualStructurally } from '../../data/schemasEqual.ts';
import { sizeOf } from '../../data/sizeOf.ts';
import { isWgslArray, isWgslData, type AnyWgslData, type BaseData } from '../../data/wgslTypes.ts';
import { roundUp } from '../../mathUtils.ts';
import { getName, setName } from '../../shared/meta.ts';
import type { Infer, InferInput, InferPatch, MemIdentity } from '../../shared/repr.ts';
import { $internal, $soul } from '../../shared/symbols.ts';
import type { TgpuCommandEncoder } from '../commandEncoder/commandEncoder.ts';
import type {
  BufferWriteOptions,
  TgpuBuffer,
  UsageTypeToBufferBinding,
  ViewUsages,
} from './buffer.ts';
import { mutable, readonly, uniform } from './bufferBinding.ts';
import {
  isBufferRegion,
  type BufferRegionOptions,
  type InheritedUsageFlags,
  type RegionAccessorResult,
  type TgpuBufferRegion,
  type TgpuBufferRegionSoul,
} from './bufferRegionTypes.ts';

// ----------
// Public API
// ----------

/**
 * Creates a typed region of `buffer` at the value the accessor navigates to. The region
 * reads, writes, clears, copies and binds only its own bytes, and takes the usage flags of
 * `buffer` that its schema supports.
 *
 * The schema has to match that value. When the value is an array, an array schema can also
 * cover a prefix of it. When it is an item of an array, an array schema can cover a run of
 * items starting there.
 *
 * @example
 * ```ts
 * const Scene = d.struct({ boids: d.arrayOf(Boid, 100) });
 * const sceneBuffer = root.createBuffer(Scene).$usage('storage');
 * const thirdBoid = tgpu.bufferRegion(sceneBuffer, Boid, (scene) => scene.boids[2]);
 * const lastTen = tgpu.bufferRegion(sceneBuffer, d.arrayOf(Boid, 10), (scene) => scene.boids[90]);
 * ```
 */
export function bufferRegion<TBuffer extends TgpuBuffer<BaseData>, TRegion extends AnyWgslData>(
  buffer: TBuffer,
  schema: TRegion,
  accessor: (data: Infer<TBuffer['dataType']>) => NoInfer<RegionAccessorResult<TRegion>>,
): TgpuBufferRegion<TRegion> & InheritedUsageFlags<TBuffer, TRegion>;
/**
 * Creates a typed region that starts `offsetBytes` bytes into `buffer` (0 by default).
 * The caller is responsible for the bytes there holding data laid out as the schema.
 *
 * @example
 * ```ts
 * const pool = root.createBuffer(d.arrayOf(d.u32, 1024)).$usage('vertex', 'index');
 * const vertices = tgpu.bufferRegion(pool, d.arrayOf(Vertex, 24), { offsetBytes: 256 });
 * ```
 */
export function bufferRegion<TBuffer extends TgpuBuffer<BaseData>, TRegion extends AnyData>(
  buffer: TBuffer,
  schema: TRegion,
  options?: BufferRegionOptions,
): TgpuBufferRegion<TRegion> & InheritedUsageFlags<TBuffer, TRegion>;
export function bufferRegion(
  buffer: TgpuBuffer<BaseData>,
  schema: AnyData,
  accessorOrOptions?: ((data: never) => unknown) | BufferRegionOptions,
): TgpuBufferRegion<AnyData> {
  if (Number.isNaN(sizeOf(schema))) {
    throw new Error(
      `Cannot create a region of runtime-sized type '${schema}'. Give the region a fixed size, e.g. d.arrayOf(T, n) or d.buffer(n).`,
    );
  }

  let offset: number;
  if (typeof accessorOrOptions === 'function') {
    const parentSchema = undecorate(buffer.dataType);
    if (isUnstruct(parentSchema) || isDisarray(parentSchema)) {
      throw new Error(
        `Cannot navigate the loose schema of buffer '${getName(buffer) ?? '<unnamed>'}' with an accessor. Pass { offsetBytes } instead.`,
      );
    }
    const element = navigateSchema(
      buffer.dataType,
      accessorOrOptions as (data: unknown) => unknown,
    );
    if (!fitsElement(schema, element.schema, element.elements)) {
      const run =
        element.elements !== undefined && isWgslArray(undecorate(schema))
          ? ` (its array has ${element.elements} ${element.elements === 1 ? 'item' : 'items'} from there on)`
          : '';
      throw new Error(
        `Cannot create a region of type '${schema}' over a value of type '${element.schema}'${run}. To reinterpret the memory, pass { offsetBytes: ${element.offset} } instead of an accessor.`,
      );
    }
    offset = element.offset;
  } else {
    offset = accessorOrOptions?.offsetBytes ?? 0;
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new Error(
        `Cannot create a buffer region at offsetBytes ${offset}. Pass a non-negative integer.`,
      );
    }
  }

  const regionSize = sizeOf(schema);
  const bufferSize = sizeOf(buffer.dataType);
  if (offset + regionSize > bufferSize) {
    throw new Error(
      `Cannot create a region of type '${schema}' (${regionSize} bytes) at offset ${offset} of buffer '${getName(buffer) ?? '<unnamed>'}' (${bufferSize} bytes), as it would end past the buffer. Use a smaller schema or a lower offset.`,
    );
  }

  return new TgpuBufferRegionImpl(buffer, schema, offset);
}

// --------------
// Implementation
// --------------

function sameMemory(a: BaseData, b: BaseData): boolean {
  return schemasEqualStructurally(undecorate(a) as AnyData, undecorate(b) as AnyData);
}

function fitsElement(
  regionSchema: BaseData,
  elementSchema: BaseData,
  elements: number | undefined,
): boolean {
  if (sameMemory(regionSchema, elementSchema)) {
    return true;
  }
  const region = undecorate(regionSchema);
  if (!isWgslArray(region)) {
    return false;
  }
  const element = undecorate(elementSchema);
  const isPrefix =
    isWgslArray(element) &&
    region.elementCount <= element.elementCount &&
    sameMemory(region.elementType, element.elementType);
  const isRun =
    elements !== undefined &&
    region.elementCount <= elements &&
    sameMemory(region.elementType, element);
  return isPrefix || isRun;
}

export function INTERNAL_restoreBufferRegion(
  soul: TgpuBufferRegionSoul,
): TgpuBufferRegion<BaseData> {
  return new TgpuBufferRegionImpl(soul.buffer, soul.dataType, soul.offset);
}

function copySource(
  source: TgpuBuffer<BaseData> | TgpuBufferRegion<BaseData>,
  destination: TgpuBuffer<BaseData>,
  size: number,
): [GPUBuffer, number] {
  const [sourceBuffer, sourceOffset] = isBufferRegion(source)
    ? [source.buffer.buffer, source.offset]
    : [source.buffer, 0];
  if (isBufferRegion(source) && source.size < size) {
    throw new Error(
      `Cannot copy ${size} bytes into buffer '${getName(destination) ?? '<unnamed>'}' from a region of ${source.size} bytes.`,
    );
  }
  if (sourceOffset % 4 !== 0) {
    throw new Error(
      `Cannot copy from byte ${sourceOffset} of buffer '${getName(isBufferRegion(source) ? source.buffer : source) ?? '<unnamed>'}'. WebGPU requires copies to start at a multiple of 4 bytes, so start the region at one.`,
    );
  }
  if (sourceBuffer === destination.buffer) {
    throw new Error(
      `Cannot copy within buffer '${getName(destination) ?? '<unnamed>'}'. WebGPU does not allow a buffer to be both the source and the destination of a copy; copy through a second buffer or a compute shader instead.`,
    );
  }
  return [sourceBuffer, sourceOffset];
}

/** Validates the offset here, since WebGPU reports a misaligned one asynchronously and unnamed */
function bindingOf(
  region: TgpuBufferRegion<BaseData>,
  usage: 'uniform' | 'storage',
): GPUBufferBinding {
  const parent = region.buffer;
  const limits = parent[$soul].device.limits;
  const [limitName, alignment] =
    usage === 'uniform'
      ? (['minUniformBufferOffsetAlignment', limits?.minUniformBufferOffsetAlignment] as const)
      : (['minStorageBufferOffsetAlignment', limits?.minStorageBufferOffsetAlignment] as const);
  const required = alignment ?? 256;

  if (region.offset % required !== 0) {
    throw new Error(
      `Cannot bind region '${getName(region) ?? '<unnamed>'}' of buffer '${getName(parent) ?? '<unnamed>'}' as a ${usage} buffer: its offset (${region.offset} bytes) is not a multiple of ${limitName} (${required} bytes on this device). Place the region at a multiple of ${required} bytes (e.g. wrap its struct member in d.align(${required}, ...)), or bind the whole buffer and access the region through it.`,
    );
  }

  const size = Math.min(
    roundUp(region.size, 4),
    roundUp(sizeOf(parent.dataType), 4) - region.offset,
  );
  return { buffer: parent.buffer, offset: region.offset, size };
}

const usageToBindingConstructor = { uniform, mutable, readonly };

class TgpuBufferRegionImpl<TData extends BaseData> implements TgpuBufferRegion<TData> {
  readonly [$internal]: TgpuBufferRegion<TData>[typeof $internal] = {
    copySource: (destination, size) => copySource(this, destination, size),
    binding: (usage) => bindingOf(this, usage),
  };
  readonly [$soul]: TgpuBufferRegionSoul<TData>;
  readonly resourceType = 'buffer-region';
  readonly size: number;

  #scratch: ArrayBuffer | undefined;

  constructor(buffer: TgpuBuffer<BaseData>, dataType: TData, offset: number) {
    this[$soul] = {
      type: 'buffer-region',
      buffer,
      dataType,
      offset,
      label: undefined,
    };
    this.size = sizeOf(dataType);
  }

  get dataType(): TData {
    return this[$soul].dataType;
  }

  get buffer(): TgpuBuffer<BaseData> {
    return this[$soul].buffer;
  }

  get offset(): number {
    return this[$soul].offset;
  }

  get destroyed(): boolean {
    return this.buffer.destroyed;
  }

  get usableAsUniform(): boolean {
    return this.buffer.usableAsUniform && isWgslData(this.dataType);
  }

  get usableAsStorage(): boolean {
    return this.buffer.usableAsStorage && isWgslData(this.dataType);
  }

  get usableAsVertex(): boolean {
    return this.buffer.usableAsVertex;
  }

  get usableAsIndex(): boolean {
    return this.buffer.usableAsIndex;
  }

  get usableAsIndirect(): boolean {
    return this.buffer.usableAsIndirect;
  }

  $name(label: string): this {
    setName(this, label);
    return this;
  }

  as<T extends ViewUsages<this>>(
    usage: T,
  ): UsageTypeToBufferBinding<TData, TgpuBufferRegion<TData>>[T] {
    return usageToBindingConstructor[usage](this as never) as UsageTypeToBufferBinding<
      TData,
      TgpuBufferRegion<TData>
    >[T];
  }

  write(data: InferInput<TData>, options?: BufferWriteOptions): void;
  write(data: ArrayBuffer | ArrayBufferView, options?: BufferWriteOptions): void;
  write(
    data: InferInput<TData> | ArrayBuffer | ArrayBufferView,
    options?: BufferWriteOptions,
  ): void {
    const { startOffset, endOffset } = calculateOffsets(options, this.dataType, data);
    const range = { startOffset: this.offset + startOffset, endOffset: this.offset + endOffset };
    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
      this.buffer.write(data, range);
      return;
    }
    const scratch = (this.#scratch ??= new ArrayBuffer(roundUp(this.size, 4)));
    writeToArrayBuffer(scratch, this.dataType, data, options);
    this.buffer.write(new Uint8Array(scratch, startOffset, endOffset - startOffset), range);
  }

  patch(data: InferPatch<TData>): void {
    this.buffer[$internal].region.patch(this.offset, this.dataType, data);
  }

  clear(encoder?: TgpuCommandEncoder): void {
    this.buffer[$internal].region.clear(this.offset, this.size, encoder);
  }

  copyFrom(
    source: TgpuBuffer<MemIdentity<TData>> | TgpuBufferRegion<MemIdentity<TData>>,
    encoder?: TgpuCommandEncoder,
  ): void {
    this.buffer[$internal].region.copy(
      this.offset,
      this.size,
      ...copySource(source, this.buffer, this.size),
      encoder,
    );
  }

  read(): Promise<Infer<TData>> {
    return this.buffer[$internal].region.read(this.offset, this.dataType) as Promise<Infer<TData>>;
  }

  toString(): string {
    return `bufferRegion:${getName(this) ?? '<unnamed>'}`;
  }
}
