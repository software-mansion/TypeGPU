import type { TgpuBuffer } from '../../core/buffer/buffer.ts';
import type { TgpuRoot } from '../../core/root/rootTypes.ts';
import { alignmentOf } from '../../data/alignmentOf.ts';
import { align, size } from '../../data/attributes.ts';
import { calculateOffsets, readFromArrayBuffer, writeToArrayBuffer } from '../../data/dataIO.ts';
import { undecorate } from '../../data/dataTypes.ts';
import { getPatchInstructions } from '../../data/partialIO.ts';
import { sizeOf } from '../../data/sizeOf.ts';
import { struct } from '../../data/struct.ts';
import { type AnyWgslData, isWgslArray, isWgslStruct } from '../../data/wgslTypes.ts';
import { roundUp } from '../../mathUtils.ts';
import { validateProp } from '../../nameUtils.ts';
import {
  type Access,
  AllocationBase,
  type AllocationRequest,
  copyBytes,
  DedicatedAllocation,
  arrayRequest,
  fixedRequest,
  reservedSchemaOf,
} from './bufferAllocation.ts';
import type { Allocator, ArrayAllocationOptions, BindGroupAcceptor } from './types.ts';

// ----------
// Public API
// ----------

export interface PackedAllocatorOptions {
  /**
   * The size (in bytes) of each buffer that uniform allocations get packed into.
   * A new one is created (and takes up a new binding) only when the previous one fills up.
   * @default 4096
   */
  uniformPageSize?: number | undefined;
  /**
   * The size (in bytes) of each buffer that readonly and mutable allocations get packed into.
   * @default 65536
   */
  storagePageSize?: number | undefined;
  /**
   * Allocations larger than this many bytes are not worth packing, and
   * get a buffer of their own instead.
   * @default A quarter of the respective page size
   */
  largeAllocationThreshold?: number | undefined;
}

export interface PackedAllocatorPageStats {
  access: 'uniform' | 'readonly' | 'mutable';
  /** The size of the page in bytes */
  size: number;
  /** How many bytes are spoken for, counting the memory of freed allocations that was not reused yet */
  used: number;
  liveAllocations: number;
}

export interface PackedAllocatorStats {
  pages: PackedAllocatorPageStats[];
  /** The number of live allocations that were too large to be packed, and own a whole buffer */
  dedicatedAllocations: number;
  /**
   * The number of bindings taken up by a shader that uses every live allocation,
   * which is how many buffers this allocator manages.
   */
  bindings: number;
}

export interface PackedAllocator extends Allocator {
  readonly stats: PackedAllocatorStats;
  /**
   * Frees every allocation made by this allocator, and destroys the buffers backing them.
   */
  destroy(): void;
}

/**
 * Packs allocations of the same kind next to each other in a shared buffer, which means
 * that no matter how many uniforms get allocated, they take up a single binding in the shader.
 * The same goes for readonly and mutable allocations.
 *
 * Memory for a whole page is reserved up front, which is what allows allocating
 * (and freeing) at any point in time, even after shaders that use the page have been compiled.
 *
 * @example
 * ```ts
 * const allocator = common.packedAllocator(root);
 *
 * const time = allocator.allocateUniform(d.f32);
 * const color = allocator.allocateUniform(d.vec3f, d.vec3f(1, 0, 0));
 *
 * const main = () => {
 *   'use gpu';
 *   // Both come from the same uniform buffer
 *   return color.$ * time.$;
 * };
 * ```
 */
export function packedAllocator(root: TgpuRoot, options?: PackedAllocatorOptions): PackedAllocator {
  return new PackedAllocatorImpl(root, options) as unknown as PackedAllocator;
}

// --------------
// Implementation
// --------------

const DEFAULT_UNIFORM_PAGE_SIZE = 4096;
const DEFAULT_STORAGE_PAGE_SIZE = 65536;

/**
 * Makes `schema` suitable for sitting next to other allocations in a page.
 */
function toFieldSchema(access: Access, schema: AnyWgslData): AnyWgslData {
  const inner = undecorate(schema);
  let field = schema;

  if (access === 'uniform' && (isWgslStruct(inner) || isWgslArray(inner))) {
    // https://www.w3.org/TR/WGSL/#address-space-layout-constraints
    field = size(roundUp(sizeOf(field), 16), align(16, field)) as AnyWgslData;
  } else if (alignmentOf(field) < 4) {
    // Writes and copies have to start at a multiple of 4 bytes
    field = align(4, field) as AnyWgslData;
  }

  return field;
}

