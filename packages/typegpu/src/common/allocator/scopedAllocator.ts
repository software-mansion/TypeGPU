import type { Allocation, Allocator, ArrayAllocationOptions, BindGroupAcceptor } from './types.ts';

export interface ScopedAllocator extends Allocator {
  /**
   * Frees every allocation made through this scope.
   * The allocator this scope was created from is left untouched.
   */
  destroy(): void;
}

class ScopedAllocatorImpl {
  readonly #parent: Allocator;
  #allocations: Allocation[] = [];

  constructor(parent: Allocator) {
    this.#parent = parent;
  }

  #track<T>(allocation: T): T {
    this.#allocations.push(allocation as Allocation);
    return allocation;
  }

  allocateUniform(schema: never, initial?: never) {
    return this.#track(this.#parent.allocateUniform(schema, initial));
  }

  allocateReadonly(schema: never, initial?: never) {
    return this.#track(this.#parent.allocateReadonly(schema, initial));
  }

  allocateMutable(schema: never, initial?: never) {
    return this.#track(this.#parent.allocateMutable(schema, initial));
  }

  allocateReadonlyArray(elementSchema: never, options: ArrayAllocationOptions) {
    return this.#track(this.#parent.allocateReadonlyArray(elementSchema, options));
  }

  allocateMutableArray(elementSchema: never, options: ArrayAllocationOptions) {
    return this.#track(this.#parent.allocateMutableArray(elementSchema, options));
  }

  bind<T extends BindGroupAcceptor<T>>(pipeline: T): T {
    return this.#parent.bind(pipeline);
  }

  destroy() {
    for (const allocation of this.#allocations) {
      allocation.free();
    }
    this.#allocations = [];
  }
}

/**
 * Keeps track of everything allocated through it, so that it can all be freed with a single call.
 * Works on top of any other allocator.
 *
 * @example
 * ```ts
 * function lib({ root, allocator = common.defaultAllocator(root) }: LibOptions) {
 *   const scope = common.scopedAllocator(allocator);
 *   const time = scope.allocateUniform(d.f32);
 *   const palette = scope.allocateReadonly(d.arrayOf(d.vec3f, 16));
 *
 *   return {
 *     // ...
 *     destroy: () => scope.destroy(),
 *   };
 * }
 * ```
 */
export function scopedAllocator(parent: Allocator): ScopedAllocator {
  return new ScopedAllocatorImpl(parent) as unknown as ScopedAllocator;
}
