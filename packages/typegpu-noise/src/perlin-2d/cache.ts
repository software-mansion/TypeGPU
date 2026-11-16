import {
  tgpu,
  common,
  d,
  type Configurable,
  type TgpuFn,
  type TgpuGuardedComputePipeline,
  type TgpuRoot,
} from 'typegpu';
import { allEq } from 'typegpu/std';
import { computeJunctionGradient, getJunctionGradientSlot } from './algorithm.ts';

const MemorySchema = d.arrayOf(d.vec2f);

export interface Perlin2DCacheOptions {
  /**
   * The root to use for computing the gradients.
   */
  root: TgpuRoot;
  /**
   * The size of the cache. Can be changed later through {@link Perlin2DCache.size}
   */
  size: d.v2u;
  /**
   * Decides where the memory of the cache lives, and how shaders get access to it.
   * @default common.defaultAllocator(root)
   */
  allocator?: common.Allocator | undefined;
  /**
   * The number of junctions to reserve memory for (`size.x * size.y` for the biggest
   * expected size). Resizing within the capacity works with every allocator.
   * @default The number of junctions in the initial `size`
   */
  capacity?: number | undefined;
}

export interface Perlin2DCache {
  readonly getJunctionGradient: TgpuFn<(pos: d.Vec2i) => d.Vec2f>;
  /**
   * The domain of the cache, can be changed at any time without recompiling shaders.
   *
   * Growing past the reserved capacity is only possible when using an allocator
   * that can swap memory out (e.g. `common.layoutAllocator`).
   */
  size: d.v2u;
  destroy(): void;
  inject(): (cfg: Configurable) => Configurable;
}

// The gradients are computed using resources that are private to the cache,
// and only then copied into memory given to us by the allocator.
const fillLayout = tgpu.bindGroupLayout({
  size: { uniform: d.vec2u },
  memory: { storage: MemorySchema, access: 'mutable' },
});

const fill = (x: number, y: number) => {
  'use gpu';
  const size = fillLayout.$.size;
  const idx = x + y * size.x;

  fillLayout.$.memory[idx] = computeJunctionGradient(d.vec2i(x, y));
};

const fillPipelines = new WeakMap<TgpuRoot, TgpuGuardedComputePipeline<[number, number]>>();

function getFillPipeline(root: TgpuRoot) {
  let pipeline = fillPipelines.get(root);
  if (!pipeline) {
    pipeline = root.createGuardedComputePipeline(fill);
    fillPipelines.set(root, pipeline);
  }
  return pipeline;
}

const junctionCount = (size: d.v2u) => size.x * size.y;

/**
 * A cache for perlin noise generation, which reduces the amount of redundant calculations
 * if sampling is done more than once.
 *
 * --- Basic usage
 * @example
 * ```ts
 * const mainFragment = tgpu.fragmentFn({ out: d.vec4f })(() => {
 *   const n = perlin2d.sample(d.vec2f(1.1, 2.2));
 *   // ...
 * });
 *
 * const cache = perlin2d.cache({ root, size: d.vec2u(10, 10) });
 * const pipeline = root
 *   // Plugging the cache into the pipeline
 *   .pipe(cache.inject())
 *   // ...
 *   .createRenderPipeline({
 *     // ...
 *   });
 * ```
 *
 * --- Wrapped coordinates
 *
 * If the noise generator samples outside of the bounds of this cache, the space is wrapped around.
 * @example
 * ```ts
 * const cache = perlin2d.cache({ root, size: d.vec2u(10, 10) });
 * // ...
 * const value = perlin2d.sample(d.vec2f(0.5, 0));
 * const wrappedValue = perlin2d.sample(d.vec2f(10.5, 0)); // the same as `value`!
 * ```
 *
 * --- Changing the size
 *
 * The domain can be changed at runtime, without having to recompile any shaders.
 * By default, there is only enough memory to shrink it, pass in a `capacity` to reserve more.
 * @example
 * ```ts
 * const cache = perlin2d.cache({ root, size: d.vec2u(10, 10), capacity: 100 * 100 });
 * cache.size = d.vec2u(100, 100);
 * ```
 *
 * --- Custom allocators
 *
 * The cache asks an allocator for memory, and by default it's the one shared by all libraries
 * that use the same root, so that they take up as few bindings as possible. To bind the cache
 * manually instead (and to be able to grow it indefinitely), pass in a `common.layoutAllocator`.
 * @example
 * ```ts
 * const allocator = common.layoutAllocator(root);
 * const cache = perlin2d.cache({ root, allocator, size: d.vec2u(10, 10) });
 * // ...
 * pipeline
 *   .with(allocator.bindGroup)
 *   // ...
 *   .draw(3);
 * ```
 */
export function cache(options: Perlin2DCacheOptions): Perlin2DCache {
  const { root, allocator = common.defaultAllocator(root) } = options;
  let size = options.size;

  const scope = common.scopedAllocator(allocator);
  const sizeUniform = scope.allocateUniform(d.vec2u, size).$name('perlin2dCacheSize');
  const memory = scope
    .allocateReadonlyArray(d.vec2f, { count: junctionCount(size), capacity: options.capacity })
    .$name('perlin2dCacheMemory');

  const recompute = () => {
    const scratchSize = root.createBuffer(d.vec2u, size).$usage('uniform');
    const scratchMemory = root.createBuffer(MemorySchema(junctionCount(size))).$usage('storage');

    getFillPipeline(root)
      .with(root.createBindGroup(fillLayout, { size: scratchSize, memory: scratchMemory }))
      .dispatchThreads(size.x, size.y);
    memory.copyFrom(scratchMemory);

    scratchSize.destroy();
    scratchMemory.destroy();
  };

  recompute();

  const getJunctionGradient = tgpu.fn(
    [d.vec2i],
    d.vec2f,
  )((pos) => {
    'use gpu';
    const size = d.vec2i(sizeUniform.$);
    const x = ((pos.x % size.x) + size.x) % size.x;
    const y = ((pos.y % size.y) + size.y) % size.y;

    return memory.$[x + y * size.x] as d.v2f;
  });

  return {
    getJunctionGradient,

    get size() {
      return size;
    },
    set size(value: d.v2u) {
      if (allEq(size, value)) {
        // Nothing to update
        return;
      }
      // Throws if the allocator is not able to fit the new size
      memory.resize(junctionCount(value));
      size = value;
      sizeUniform.write(size);
      recompute();
    },

    destroy() {
      scope.destroy();
    },

    inject: () => (cfg) => cfg.with(getJunctionGradientSlot, getJunctionGradient),
  };
}