/**
 * Labels are free-form, while struct fields have to be valid identifiers.
 */
function toFieldName(label: string | undefined, fallback: string): string {
  if (label === undefined) {
    return fallback;
  }
  const sanitized = label.replaceAll(/[^A-Za-z0-9_]/g, '_');
  for (const candidate of [sanitized, `${sanitized}_`]) {
    if (/^[A-Za-z]/.test(candidate) && validateProp(candidate).success) {
      return candidate;
    }
  }
  return fallback;
}

interface Slot {
  /** The schema that this memory was reserved for. */
  readonly schema: AnyWgslData;
  readonly fieldSchema: AnyWgslData;
  readonly offset: number;
  /** A multiple of 4 bytes, so that the whole slot can be uploaded and copied at once. */
  readonly size: number;
  owner: PackedAllocation | undefined;
  /** The name of the struct field in the latest view of the page. */
  key: string;
}

interface PageView {
  readonly buffer: TgpuBuffer<AnyWgslData>;
  readonly binding: { $: Record<string, unknown> };
}

/**
 * A buffer that many allocations live in, one after the other.
 *
 * To a shader, a page is a single struct with a field per allocation. Fields can be added to
 * the end of that struct at any time, since shaders that were compiled against an older (shorter)
 * struct are still looking at the very same bytes.
 */
class Page {
  readonly gpuBuffer: GPUBuffer;
  readonly slots: Slot[] = [];
  #cursor = 0;
  #view: PageView | undefined;

  readonly root: TgpuRoot;
  readonly access: Access;
  readonly size: number;

  constructor(root: TgpuRoot, access: Access, size: number, index: number) {
    this.root = root;
    this.access = access;
    this.size = size;
    this.gpuBuffer = root.device.createBuffer({
      label: `packed-${access}-${index}`,
      size,
      usage:
        (access === 'uniform' ? GPUBufferUsage.UNIFORM : GPUBufferUsage.STORAGE) |
        GPUBufferUsage.COPY_SRC |
        GPUBufferUsage.COPY_DST,
    });
  }

  get used(): number {
    return this.#cursor;
  }

  /**
   * @returns a slot that fits `schema`, or `undefined` if this page is out of space.
   */
  reserve(schema: AnyWgslData): { slot: Slot; reused: boolean } | undefined {
    // The schema has to be the same object, because structurally equal
    // structs are still different types as far as the shader is concerned.
    const freed = this.slots.find((slot) => slot.owner === undefined && slot.schema === schema);
    if (freed) {
      return { slot: freed, reused: true };
    }

    const fieldSchema = toFieldSchema(this.access, schema);
    const offset = roundUp(this.#cursor, alignmentOf(fieldSchema));
    const end = offset + sizeOf(fieldSchema);
    // Structs are padded to their alignment, which is at most 16 bytes
    if (roundUp(end, 16) > this.size) {
      return undefined;
    }

    const slot: Slot = {
      schema,
      fieldSchema,
      offset,
      size: roundUp(sizeOf(schema), 4),
      owner: undefined,
      key: '',
    };
    this.slots.push(slot);
    this.#cursor = end;
    // The struct that shaders see has to be extended
    this.#view = undefined;
    return { slot, reused: false };
  }

  /**
   * The page as seen by shaders that are being generated right now.
   */
  get view(): PageView {
    if (this.#view) {
      return this.#view;
    }

    const taken = new Set<string>();
    const fields: Record<string, AnyWgslData> = {};
    for (const [idx, slot] of this.slots.entries()) {
      const base = toFieldName(slot.owner?.label, slot.owner ? `item${idx}` : `free${idx}`);
      let key = base;
      for (let suffix = 1; taken.has(key); suffix++) {
        key = `${base}_${suffix}`;
      }
      taken.add(key);
      slot.key = key;
      fields[key] = slot.fieldSchema;
    }

    const typeName = `Packed${this.access[0]?.toUpperCase()}${this.access.slice(1)}`;
    const schema = struct(fields).$name(typeName);
    const buffer = this.root
      .createBuffer(schema as never, this.gpuBuffer)
      .$usage((this.access === 'uniform' ? 'uniform' : 'storage') as never)
      .$name(`packed${typeName.slice('Packed'.length)}`);

    this.#view = {
      buffer: buffer as unknown as TgpuBuffer<AnyWgslData>,
      binding: buffer.as(this.access as never) as unknown as PageView['binding'],
    };
    return this.#view;
  }

