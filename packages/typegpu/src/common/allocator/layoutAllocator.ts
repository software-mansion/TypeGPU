import type { TgpuRoot } from '../../core/root/rootTypes.ts';
import {
  bindGroupLayout,
  type TgpuBindGroup,
  type TgpuBindGroupLayout,
  type TgpuLayoutEntry,
} from '../../tgpuBindGroupLayout.ts';
import {
  type Access,
  type AllocationRequest,
  type ArrayConstructor,
  BufferAllocation,
  arrayRequest,
  fixedRequest,
} from './bufferAllocation.ts';
import type { Allocator, ArrayAllocationOptions, BindGroupAcceptor } from './types.ts';

// ----------
// Public API
// ----------

export interface LayoutAllocatorOptions {
  /**
   * The name given to the bind group layout, shows up in generated shaders and error messages.
   * @default 'allocator'
   */
  name?: string | undefined;
}

export interface LayoutAllocator extends Allocator {
  /**
   * A bind group layout with an entry for each allocation.
   *
   * The layout is created the first time it's needed (by a shader, or by accessing
   * this property), after which no more allocations can be made.
   */
  readonly layout: TgpuBindGroupLayout;
  /**
   * A bind group that fulfills {@link LayoutAllocator.layout} with the current memory of each allocation.
   * It changes whenever an allocation has to swap its memory out (after growing past its capacity),
   * so retrieve it right before each draw/dispatch instead of holding on to it.
   */
  readonly bindGroup: TgpuBindGroup;
  /**
   * Frees every allocation made by this allocator.
   */
  destroy(): void;
}

/**
 * Instead of using fixed bindings, this allocator places every allocation in a bind group layout
 * that the user is in charge of binding. In return:
 * - resizable arrays can grow past their capacity without having to recompile any shaders,
 * - the group index can be controlled (`allocator.layout.$idx(1)`), e.g. to interop with raw WGSL.
 *
 * @example
 * ```ts
 * const allocator = common.layoutAllocator(root);
 * const cache = perlin3d.cache({ root, allocator, size: d.vec3u(10) });
 *
 * const pipeline = root.pipe(cache.inject()).createRenderPipeline({ ... });
 *
 * function frame() {
 *   pipeline
 *     .with(allocator.bindGroup) // or allocator.bind(pipeline)
 *     .withColorAttachment({ view: context })
 *     .draw(3);
 * }
 *
 * // Free to grow, the next frame picks up a new bind group
 * cache.size = d.vec3u(100);
 * ```
 */
export function layoutAllocator(root: TgpuRoot, options?: LayoutAllocatorOptions): LayoutAllocator {
  return new LayoutAllocatorImpl(root, options) as unknown as LayoutAllocator;
}

// --------------
// Implementation
// --------------

class LayoutAllocation extends BufferAllocation {
  readonly #owner: LayoutAllocatorImpl;
  readonly entry: TgpuLayoutEntry;
  /** The key of this allocation in the layout, known once the layout is created */
  key: string | undefined;

  constructor(
    root: TgpuRoot,
    owner: LayoutAllocatorImpl,
    access: Access,
    request: AllocationRequest,
  ) {
    super(root, access, request);
    this.#owner = owner;

    // Arrays are runtime-sized in the layout, which is what allows swapping their memory out
    const schema = request.kind === 'fixed' ? request.schema : request.elementSchema;
    this.entry = (
      access === 'uniform' ? { uniform: schema } : { storage: schema, access }
    ) as TgpuLayoutEntry;
  }

  get #fields(): Record<string, unknown> {
    const fields = this.#owner.layout.$ as Record<string, unknown>;
    if (this.key === undefined) {
      throw new Error(
        `${this} is not part of the layout, it was freed before the layout was created.`,
      );
    }
    return fields;
  }

  get $(): unknown {
    return this.#fields[this.key as string];
  }

  set $(value: unknown) {
    this.#fields[this.key as string] = value;
  }

  protected override grow(schema: ArrayConstructor, count: number): number {
    this.replaceBuffer(schema, count);
    this.#owner.invalidateBindGroup();
    return count;
  }

  protected override release() {
    if (this.#owner.onFree(this)) {
      super.release();
    }
  }

  destroyBuffer() {
    super.release();
  }
}

class LayoutAllocatorImpl {
  readonly #root: TgpuRoot;
  readonly #name: string;
  readonly #allocations: LayoutAllocation[] = [];
  #layout: TgpuBindGroupLayout | undefined;
  #bindGroup: TgpuBindGroup | undefined;

  constructor(root: TgpuRoot, options: LayoutAllocatorOptions | undefined) {
    this.#root = root;
    this.#name = options?.name ?? 'allocator';
  }

  #allocate(access: Access, request: AllocationRequest) {
    if (this.#layout) {
      throw new Error(
        `Cannot allocate using the '${this.#name}' layout allocator anymore, because its layout has already been created (it was either used in a shader, or accessed directly). Make all allocations up front.`,
      );
    }

    const allocation = new LayoutAllocation(this.#root, this, access, request);
    this.#allocations.push(allocation);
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

  get layout(): TgpuBindGroupLayout {
    if (this.#layout) {
      return this.#layout;
    }

    const taken = new Set<string>();
    const entries: Record<string, TgpuLayoutEntry> = {};
    for (const [idx, allocation] of this.#allocations.entries()) {
      const base = allocation.label ?? `item${idx}`;
      let key = base;
      for (let suffix = 1; taken.has(key); suffix++) {
        key = `${base}_${suffix}`;
      }
      taken.add(key);
      allocation.key = key;
      entries[key] = allocation.entry;
    }

    this.#layout = bindGroupLayout(entries).$name(this.#name);
    return this.#layout;
  }

  get bindGroup(): TgpuBindGroup {
    if (!this.#bindGroup) {
      const layout = this.layout;
      this.#bindGroup = this.#root.createBindGroup(
        layout,
        Object.fromEntries(
          this.#allocations.map((allocation) => [allocation.key, allocation.buffer]),
        ) as never,
      );
    }
    return this.#bindGroup;
  }

  bind<T extends BindGroupAcceptor<T>>(pipeline: T): T {
    return this.#allocations.length > 0 ? pipeline.with(this.bindGroup) : pipeline;
  }

  invalidateBindGroup() {
    this.#bindGroup = undefined;
  }

  /**
   * @returns whether the memory of the allocation can be released right away
   */
  onFree(allocation: LayoutAllocation): boolean {
    if (this.#layout) {
      // The entry is a part of the layout for good, so it has to keep being fulfilled
      return false;
    }
    this.#allocations.splice(this.#allocations.indexOf(allocation), 1);
    return true;
  }

  destroy() {
    // Freeing removes allocations from the list as long as the layout does not exist yet
    for (const allocation of this.#allocations.slice()) {
      allocation.free();
      allocation.destroyBuffer();
    }
    this.#allocations.length = 0;
    this.#bindGroup = undefined;
  }
}
