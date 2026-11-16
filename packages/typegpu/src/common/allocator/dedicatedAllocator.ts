import type { TgpuRoot } from '../../core/root/rootTypes.ts';
import {
  type Access,
  type AllocationRequest,
  arrayRequest,
  DedicatedAllocation,
  fixedRequest,
} from './bufferAllocation.ts';
import type { Allocator, ArrayAllocationOptions, BindGroupAcceptor } from './types.ts';

export interface DedicatedAllocator extends Allocator {
  /**
   * The number of allocations that have not been freed yet,
   * which is also the number of buffers (and bindings) they take up.
   */
  readonly liveAllocations: number;
  /**
   * Frees every allocation made by this allocator.
   */
  destroy(): void;
}

class DedicatedAllocatorImpl {
  readonly #root: TgpuRoot;
  readonly #live = new Set<DedicatedAllocation>();

  constructor(root: TgpuRoot) {
    this.#root = root;
  }

  #allocate(access: Access, request: AllocationRequest) {
    const allocation = new DedicatedAllocation(this.#root, access, request, (freed) =>
      this.#live.delete(freed),
    );
    this.#live.add(allocation);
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

  get liveAllocations(): number {
    return this.#live.size;
  }

  destroy() {
    for (const allocation of this.#live) {
      allocation.free();
    }
  }
}

/**
 * The most straightforward allocator, every allocation gets its own buffer and its own
 * fixed binding. Equivalent to calling `root.createUniform`, `root.createReadonly`
 * and `root.createMutable` directly.
 *
 * Use it to opt out of any kind of grouping, e.g. to rule the allocator out when debugging.
 *
 * @example
 * ```ts
 * const allocator = common.dedicatedAllocator(root);
 * const cache = perlin3d.cache({ root, allocator, size: d.vec3u(10) });
 * ```
 */
export function dedicatedAllocator(root: TgpuRoot): DedicatedAllocator {
  return new DedicatedAllocatorImpl(root) as unknown as DedicatedAllocator;
}