  /**
   * Field names are derived from the labels of allocations
   */
  invalidateView() {
    this.#view = undefined;
  }
}

class PackedAllocation extends AllocationBase {
  readonly #page: Page;
  readonly #slot: Slot;
  /** Mirrors what was last written from the CPU */
  #host: ArrayBuffer | undefined;

  constructor(page: Page, slot: Slot, request: AllocationRequest) {
    super(page.access, request);
    this.#page = page;
    this.#slot = slot;
    slot.owner = this;
  }

  get #fields(): Record<string, unknown> {
    return this.#page.view.binding.$;
  }

  get $(): unknown {
    this.assertAlive();
    return this.#fields[this.#slot.key];
  }

  set $(value: unknown) {
    this.#fields[this.#slot.key] = value;
  }

  get #hostBuffer(): ArrayBuffer {
    return (this.#host ??= new ArrayBuffer(this.#slot.size));
  }

  #upload(data: ArrayBuffer | Uint8Array<ArrayBuffer>, start: number, uploadSize: number) {
    this.#page.root.device.queue.writeBuffer(
      this.#page.gpuBuffer,
      this.#slot.offset + start,
      data,
      0,
      uploadSize,
    );
  }

  write(data: unknown): void {
    this.assertAlive();
    const schema = this.#slot.schema;
    const { endOffset } = calculateOffsets(undefined, schema, data as never);
    writeToArrayBuffer(this.#hostBuffer, schema, data as never);
    this.#upload(this.#hostBuffer, 0, Math.min(roundUp(endOffset, 4), this.#slot.size));
  }

  patch(data: unknown): void {
    this.assertAlive();
    const schema = this.#slot.schema;
    const instructions = getPatchInstructions(schema, data, this.#hostBuffer, (start, end) => {
      const paddedEnd = end === sizeOf(schema) ? this.#slot.size : end;
      if (start % 4 !== 0 || (paddedEnd - start) % 4 !== 0) {
        throw new Error(
          `Cannot write to bytes ${start}-${end} of ${this}. WebGPU requires writes to start and end at a multiple of 4 bytes.`,
        );
      }
      return paddedEnd - start;
    });

    for (const { data: bytes, gpuOffset, uploadSize } of instructions) {
      if (uploadSize === bytes.byteLength) {
        this.#upload(bytes, gpuOffset, uploadSize);
      } else {
        const padded = new Uint8Array(uploadSize);
        padded.set(bytes);
        this.#upload(padded, gpuOffset, uploadSize);
      }
    }
  }

  async read(): Promise<unknown> {
    this.assertAlive();
    const { device } = this.#page.root;
    const staging = device.createBuffer({
      size: this.#slot.size,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });

    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(
      this.#page.gpuBuffer,
      this.#slot.offset,
      staging,
      0,
      this.#slot.size,
    );
    device.queue.submit([encoder.finish()]);

    await staging.mapAsync(GPUMapMode.READ, 0, this.#slot.size);
    const value = readFromArrayBuffer(staging.getMappedRange(), this.#slot.schema);
    staging.unmap();
    staging.destroy();

    return this.isArray ? (value as unknown[]).slice(0, this.count) : value;
  }

  copyFrom(source: TgpuBuffer<AnyWgslData>): void {
    this.assertAlive();
    this.assertFits(source);
    copyBytes(
      this.#page.root,
      source.buffer,
      this.#page.gpuBuffer,
      this.#slot.offset,
      this.usedByteSize,
    );
  }

  clear() {
    const { device } = this.#page.root;
    const encoder = device.createCommandEncoder();
    encoder.clearBuffer(this.#page.gpuBuffer, this.#slot.offset, this.#slot.size);
    device.queue.submit([encoder.finish()]);
  }

  protected override onRename() {
    this.#page.invalidateView();
  }

  protected release() {
    // The memory stays in place for a future allocation of the same schema to pick up
    this.#slot.owner = undefined;
  }
}

class PackedAllocatorImpl {
  readonly #root: TgpuRoot;
  readonly #pageSizes: Record<Access, number>;
  readonly #largeThreshold: number | undefined;
  readonly #pages: Record<Access, Page[]> = { uniform: [], readonly: [], mutable: [] };
  readonly #dedicated = new Set<DedicatedAllocation>();

  constructor(root: TgpuRoot, options: PackedAllocatorOptions | undefined) {
    this.#root = root;
    const uniformPageSize = options?.uniformPageSize ?? DEFAULT_UNIFORM_PAGE_SIZE;
    const storagePageSize = options?.storagePageSize ?? DEFAULT_STORAGE_PAGE_SIZE;
    for (const pageSize of [uniformPageSize, storagePageSize]) {
      if (!Number.isInteger(pageSize) || pageSize < 16 || pageSize % 16 !== 0) {
        throw new Error(`Page sizes have to be positive multiples of 16, got ${pageSize}.`);
      }
    }

    this.#pageSizes = {
      uniform: uniformPageSize,
      readonly: storagePageSize,
      mutable: storagePageSize,
    };
    this.#largeThreshold = options?.largeAllocationThreshold;
  }

  #allocate(access: Access, request: AllocationRequest) {
    const reservedSchema = reservedSchemaOf(request);
    const pageSize = this.#pageSizes[access];

    if (sizeOf(reservedSchema) > (this.#largeThreshold ?? pageSize / 4)) {
      const allocation = new DedicatedAllocation(this.#root, access, request, (freed) =>
        this.#dedicated.delete(freed),
      );
      this.#dedicated.add(allocation);
      return allocation;
    }

    const pages = this.#pages[access];
    let page: Page | undefined;
    let reserved: ReturnType<Page['reserve']>;
    for (page of pages) {
      reserved = page.reserve(reservedSchema);
      if (reserved) {
        break;
      }
    }

    if (!reserved) {
      page = new Page(this.#root, access, pageSize, pages.length);
      pages.push(page);
      reserved = page.reserve(reservedSchema);
    }

    if (!page || !reserved) {
      throw new Error(
        `Cannot fit ${String(reservedSchema)} into a page of ${pageSize} bytes. Increase the page size, or lower 'largeAllocationThreshold'.`,
      );
    }

    const allocation = new PackedAllocation(page, reserved.slot, request);
    if (reserved.reused) {
      // Fresh pages are zeroed, but this memory was used by something else before
      allocation.clear();
      // The field should be named after its new owner
      page.invalidateView();
    }
    if (request.kind === 'fixed' && request.initial !== undefined) {
      allocation.write(request.initial);
    }
    return allocation;
  }

  allocateUniform(schema: unknown, initial?: unknown) {
    return this.#allocate('uniform', fixedRequest(schema, initial));
  }

  allocateReadonly(schema: unknown, initial?: unknown) {
    return this.#allocate('readonly', fixedRequest(schema, initial));
  }

  allocateMutable(schema: unknown, initial?: unknown) {
    return this.#allocate('mutable', fixedRequest(schema, initial));
  }

  allocateReadonlyArray(elementSchema: unknown, options: ArrayAllocationOptions) {
    return this.#allocate('readonly', arrayRequest(elementSchema, options));
  }

  allocateMutableArray(elementSchema: unknown, options: ArrayAllocationOptions) {
    return this.#allocate('mutable', arrayRequest(elementSchema, options));
  }

  bind<T extends BindGroupAcceptor<T>>(pipeline: T): T {
    return pipeline;
  }

  get stats(): PackedAllocatorStats {
    const pages = Object.values(this.#pages)
      .flat()
      .map((page) => ({
        access: page.access,
        size: page.size,
        used: page.used,
        liveAllocations: page.slots.filter((slot) => slot.owner).length,
      }));

    return {
      pages,
      dedicatedAllocations: this.#dedicated.size,
      bindings: pages.filter((page) => page.liveAllocations > 0).length + this.#dedicated.size,
    };
  }

  destroy() {
    for (const allocation of this.#dedicated) {
      allocation.free();
    }
    for (const page of Object.values(this.#pages).flat()) {
      for (const slot of page.slots) {
        slot.owner?.free();
      }
      page.gpuBuffer.destroy();
    }
    this.#pages.uniform = [];
    this.#pages.readonly = [];
    this.#pages.mutable = [];
  }
}
