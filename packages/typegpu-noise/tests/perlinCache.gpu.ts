import { common, d, type TgpuRoot } from 'typegpu';
import { gpuIt } from 'typegpu-testing-utility/gpu';
import { describe, expect } from 'vitest';
import { perlin2d, perlin3d } from '../src/index.ts';

const SAMPLES = 64;

async function validated<T>(root: TgpuRoot, callback: () => T | Promise<T>): Promise<T> {
  root.device.pushErrorScope('validation');
  const result = await callback();
  const error = await root.device.popErrorScope();
  if (error) {
    throw new Error(`WebGPU validation error: ${error.message}`);
  }
  return result;
}

function expectAllClose(actual: number[], expected: number[]) {
  expect(actual.length).toBe(expected.length);
  expect(expected.some((value) => Math.abs(value) > 0.01)).toBe(true);
  for (const [idx, value] of actual.entries()) {
    expect(value).toBeCloseTo(expected[idx], 4);
  }
}

/**
 * Samples points spread over `[0, extent)` on each axis, where `extent` has to be at most `size - 1`
 * in order for the cache not to wrap around (which the uncached noise does not do).
 */
function createSamplers(root: TgpuRoot) {
  const extent = root.createUniform(d.f32, 1);
  const out = root.createMutable(d.arrayOf(d.f32, SAMPLES));

  const sample3d = (x: number) => {
    'use gpu';
    const t = d.f32(x) / SAMPLES;
    out.$[x] = perlin3d.sample(d.vec3f(t, (t * 7.3) % 1, (t * 13.7) % 1) * extent.$);
  };

  const sample2d = (x: number) => {
    'use gpu';
    const t = d.f32(x) / SAMPLES;
    out.$[x] = perlin2d.sample(d.vec2f(t, (t * 7.3) % 1) * extent.$);
  };

  return { extent, out, sample3d, sample2d };
}

const allocators = {
  default: (root: TgpuRoot) => common.defaultAllocator(root),
  dedicated: (root: TgpuRoot) => common.dedicatedAllocator(root),
  packed: (root: TgpuRoot) => common.packedAllocator(root),
  layout: (root: TgpuRoot) => common.layoutAllocator(root),
} satisfies Record<string, (root: TgpuRoot) => common.Allocator>;

for (const [name, createAllocator] of Object.entries(allocators)) {
  describe(`perlin cache using the ${name} allocator`, () => {
    gpuIt('3d: matches the uncached noise, also after resizing', async ({ root }) => {
      const { extent, out, sample3d } = createSamplers(root);
      const allocator = createAllocator(root);
      const cache = perlin3d.cache({ root, allocator, size: d.vec3u(4), capacity: 8 * 8 * 8 });

      const uncached = root.createGuardedComputePipeline(sample3d);
      const cached = root.pipe(cache.inject()).createGuardedComputePipeline(sample3d);

      await validated(root, async () => {
        for (const size of [4, 8, 3]) {
          cache.size = d.vec3u(size);
          extent.write(size - 1);

          uncached.dispatchThreads(SAMPLES);
          const expected = await out.read();
          out.write(Array.from({ length: SAMPLES }, () => 0));

          allocator.bind(cached).dispatchThreads(SAMPLES);
          expectAllClose(await out.read(), expected);
        }
      });

      cache.destroy();
    });

    gpuIt('2d: matches the uncached noise, also after resizing', async ({ root }) => {
      const { extent, out, sample2d } = createSamplers(root);
      const allocator = createAllocator(root);
      const cache = perlin2d.cache({ root, allocator, size: d.vec2u(4), capacity: 16 * 16 });

      const uncached = root.createGuardedComputePipeline(sample2d);
      const cached = root.pipe(cache.inject()).createGuardedComputePipeline(sample2d);

      await validated(root, async () => {
        for (const size of [4, 16, 5]) {
          cache.size = d.vec2u(size);
          extent.write(size - 1);

          uncached.dispatchThreads(SAMPLES);
          const expected = await out.read();
          out.write(Array.from({ length: SAMPLES }, () => 0));

          allocator.bind(cached).dispatchThreads(SAMPLES);
          expectAllClose(await out.read(), expected);
        }
      });

      cache.destroy();
    });

    gpuIt('wraps around the domain of the cache', async ({ root }) => {
      const allocator = createAllocator(root);
      const cache = perlin3d.cache({ root, allocator, size: d.vec3u(4, 4, 2) });
      const out = root.createMutable(d.vec2f);

      const pipeline = root.pipe(cache.inject()).createGuardedComputePipeline(() => {
        'use gpu';
        out.$.x = perlin3d.sample(d.vec3f(0.5, 1.25, 0.75));
        out.$.y = perlin3d.sample(d.vec3f(4.5, 5.25, 2.75));
      });

      await validated(root, async () => {
        allocator.bind(pipeline).dispatchThreads();
        const result = await out.read();
        expect(Math.abs(result.x)).toBeGreaterThan(0.001);
        expect(result.y).toBeCloseTo(result.x, 4);
      });
    });
  });
}

describe('perlin cache growth', () => {
  gpuIt('fails to grow past the capacity with fixed bindings', ({ root }) => {
    const cache = perlin3d.cache({ root, size: d.vec3u(4) });
    // Shrinking is always fine
    cache.size = d.vec3u(2);
    expect(() => {
      cache.size = d.vec3u(5);
    }).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot resize allocated-readonly:perlin3dCacheMemory to 125 elements, as only 64 were reserved and the allocator that owns it cannot swap out memory that shaders are already bound to. Either reserve more memory up front by passing a bigger 'capacity', or use an allocator with swappable bindings (e.g. common.layoutAllocator).]`,
    );
    // Left in a usable state
    expect(cache.size).toStrictEqual(d.vec3u(2));
  });

  gpuIt('grows indefinitely with the layout allocator', async ({ root }) => {
    const { extent, out, sample3d } = createSamplers(root);
    const allocator = common.layoutAllocator(root);
    const cache = perlin3d.cache({ root, allocator, size: d.vec3u(2) });

    const uncached = root.createGuardedComputePipeline(sample3d);
    const cached = root.pipe(cache.inject()).createGuardedComputePipeline(sample3d);

    await validated(root, async () => {
      for (const size of [2, 6, 24]) {
        cache.size = d.vec3u(size);
        extent.write(size - 1);

        uncached.dispatchThreads(SAMPLES);
        const expected = await out.read();

        cached.with(allocator.bindGroup).dispatchThreads(SAMPLES);
        expectAllClose(await out.read(), expected);
      }
    });
  });

  gpuIt('shares bindings between caches by default', async ({ root }) => {
    const caches = Array.from({ length: 6 }, () => perlin3d.cache({ root, size: d.vec3u(4) }));
    const cache2d = perlin2d.cache({ root, size: d.vec2u(8) });

    // 7 caches, each with a size uniform and gradient memory
    expect(common.defaultAllocator(root).stats.bindings).toBe(2);

    for (const cache of caches) {
      cache.destroy();
    }
    cache2d.destroy();
    expect(common.defaultAllocator(root).stats.bindings).toBe(0);
  });
});
