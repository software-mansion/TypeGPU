import { common, d, tgpu, type TgpuRoot } from 'typegpu';
import { gpuIt } from 'typegpu-testing-utility/gpu';
import { describe, expect } from 'vitest';

/**
 * Fails the test if the callback causes a validation error on a real device.
 */
async function validated<T>(root: TgpuRoot, callback: () => T | Promise<T>): Promise<T> {
  root.device.pushErrorScope('validation');
  const result = await callback();
  const error = await root.device.popErrorScope();
  if (error) {
    throw new Error(`WebGPU validation error: ${error.message}`);
  }
  return result;
}

const Light = d.struct({
  color: d.vec3f,
  intensity: d.f32,
});

const allocators = {
  dedicated: (root: TgpuRoot) => common.dedicatedAllocator(root),
  packed: (root: TgpuRoot) => common.packedAllocator(root),
  layout: (root: TgpuRoot) => common.layoutAllocator(root),
  'scoped(packed)': (root: TgpuRoot) => common.scopedAllocator(common.packedAllocator(root)),
} satisfies Record<string, (root: TgpuRoot) => common.Allocator>;

for (const [name, createAllocator] of Object.entries(allocators)) {
  describe(`${name} allocator on a real device`, () => {
    gpuIt('round-trips values written from the CPU', async ({ root }) => {
      const allocator = createAllocator(root);
      const scale = allocator.allocateUniform(d.f32, 2);
      const light = allocator.allocateUniform(Light, { color: d.vec3f(1, 2, 3), intensity: 4 });
      const table = allocator.allocateReadonly(d.arrayOf(d.u32, 4), [1, 2, 3, 4]);
      const state = allocator.allocateMutable(d.vec2f);

      await validated(root, async () => {
        state.write(d.vec2f(5, 6));
        light.patch({ intensity: 8 });
        table.patch({ 2: 30 });

        expect(await scale.read()).toBe(2);
        expect(await light.read()).toStrictEqual({ color: d.vec3f(1, 2, 3), intensity: 8 });
        expect(await table.read()).toStrictEqual([1, 2, 30, 4]);
        expect(await state.read()).toStrictEqual(d.vec2f(5, 6));
      });
    });

    gpuIt('exposes allocations to shaders', async ({ root }) => {
      const allocator = createAllocator(root);
      const scale = allocator.allocateUniform(d.f32, 2);
      const light = allocator.allocateUniform(Light, { color: d.vec3f(1, 2, 3), intensity: 4 });
      const weights = allocator.allocateUniform(d.arrayOf(d.vec4f, 2), [
        d.vec4f(1, 0, 0, 0),
        d.vec4f(0, 10, 0, 0),
      ]);
      const table = allocator.allocateReadonly(d.arrayOf(d.u32, 4), [1, 2, 3, 4]);
      const result = allocator.allocateMutable(d.arrayOf(d.f32, 4));
      const total = allocator.allocateMutable(d.f32, 100);

      const pipeline = root.createGuardedComputePipeline((x) => {
        'use gpu';
        const weight = (weights.$[0] as d.v4f).x + (weights.$[1] as d.v4f).y;
        result.$[x] =
          d.f32(table.$[x] as number) * scale.$ * light.$.intensity + light.$.color.z + weight;
        if (x === 0) {
          total.$ += 1;
        }
      });

      await validated(root, async () => {
        allocator.bind(pipeline).dispatchThreads(4);
        // 1 * 2 * 4 + 3 + 11, ...
        expect(await result.read()).toStrictEqual([22, 30, 38, 46]);
        expect(await total.read()).toBe(101);

        scale.write(1);
        allocator.bind(pipeline).dispatchThreads(4);
        expect(await result.read()).toStrictEqual([18, 22, 26, 30]);
        expect(await total.read()).toBe(102);
      });
    });

    gpuIt('copies data computed on the GPU into allocations', async ({ root }) => {
      const allocator = createAllocator(root);
      // Making sure the destination does not start at the beginning of a page
      allocator.allocateReadonly(d.vec3f);
      const squares = allocator.allocateReadonly(d.arrayOf(d.u32, 8));
      const sum = allocator.allocateMutable(d.u32);

      const scratch = root.createBuffer(d.arrayOf(d.u32, 8)).$usage('storage');
      const scratchMutable = scratch.as('mutable');
      const fill = root.createGuardedComputePipeline((x) => {
        'use gpu';
        scratchMutable.$[x] = x * x;
      });

      const consume = root.createGuardedComputePipeline(() => {
        'use gpu';
        let acc = d.u32(0);
        for (let i = 0; i < 8; i++) {
          acc += squares.$[i] as number;
        }
        sum.$ = acc;
      });

      await validated(root, async () => {
        fill.dispatchThreads(8);
        squares.copyFrom(scratch);
        scratch.destroy();

        allocator.bind(consume).dispatchThreads();
        expect(await squares.read()).toStrictEqual([0, 1, 4, 9, 16, 25, 36, 49]);
        expect(await sum.read()).toBe(140);
      });
    });

    gpuIt('resizes arrays within their capacity', async ({ root }) => {
      const allocator = createAllocator(root);
      const values = allocator.allocateReadonlyArray(d.f32, { count: 2, capacity: 6 });
      const count = allocator.allocateUniform(d.u32, 2);
      const sum = allocator.allocateMutable(d.f32);

      const pipeline = root.createGuardedComputePipeline(() => {
        'use gpu';
        let acc = d.f32(0);
        for (let i = d.u32(0); i < count.$; i++) {
          acc += values.$[i] as number;
        }
        sum.$ = acc;
      });

      await validated(root, async () => {
        values.write([1, 2]);
        allocator.bind(pipeline).dispatchThreads();
        expect(await sum.read()).toBe(3);
        expect(await values.read()).toStrictEqual([1, 2]);

        values.resize(6);
        count.write(6);
        values.write([1, 2, 3, 4, 5, 6]);
        allocator.bind(pipeline).dispatchThreads();
        expect(values.count).toBe(6);
        expect(await sum.read()).toBe(21);
      });
    });
  });
}

