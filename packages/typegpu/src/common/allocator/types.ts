import type { TgpuBuffer } from '../../core/buffer/buffer.ts';
import type { ValidateStorageSchema, ValidateUniformSchema } from '../../core/root/rootTypes.ts';
import type { AnyWgslData, BaseData, WgslArray } from '../../data/wgslTypes.ts';
import type { TgpuNamable } from '../../shared/meta.ts';
import type { Infer, InferGPU, InferInput, InferPatch, MemIdentity } from '../../shared/repr.ts';
import type { TgpuBindGroup } from '../../tgpuBindGroupLayout.ts';

// ----------
// Allocations
// ----------

/**
 * A typed piece of GPU memory handed out by an {@link Allocator}.
 *
 * It's the allocator-agnostic counterpart of `TgpuUniform`, `TgpuReadonly` and `TgpuMutable`.
 * The only thing it does not expose is the buffer backing it, because there might not be
 * a buffer that is dedicated to just this allocation (see `common.packedAllocator`).
 */
export interface Allocated<TData extends BaseData> extends TgpuNamable {
  /**
   * How shaders see this memory:
   * - `'uniform'` - `var<uniform>`
   * - `'readonly'` - `var<storage, read>`
   * - `'mutable'` - `var<storage, read_write>`
   *
   * An allocation is bound with exactly one access mode in every shader that uses it,
   * which is what allows allocators to freely group allocations together.
   */
  readonly access: 'uniform' | 'readonly' | 'mutable';
  readonly dataType: TData;

  write(data: InferInput<TData>): void;
  patch(data: InferPatch<TData>): void;
  read(): Promise<Infer<TData>>;

  /**
   * Copies the contents of `source` into this allocation, entirely on the GPU.
   * This is how `'uniform'` and `'readonly'` allocations get populated with
   * values computed by a shader (compute into a scratch buffer, then copy).
   */
  copyFrom(source: TgpuBuffer<MemIdentity<TData>>): void;

  /**
   * Returns the memory to the allocator. Shaders that still reference this
   * allocation will read whatever ends up being stored there next.
   *
   * Safe to call more than once.
   */
  free(): void;
}

export interface AllocatedUniform<TData extends BaseData> extends Allocated<TData> {
  readonly access: 'uniform';
  /** Accessible on the GPU */
  readonly $: InferGPU<TData>;
}

export interface AllocatedReadonly<TData extends BaseData> extends Allocated<TData> {
  readonly access: 'readonly';
  /** Accessible on the GPU */
  readonly $: InferGPU<TData>;
}

export interface AllocatedMutable<TData extends BaseData> extends Allocated<TData> {
  readonly access: 'mutable';
  /** Accessible on the GPU */
  $: InferGPU<TData>;
}

export type Allocation<TData extends BaseData = BaseData> =
  | AllocatedUniform<TData>
  | AllocatedReadonly<TData>
  | AllocatedMutable<TData>;

// ----------
// Resizable arrays
// ----------

export interface ArrayAllocationOptions {
  /**
   * The number of elements the array starts out with.
   */
  count: number;
  /**
   * The number of elements to reserve memory for. Resizing within the capacity
   * is supported by every allocator, because nothing has to be rebound.
   * @default count
   */
  capacity?: number | undefined;
}

/**
 * An array allocation that can change its element count after shaders that use it have been compiled.
 */
export interface Resizable {
  /** The number of elements currently in use. */
  readonly count: number;
  /** The number of elements that fit in the memory reserved right now. */
  readonly capacity: number;
  /**
   * Changes the number of elements. The contents are unspecified afterwards, and should be rewritten.
   *
   * Always succeeds for `count <= capacity`. Growing past the capacity requires the allocator to
   * swap the underlying memory, which only allocators with swappable bindings
   * (like `common.layoutAllocator`) are capable of. Others throw an error.
   */
  resize(count: number): void;
}

export type AllocatedReadonlyArray<TElement extends BaseData> = AllocatedReadonly<
  WgslArray<TElement>
> &
  Resizable;

export type AllocatedMutableArray<TElement extends BaseData> = AllocatedMutable<
  WgslArray<TElement>
> &
  Resizable;

// ----------
// Allocator
// ----------

/**
 * Anything that accepts bind groups before being executed (render, compute and guarded compute pipelines).
 */
export interface BindGroupAcceptor<TSelf> {
  with(bindGroup: TgpuBindGroup): TSelf;
}

/**
 * Hands out GPU memory, and decides how that memory is backed and bound.
 *
 * Libraries should allocate every resource that is referenced by the shader code they export
 * through an allocator given to them by the user, instead of reaching for `root.createUniform` and friends.
 * That way, the user is in control of how many bindings all of the libraries take up combined.
 *
 * @example
 * ```ts
 * interface LibOptions {
 *   root: TgpuRoot;
 *   allocator?: common.Allocator | undefined;
 * }
 *
 * function lib({ root, allocator = common.defaultAllocator(root) }: LibOptions) {
 *   const time = allocator.allocateUniform(d.f32);
 *
 *   return {
 *     getTime: () => {
 *       'use gpu';
 *       return time.$;
 *     },
 *     update: (seconds: number) => time.write(seconds),
 *     destroy: () => time.free(),
 *   };
 * }
 * ```
 */
export interface Allocator {
  /**
   * Allocates memory that's read-only on the GPU, optimized for small data.
   */
  allocateUniform<TData extends AnyWgslData>(
    schema: ValidateUniformSchema<TData>,
    initial?: InferInput<NoInfer<TData>>,
  ): AllocatedUniform<TData>;

  /**
   * Allocates memory that's read-only on the GPU, optimized for large data.
   */
  allocateReadonly<TData extends AnyWgslData>(
    schema: ValidateStorageSchema<TData>,
    initial?: InferInput<NoInfer<TData>>,
  ): AllocatedReadonly<TData>;

  /**
   * Allocates memory that can be mutated in-place on the GPU.
   */
  allocateMutable<TData extends AnyWgslData>(
    schema: ValidateStorageSchema<TData>,
    initial?: InferInput<NoInfer<TData>>,
  ): AllocatedMutable<TData>;

  /**
   * Allocates an array that's read-only on the GPU, and whose
   * element count can be changed after shaders have been compiled.
   *
   * @param elementSchema The type of each element.
   */
  allocateReadonlyArray<TElement extends AnyWgslData>(
    elementSchema: ValidateStorageSchema<TElement>,
    options: ArrayAllocationOptions,
  ): AllocatedReadonlyArray<TElement>;

  /**
   * Allocates an array that can be mutated in-place on the GPU, and whose
   * element count can be changed after shaders have been compiled.
   *
   * @param elementSchema The type of each element.
   */
  allocateMutableArray<TElement extends AnyWgslData>(
    elementSchema: ValidateStorageSchema<TElement>,
    options: ArrayAllocationOptions,
  ): AllocatedMutableArray<TElement>;

  /**
   * Provides `pipeline` with everything it needs in order to access the allocations
   * of this allocator. Allocator-agnostic code (e.g. a library that runs its own pipelines)
   * should pass every pipeline that uses allocations through this function right before executing it.
   *
   * Allocators that use fixed bindings return `pipeline` as is.
   *
   * @example
   * ```ts
   * allocator.bind(pipeline).dispatchWorkgroups(1);
   * ```
   */
  bind<T extends BindGroupAcceptor<T>>(pipeline: T): T;
}
