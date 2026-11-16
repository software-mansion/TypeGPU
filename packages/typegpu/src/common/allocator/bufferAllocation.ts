import type { TgpuBuffer } from '../../core/buffer/buffer.ts';
import type { TgpuRoot } from '../../core/root/rootTypes.ts';
import { arrayOf } from '../../data/array.ts';
import { isData } from '../../data/dataTypes.ts';
import { strideOf } from '../../data/schemaMemoryLayout.ts';
import { sizeOf } from '../../data/sizeOf.ts';
import type { AnyWgslData, WgslArray } from '../../data/wgslTypes.ts';
import { roundUp } from '../../mathUtils.ts';
import { getName, setName } from '../../shared/meta.ts';
import { $getNameForward, $internal } from '../../shared/symbols.ts';
import type { ArrayAllocationOptions } from './types.ts';

export type Access = 'uniform' | 'readonly' | 'mutable';
export type ArrayConstructor = (count: number) => WgslArray;

/**
 * What was requested from an allocator, normalized.
 */
export type AllocationRequest =
  | { kind: 'fixed'; schema: AnyWgslData; initial: unknown }
  | { kind: 'array'; elementSchema: ArrayConstructor; count: number; capacity: number };

export function fixedRequest(schema: unknown, initial: unknown): AllocationRequest {
  if (!isData(schema)) {
    throw new Error(`Expected a schema to allocate memory for, got ${String(schema)}.`);
  }
  return { kind: 'fixed', schema: schema as AnyWgslData, initial };
}

export function arrayRequest(
  elementSchema: unknown,
  options: ArrayAllocationOptions,
): AllocationRequest {
  if (!isData(elementSchema)) {
    throw new Error(
      `Expected the schema of an array element to allocate memory for, got ${String(elementSchema)}.`,
    );
  }

  const count = options.count;
  const capacity = options.capacity ?? Math.max(count, 1);
  if (!Number.isInteger(count) || count < 0 || !Number.isInteger(capacity) || capacity < 1) {
    throw new Error(
      `Invalid array allocation: count=${count}, capacity=${capacity}. Expected a non-negative integer count, and a positive integer capacity.`,
    );
  }
  if (count > capacity) {
    throw new Error(
      `Cannot allocate an array of ${count} elements with a capacity of ${capacity}.`,
    );
  }

  return {
    kind: 'array',
    elementSchema: arrayOf(elementSchema as AnyWgslData) as ArrayConstructor,
    count,
    capacity,
  };
}

/**
 * The schema describing all of the memory that has to be reserved for a request.
 */
export function reservedSchemaOf(request: AllocationRequest): AnyWgslData {
  return request.kind === 'fixed'
    ? request.schema
    : (request.elementSchema(request.capacity) as AnyWgslData);
}

export function copyBytes(
  root: TgpuRoot,
  source: GPUBuffer,
  destination: GPUBuffer,
  destinationOffset: number,
  size: number,
) {
  const encoder = root.device.createCommandEncoder();
  encoder.copyBufferToBuffer(source, 0, destination, destinationOffset, roundUp(size, 4));
  root.device.queue.submit([encoder.finish()]);
}

/**
 * Functionality shared by every allocation, no matter how it's backed.
 */
export abstract class AllocationBase {
  readonly [$internal] = true;
  readonly access: Access;

  #arraySchema: ArrayConstructor | undefined;
  #sizedSchema: AnyWgslData;
  #count: number | undefined;
  #capacity: number | undefined;
  #freed = false;
  #label: string | undefined;

  constructor(access: Access, request: AllocationRequest) {
    this.access = access;
    if (request.kind === 'array') {
      this.#arraySchema = request.elementSchema;
      this.#count = request.count;
      this.#capacity = request.capacity;
      this.#sizedSchema = request.elementSchema(Math.max(request.count, 1)) as AnyWgslData;
    } else {
      this.#sizedSchema = request.schema;
    }
  }

  get dataType(): AnyWgslData {
    return this.#sizedSchema;
  }

  get freed(): boolean {
    return this.#freed;
  }

  $name(label: string): this {
    this.#label = label;
    setName(this, label);
    this.onRename(label);
    return this;
  }

  /**
   * The name given through `$name` (explicitly, or by the build plugin).
   *
   * Names that TypeGPU infers while generating a shader are left out on purpose, because they
   * show up one by one in the middle of that process, after names have already been decided on.
   */
  get label(): string | undefined {
    return this.#label;
  }

  // -- Resizable

  get count(): number {
    return this.#requireArray('count').count;
  }

  get capacity(): number {
    return this.#requireArray('capacity').capacity;
  }

  resize(count: number): void {
    this.assertAlive();
    const array = this.#requireArray('resize');
    if (!Number.isInteger(count) || count < 0) {
      throw new Error(`Cannot resize ${this} to ${count} elements.`);
    }

    if (count > array.capacity) {
      // Subclasses either swap the memory, or throw
      this.#capacity = this.grow(array.schema, count);
    }

    this.#count = count;
    this.#sizedSchema = array.schema(Math.max(count, 1)) as AnyWgslData;
  }