describe('packed allocator on a real device', () => {
  gpuIt('uses a single binding per kind of access', async ({ root }) => {
    const allocator = common.packedAllocator(root);
    const uniforms = Array.from({ length: 20 }, (_, i) => allocator.allocateUniform(d.f32, i));
    const tables = Array.from({ length: 12 }, (_, i) =>
      allocator.allocateReadonly(d.arrayOf(d.f32, 2), [i, i]),
    );
    const sum = allocator.allocateMutable(d.f32);

    const pipeline = root.createGuardedComputePipeline(() => {
      'use gpu';
      let acc = d.f32(0);
      for (const uniform of tgpu.unroll(uniforms)) {
        acc += uniform.$;
      }
      for (const table of tgpu.unroll(tables)) {
        acc += table.$[1] as number;
      }
      sum.$ = acc;
    });

    await validated(root, async () => {
      pipeline.dispatchThreads();
      // 20 uniforms and 12 storage buffers would not fit within the default limits (12 and 8)
      expect(await sum.read()).toBe(190 + 66);
    });
    expect(allocator.stats.bindings).toBe(3);
  });

  gpuIt('keeps allocating after shaders have been compiled', async ({ root }) => {
    const allocator = common.packedAllocator(root);
    const a = allocator.allocateUniform(d.f32, 1);
    const out = allocator.allocateMutable(d.vec2f);

    const first = root.createGuardedComputePipeline(() => {
      'use gpu';
      out.$.x = a.$;
    });

    await validated(root, async () => {
      first.dispatchThreads();
      expect(await out.read()).toStrictEqual(d.vec2f(1, 0));

      // The first pipeline is already compiled against a struct that only has `a` in it
      const b = allocator.allocateUniform(d.vec3f, d.vec3f(2, 3, 4));
      const second = root.createGuardedComputePipeline(() => {
        'use gpu';
        out.$.y = a.$ + b.$.z;
      });

      second.dispatchThreads();
      expect(await out.read()).toStrictEqual(d.vec2f(1, 5));

      a.write(10);
      first.dispatchThreads();
      second.dispatchThreads();
      expect(await out.read()).toStrictEqual(d.vec2f(10, 14));
    });

    expect(allocator.stats.bindings).toBe(2);
  });

  gpuIt('reuses freed memory', async ({ root }) => {
    const allocator = common.packedAllocator(root);
    const a = allocator.allocateUniform(d.f32, 1);
    allocator.allocateUniform(d.f32, 2);
    const usedBefore = allocator.stats.pages[0]?.used;

    await validated(root, async () => {
      a.free();
      const c = allocator.allocateUniform(d.f32);
      // Zeroed, even though the memory used to hold a different value
      expect(await c.read()).toBe(0);
      c.write(3);
      expect(await c.read()).toBe(3);
    });

    expect(allocator.stats.pages[0]?.used).toBe(usedBefore);
    expect(allocator.stats.pages[0]?.liveAllocations).toBe(2);
  });
});

describe('layout allocator on a real device', () => {
  gpuIt('grows arrays past their capacity without recompiling', async ({ root }) => {
    const allocator = common.layoutAllocator(root);
    const values = allocator.allocateReadonlyArray(d.f32, { count: 2 });
    const count = allocator.allocateUniform(d.u32, 2);
    const sum = allocator.allocateMutable(d.f32);

    const pipeline = root.createGuardedComputePipeline(() => {
      'use gpu';
      let acc = d.f32(0);
      for (let i = d.u32(0); i < count.$; i++) {
        acc += values.$[i] as number;
      }
      sum.$ = acc;
    });

    await validated(root, async () => {
      values.write([1, 2]);
      pipeline.with(allocator.bindGroup).dispatchThreads();
      expect(await sum.read()).toBe(3);

      values.resize(100);
      count.write(100);
      values.write(Array.from({ length: 100 }, (_, i) => i));
      pipeline.with(allocator.bindGroup).dispatchThreads();
      expect(values.capacity).toBe(100);
      expect(await sum.read()).toBe(4950);
    });
  });
});
