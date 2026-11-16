import type { TgpuRoot } from '../../core/root/rootTypes.ts';
import { type PackedAllocator, packedAllocator } from './packedAllocator.ts';

const defaultAllocators = new WeakMap<TgpuRoot, PackedAllocator>();

/**
 * The allocator that libraries fall back to when they are not given one explicitly.
 *
 * There is one per root (calling this function again returns the same allocator), which means
 * that libraries that know nothing about each other still end up sharing bindings by default.
 * To isolate a library from the rest, give it a new allocator (e.g. `common.packedAllocator(root)`).
 *
 * @example
 * ```ts
 * function lib({ root, allocator = common.defaultAllocator(root) }: LibOptions) {
 *   const time = allocator.allocateUniform(d.f32);
 *   // ...
 * }
 * ```
 */
export function defaultAllocator(root: TgpuRoot): PackedAllocator {
  let allocator = defaultAllocators.get(root);
  if (!allocator) {
    allocator = packedAllocator(root);
    defaultAllocators.set(root, allocator);
  }
  return allocator;
}