  #requireArray(what: string) {
    if (this.#arraySchema === undefined) {
      throw new Error(
        `'${what}' is only available on resizable arrays, e.g. allocator.allocateReadonlyArray(d.f32, { count: 8 }).`,
      );
    }
    return {
      schema: this.#arraySchema,
      count: this.#count as number,
      capacity: this.#capacity as number,
    };
  }

  /**
   * How many bytes are in use right now. Smaller than the amount
   * of reserved bytes for arrays that are below their capacity.
   */
  protected get usedByteSize(): number {
    return this.#arraySchema
      ? (this.#count as number) * strideOf(this.#sizedSchema as WgslArray)
      : sizeOf(this.#sizedSchema);
  }

  protected get isArray(): boolean {
    return this.#arraySchema !== undefined;
  }

  protected assertAlive() {
    if (this.#freed) {
      throw new Error(`Cannot use ${this}, it has already been freed.`);
    }
  }

  protected assertFits(source: TgpuBuffer<AnyWgslData>) {
    const available = sizeOf(source.dataType);
    if (available < this.usedByteSize) {
      throw new Error(
        `Cannot copy from ${source} into ${this}, it holds ${available} bytes while ${this.usedByteSize} are required.`,
      );
    }
  }

  free(): void {
    if (this.#freed) {
      return;
    }
    this.#freed = true;
    this.release();
  }

  toString(): string {
    return `allocated-${this.access}:${getName(this) ?? '<unnamed>'}`;
  }

  /**
   * Called when the allocation has to hold more elements than it has reserved memory for.
   * @returns the new capacity
   */
  protected grow(_schema: ArrayConstructor, count: number): number {
    throw new Error(
      `Cannot resize ${this} to ${count} elements, as only ${this.#capacity} were reserved and the allocator that owns it cannot swap out memory that shaders are already bound to. Either reserve more memory up front by passing a bigger 'capacity', or use an allocator with swappable bindings (e.g. common.layoutAllocator).`,
    );
  }

  protected onRename(_label: string): void {}
  protected abstract release(): void;
}

/**
 * An allocation that owns a whole buffer.
 */
export abstract class BufferAllocation extends AllocationBase {
  protected readonly root: TgpuRoot;
  #buffer: TgpuBuffer<AnyWgslData>;

  constructor(root: TgpuRoot, access: Access, request: AllocationRequest) {
    super(access, request);
    this.root = root;
    this.#buffer = this.makeBuffer(
      reservedSchemaOf(request),
      request.kind === 'fixed' ? request.initial : undefined,
    );
  }

  get buffer(): TgpuBuffer<AnyWgslData> {
    return this.#buffer;
  }

  /**
   * The allocation is named after its buffer, and vice versa.
   */
  get [$getNameForward](): TgpuBuffer<AnyWgslData> {
    return this.#buffer;
  }

  protected makeBuffer(schema: AnyWgslData, initial?: unknown): TgpuBuffer<AnyWgslData> {
    return this.root
      .createBuffer(schema as never, initial as never)
      .$usage(
        (this.access === 'uniform' ? 'uniform' : 'storage') as never,
      ) as unknown as TgpuBuffer<AnyWgslData>;
  }

  /**
   * Destroys the current buffer, and puts a new one that holds `capacity` elements in its place.
   */
  protected replaceBuffer(schema: ArrayConstructor, capacity: number) {
    const name = getName(this.#buffer);
    this.#buffer.destroy();
    this.#buffer = this.makeBuffer(schema(capacity) as AnyWgslData);
    if (name) {
      this.#buffer.$name(name);
    }
  }

  protected override onRename(label: string) {
    this.#buffer.$name(label);
  }

  write(data: unknown): void {
    this.assertAlive();
    this.#buffer.write(data as never);
  }

  patch(data: unknown): void {
    this.assertAlive();
    this.#buffer.patch(data as never);
  }

  async read(): Promise<unknown> {
    this.assertAlive();
    const value = await this.#buffer.read();
    return this.isArray ? (value as unknown[]).slice(0, this.count) : value;
  }

  copyFrom(source: TgpuBuffer<AnyWgslData>): void {
    this.assertAlive();
    this.assertFits(source);
    copyBytes(this.root, source.buffer, this.#buffer.buffer, 0, this.usedByteSize);
  }

  protected release() {
    this.#buffer.destroy();
  }
}

/**
 * An allocation that owns a whole buffer, and has a fixed binding to go along with it.
 */
export class DedicatedAllocation extends BufferAllocation {
  readonly #onRelease: ((allocation: DedicatedAllocation) => void) | undefined;

  constructor(
    root: TgpuRoot,
    access: Access,
    request: AllocationRequest,
    onRelease?: (allocation: DedicatedAllocation) => void,
  ) {
    super(root, access, request);
    this.#onRelease = onRelease;
  }

  get #binding(): { $: unknown } {
    return this.buffer.as(this.access as never);
  }

  get $(): unknown {
    return this.#binding.$;
  }

  set $(value: unknown) {
    this.#binding.$ = value;
  }

  protected override release() {
    super.release();
    this.#onRelease?.(this);
  }
}
