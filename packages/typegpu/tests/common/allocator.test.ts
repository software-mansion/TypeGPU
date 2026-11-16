import { describe, expect, expectTypeOf, vi } from 'vitest';
import { it } from 'typegpu-testing-utility';
import { common, d, tgpu, type TgpuRoot } from 'typegpu';

const Light = d.struct({
  color: d.vec3f,
  intensity: d.f32,
});

describe('common.dedicatedAllocator', () => {
  it('gives each allocation its own binding', ({ root }) => {
    const allocator = common.dedicatedAllocator(root);
    const time = allocator.allocateUniform(d.f32);
    const light = allocator.allocateUniform(Light);
    const table = allocator.allocateReadonly(d.arrayOf(d.u32, 4));
    const state = allocator.allocateMutable(d.vec2f);

    const main = () => {
      'use gpu';
      state.$.x = time.$ * light.$.intensity + d.f32(table.$[0] as number);
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "struct Light {
        color: vec3f,
        intensity: f32,
      }

      @group(0) @binding(0) var<uniform> light: Light;

      @group(0) @binding(1) var<uniform> time: f32;

      @group(0) @binding(2) var<storage, read> table: array<u32, 4>;

      @group(0) @binding(3) var<storage, read_write> state: vec2f;

      fn main() {
        state.x = ((time * light.intensity) + f32(table[0i]));
      }"
    `);
    expect(allocator.liveAllocations).toBe(4);

    time.free();
    expect(allocator.liveAllocations).toBe(3);
    allocator.destroy();
    expect(allocator.liveAllocations).toBe(0);
  });

  it('reserves the capacity of resizable arrays up front', ({ root }) => {
    const allocator = common.dedicatedAllocator(root);
    const values = allocator.allocateReadonlyArray(d.f32, { count: 2, capacity: 8 });

    const main = () => {
      'use gpu';
      return values.$[1] as number;
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<storage, read> values: array<f32, 8>;

      fn main() -> f32 {
        return values[1i];
      }"
    `);

    expect(values.count).toBe(2);
    expect(values.capacity).toBe(8);
    values.resize(8);
    expect(values.count).toBe(8);
    expect(() => values.resize(9)).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot resize allocated-readonly:values to 9 elements, as only 8 were reserved and the allocator that owns it cannot swap out memory that shaders are already bound to. Either reserve more memory up front by passing a bigger 'capacity', or use an allocator with swappable bindings (e.g. common.layoutAllocator).]`,
    );
    expect(values.count).toBe(8);
  });
});

describe('common.packedAllocator', () => {
  it('packs allocations of the same access into one binding', ({ root }) => {
    const allocator = common.packedAllocator(root);
    const time = allocator.allocateUniform(d.f32);
    const light = allocator.allocateUniform(Light);
    const offsets = allocator.allocateUniform(d.arrayOf(d.vec4f, 2));
    const scale = allocator.allocateUniform(d.f32);
    const table = allocator.allocateReadonly(d.arrayOf(d.u32, 4));
    const lut = allocator.allocateReadonly(d.arrayOf(d.f32, 3));
    const state = allocator.allocateMutable(d.vec2f);

    const main = () => {
      'use gpu';
      state.$.x =
        time.$ * light.$.intensity * scale.$ +
        d.f32(table.$[0] as number) +
        (lut.$[2] as number) +
        (offsets.$[1] as d.v4f).x;
    };

    // Structs and arrays in uniforms are aligned to 16 bytes, as required by the WGSL spec
    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "struct PackedMutable {
        state: vec2f,
      }

      @group(0) @binding(0) var<storage, read_write> packedMutable: PackedMutable;

      struct Light {
        color: vec3f,
        intensity: f32,
      }

      struct PackedUniform {
        time: f32,
        @size(16) @align(16) light: Light,
        @size(32) @align(16) offsets: array<vec4f, 2>,
        scale: f32,
      }

      @group(0) @binding(1) var<uniform> packedUniform: PackedUniform;

      struct PackedReadonly {
        table: array<u32, 4>,
        lut: array<f32, 3>,
      }

      @group(0) @binding(2) var<storage, read> packedReadonly: PackedReadonly;

      fn main() {
        packedMutable.state.x = (((((packedUniform.time * packedUniform.light.intensity) * packedUniform.scale) + f32(packedReadonly.table[0i])) + packedReadonly.lut[2i]) + packedUniform.offsets[1i].x);
      }"
    `);
    expect(allocator.stats).toMatchInlineSnapshot(`
      {
        "bindings": 3,
        "dedicatedAllocations": 0,
        "pages": [
          {
            "access": "uniform",
            "liveAllocations": 4,
            "size": 4096,
            "used": 68,
          },
          {
            "access": "readonly",
            "liveAllocations": 2,
            "size": 65536,
            "used": 28,
          },
          {
            "access": "mutable",
            "liveAllocations": 1,
            "size": 65536,
            "used": 8,
          },
        ],
      }
    `);
  });

  it('creates one buffer per page, no matter how many allocations there are', ({
    root,
    device,
  }) => {
    const allocator = common.packedAllocator(root);
    for (let i = 0; i < 50; i++) {
      allocator.allocateUniform(d.mat4x4f);
    }

    expect(device.createBuffer).toHaveBeenCalledTimes(1);
    expect(allocator.stats.bindings).toBe(1);
    expect(allocator.stats.pages[0]?.used).toBe(50 * 64);
  });

  it('keeps accepting allocations after being used in a shader', ({ root }) => {
    const allocator = common.packedAllocator(root);
    const a = allocator.allocateUniform(d.f32);

    const first = () => {
      'use gpu';
      return a.$;
    };
    expect(tgpu.resolve([first])).toMatchInlineSnapshot(`
      "struct PackedUniform {
        a: f32,
      }

      @group(0) @binding(0) var<uniform> packedUniform: PackedUniform;

      fn first() -> f32 {
        return packedUniform.a;
      }"
    `);

    const b = allocator.allocateUniform(d.vec2f);
    const second = () => {
      'use gpu';
      return a.$ + b.$.y;
    };
    // Same buffer, the struct just got longer
    expect(tgpu.resolve([second])).toMatchInlineSnapshot(`
      "struct PackedUniform {
        a: f32,
        b: vec2f,
      }

      @group(0) @binding(0) var<uniform> packedUniform: PackedUniform;

      fn second() -> f32 {
        return (packedUniform.a + packedUniform.b.y);
      }"
    `);
    expect(allocator.stats.bindings).toBe(1);
  });

  it('writes into the region of the page that belongs to the allocation', ({ root, device }) => {
    const allocator = common.packedAllocator(root);
    allocator.allocateUniform(d.f32);
    const color = allocator.allocateUniform(d.vec3f);
    const page = vi.mocked(device.createBuffer).mock.results[0]?.value as GPUBuffer;

    color.write(d.vec3f(1, 2, 3));

    expect(device.queue.writeBuffer).toHaveBeenCalledTimes(1);
    const [buffer, offset, data, dataOffset, size] = vi.mocked(device.queue.writeBuffer).mock
      .calls[0] as [GPUBuffer, number, ArrayBuffer, number, number];
    expect(buffer).toBe(page);
    // vec3f is aligned to 16 bytes
    expect(offset).toBe(16);
    expect([...new Float32Array(data, dataOffset, size / 4)]).toStrictEqual([1, 2, 3]);

    color.patch({ y: 5 } as never);
    const patchOffset = vi.mocked(device.queue.writeBuffer).mock.calls[1]?.[1];
    expect(patchOffset).toBe(16);
  });

  it('writes initial values', ({ root, device }) => {
    const allocator = common.packedAllocator(root);
    allocator.allocateUniform(d.f32, 7);
    allocator.allocateUniform(Light, { color: d.vec3f(1, 2, 3), intensity: 4 });

    const calls = vi.mocked(device.queue.writeBuffer).mock.calls as unknown as [
      GPUBuffer,
      number,
      ArrayBuffer,
      number,
      number,
    ][];
    expect(
      calls.map(([, offset, data, , size]) => [offset, [...new Float32Array(data, 0, size / 4)]]),
    ).toMatchInlineSnapshot(`
        [
          [
            0,
            [
              7,
            ],
          ],
          [
            16,
            [
              1,
              2,
              3,
              4,
            ],
          ],
        ]
      `);
  });

  it('reuses the memory of freed allocations', ({ root }) => {
    const allocator = common.packedAllocator(root);
    const a = allocator.allocateUniform(d.f32).$name('a');
    allocator.allocateUniform(d.vec2f).$name('b');
    expect(allocator.stats.pages[0]).toMatchObject({ used: 16, liveAllocations: 2 });

    a.free();
    expect(allocator.stats.pages[0]).toMatchObject({ used: 16, liveAllocations: 1 });
    expect(() => a.write(1)).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot use allocated-uniform:a, it has already been freed.]`,
    );

    const c = allocator.allocateUniform(d.f32).$name('c');
    expect(allocator.stats.pages[0]).toMatchObject({ used: 16, liveAllocations: 2 });

    const main = () => {
      'use gpu';
      return c.$;
    };
    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "struct PackedUniform {
        c: f32,
        b: vec2f,
      }

      @group(0) @binding(0) var<uniform> packedUniform: PackedUniform;

      fn main() -> f32 {
        return packedUniform.c;
      }"
    `);
  });

  it('turns labels into valid field names', ({ root }) => {
    const allocator = common.packedAllocator(root);
    const a = allocator.allocateUniform(d.f32).$name('loop');
    const b = allocator.allocateUniform(d.f32).$name('my-uniform 1');
    const c = allocator.allocateUniform(d.f32).$name('__reserved');
    const e = allocator.allocateUniform(d.f32).$name('loop_');

    const main = () => {
      'use gpu';
      return a.$ + b.$ + c.$ + e.$;
    };
    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "struct PackedUniform {
        loop_: f32,
        my_uniform_1: f32,
        item2: f32,
        loop__1: f32,
      }

      @group(0) @binding(0) var<uniform> packedUniform: PackedUniform;

      fn main() -> f32 {
        return (((packedUniform.loop_ + packedUniform.my_uniform_1) + packedUniform.item2) + packedUniform.loop__1);
      }"
    `);
  });

  it('opens a new page when the previous one is full', ({ root }) => {
    const allocator = common.packedAllocator(root, { uniformPageSize: 64 });
    const values = Array.from({ length: 6 }, () => allocator.allocateUniform(d.vec4f));

    expect(allocator.stats.pages).toStrictEqual([
      { access: 'uniform', size: 64, used: 64, liveAllocations: 4 },
      { access: 'uniform', size: 64, used: 32, liveAllocations: 2 },
    ]);

    const [first, last] = [values[0], values[5]] as [
      (typeof values)[number],
      (typeof values)[number],
    ];
    const main = () => {
      'use gpu';
      return first.$.x + last.$.x;
    };
    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "struct PackedUniform {
        item0: vec4f,
        item1: vec4f,
        item2: vec4f,
        item3: vec4f,
      }

      @group(0) @binding(0) var<uniform> packedUniform: PackedUniform;

      struct PackedUniform_1 {
        item0: vec4f,
        item1: vec4f,
      }

      @group(0) @binding(1) var<uniform> packedUniform_1: PackedUniform_1;

      fn main() -> f32 {
        return (packedUniform.item0.x + packedUniform_1.item1.x);
      }"
    `);
  });

  it('gives large allocations a buffer of their own', ({ root }) => {
    const allocator = common.packedAllocator(root);
    const small = allocator.allocateReadonly(d.arrayOf(d.vec3f, 8));
    const large = allocator.allocateReadonly(d.arrayOf(d.vec3f, 32 * 32 * 32));

    expect(allocator.stats).toStrictEqual({
      pages: [{ access: 'readonly', size: 65536, used: 128, liveAllocations: 1 }],
      dedicatedAllocations: 1,
      bindings: 2,
    });

    const main = () => {
      'use gpu';
      return (small.$[0] as d.v3f).x + (large.$[0] as d.v3f).x;
    };
    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "struct PackedReadonly {
        small: array<vec3f, 8>,
      }

      @group(0) @binding(0) var<storage, read> packedReadonly: PackedReadonly;

      @group(0) @binding(1) var<storage, read> large: array<vec3f, 32768>;

      fn main() -> f32 {
        return (packedReadonly.small[0i].x + large[0i].x);
      }"
    `);

    large.free();
    expect(allocator.stats.bindings).toBe(1);
  });

  it('destroys its pages', ({ root, device }) => {
    const allocator = common.packedAllocator(root);
    const a = allocator.allocateUniform(d.f32);
    allocator.allocateMutable(d.f32);
    const pages = vi.mocked(device.createBuffer).mock.results.map((r) => r.value as GPUBuffer);

    allocator.destroy();

    expect(pages).toHaveLength(2);
    for (const page of pages) {
      expect(page.destroy).toHaveBeenCalledTimes(1);
    }
    expect(() => a.free()).not.toThrow();
    expect(allocator.stats.bindings).toBe(0);
  });
});

describe('common.layoutAllocator', () => {
  it('places allocations in a bind group layout', ({ root }) => {
    const allocator = common.layoutAllocator(root, { name: 'libs' });
    const time = allocator.allocateUniform(d.f32).$name('time');
    const values = allocator.allocateReadonlyArray(d.f32, { count: 4 }).$name('values');
    const state = allocator.allocateMutable(d.vec2f).$name('state');

    const main = () => {
      'use gpu';
      state.$.x = time.$ + (values.$[0] as number);
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "@group(0) @binding(1) var<storage, read> values: array<f32>;

      @group(0) @binding(0) var<uniform> time: f32;

      @group(0) @binding(2) var<storage, read_write> state: vec2f;

      fn main() {
        state.x = (time + values[0i]);
      }"
    `);
    expect(Object.keys(allocator.layout.entries)).toStrictEqual(['time', 'values', 'state']);
  });

  it('accepts reserved words as labels', ({ root }) => {
    const allocator = common.layoutAllocator(root);
    const loop = allocator.allocateUniform(d.f32).$name('loop');

    const main = () => {
      'use gpu';
      return loop.$;
    };
    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> loop_1: f32;

      fn main() -> f32 {
        return loop_1;
      }"
    `);
  });

  it('releases everything when destroyed before the layout was created', ({ root }) => {
    const allocator = common.layoutAllocator(root);
    const allocations = [
      allocator.allocateUniform(d.f32),
      allocator.allocateUniform(d.f32),
      allocator.allocateMutable(d.f32),
    ];

    allocator.destroy();

    for (const allocation of allocations) {
      expect(() => allocation.write(1)).toThrow('has already been freed');
    }
  });

  it('refuses to allocate after the layout has been created', ({ root }) => {
    const allocator = common.layoutAllocator(root);
    allocator.allocateUniform(d.f32);
    void allocator.layout;

    expect(() => allocator.allocateUniform(d.f32)).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot allocate using the 'allocator' layout allocator anymore, because its layout has already been created (it was either used in a shader, or accessed directly). Make all allocations up front.]`,
    );
  });

  it('swaps memory out when growing past the capacity', ({ root }) => {
    const allocator = common.layoutAllocator(root);
    const values = allocator.allocateReadonlyArray(d.f32, { count: 4, capacity: 8 });
    const first = allocator.bindGroup;

    values.resize(8);
    // Nothing had to change
    expect(allocator.bindGroup).toBe(first);

    values.resize(16);
    expect(values.capacity).toBe(16);
    expect(allocator.bindGroup).not.toBe(first);
  });

  it('binds its bind group to pipelines', ({ root }) => {
    const allocator = common.layoutAllocator(root);
    allocator.allocateUniform(d.f32);

    const pipeline = { with: vi.fn(() => pipeline) };
    expect(allocator.bind(pipeline)).toBe(pipeline);
    expect(pipeline.with).toHaveBeenCalledWith(allocator.bindGroup);
  });
});

describe('common.scopedAllocator', () => {
  it('frees only what was allocated through it', ({ root }) => {
    const parent = common.packedAllocator(root);
    parent.allocateUniform(d.f32);

    const scope = common.scopedAllocator(parent);
    scope.allocateUniform(d.f32);
    scope.allocateMutable(d.f32);
    expect(parent.stats.bindings).toBe(2);

    scope.destroy();
    expect(parent.stats.bindings).toBe(1);
    expect(parent.stats.pages.map((page) => page.liveAllocations)).toStrictEqual([1, 0]);
  });
});

describe('common.defaultAllocator', () => {
  it('is shared by everything that uses the same root', ({ root }) => {
    expect(common.defaultAllocator(root)).toBe(common.defaultAllocator(root));

    const libA = (root: TgpuRoot, allocator: common.Allocator = common.defaultAllocator(root)) =>
      allocator.allocateUniform(d.f32).$name('a');
    const libB = (root: TgpuRoot, allocator: common.Allocator = common.defaultAllocator(root)) =>
      allocator.allocateUniform(d.vec3f).$name('b');

    const a = libA(root);
    const b = libB(root);

    const main = () => {
      'use gpu';
      return b.$.x * a.$;
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "struct PackedUniform {
        a: f32,
        b: vec3f,
      }

      @group(0) @binding(0) var<uniform> packedUniform: PackedUniform;

      fn main() -> f32 {
        return (packedUniform.b.x * packedUniform.a);
      }"
    `);
  });

  it('is different for each root', ({ root }) => {
    const otherRoot = tgpu.initFromDevice({ device: root.device });
    expect(common.defaultAllocator(root)).not.toBe(common.defaultAllocator(otherRoot));
  });
});

describe('common.Allocator', () => {
  it('infers allocation types from schemas', ({ root }) => {
    const allocator: common.Allocator = common.packedAllocator(root);
    // `$` is only accessible on the GPU, so its type is checked without evaluating it
    const gpuValueOf = <T>(_allocation: { readonly $: T }): T => undefined as T;

    const uniform = allocator.allocateUniform(Light);
    expectTypeOf(uniform).toEqualTypeOf<common.AllocatedUniform<typeof Light>>();
    expectTypeOf(gpuValueOf(uniform)).toEqualTypeOf<{ color: d.v3f; intensity: number }>();
    expectTypeOf(uniform.read).returns.resolves.toEqualTypeOf<{
      color: d.v3f;
      intensity: number;
    }>();

    const readonly = allocator.allocateReadonly(d.arrayOf(d.u32, 4), [1, 2, 3, 4]);
    expectTypeOf(readonly).toEqualTypeOf<common.AllocatedReadonly<d.WgslArray<d.U32>>>();
    // @ts-expect-error: not resizable
    void readonly.resize;

    const mutable = allocator.allocateMutable(d.vec2f);
    expectTypeOf(mutable).toEqualTypeOf<common.AllocatedMutable<d.Vec2f>>();

    const array = allocator.allocateMutableArray(d.vec3f, { count: 4 });
    expectTypeOf(array).toEqualTypeOf<common.AllocatedMutableArray<d.Vec3f>>();
    expectTypeOf(gpuValueOf(array)).toEqualTypeOf<d.v3f[]>();
    expectTypeOf(array.resize).toBeCallableWith(8);

    // Never called, only type-checked
    void (() => {
      // @ts-expect-error: wrong type of the initial value
      allocator.allocateUniform(d.f32, d.vec2f());
      // @ts-expect-error: booleans are not host-shareable
      allocator.allocateUniform(d.bool);
      // @ts-expect-error: arrays need a count
      allocator.allocateReadonlyArray(d.vec3f);
    });
  });

  it('accepts all kinds of pipelines in bind', ({ root }) => {
    const allocator: common.Allocator = common.layoutAllocator(root);
    const out = allocator.allocateMutable(d.f32);

    const guarded = root.createGuardedComputePipeline(() => {
      'use gpu';
      out.$ = 1;
    });
    const compute = root.createComputePipeline({
      compute: tgpu.computeFn({ workgroupSize: [1] })(() => {
        'use gpu';
        out.$ = 2;
      }),
    });

    expectTypeOf(allocator.bind(guarded)).toEqualTypeOf(guarded);
    expectTypeOf(allocator.bind(compute)).toEqualTypeOf(compute);
  });

  it('can be implemented using nothing but the public API', ({ root }) => {
    /**
     * An allocator that hands everything off to another one, while keeping count.
     */
    function countingAllocator(inner: common.Allocator) {
      const counts = { uniform: 0, readonly: 0, mutable: 0 };
      const count = <T extends common.Allocation>(allocation: T): T => {
        counts[allocation.access]++;
        return allocation;
      };

      const allocator: common.Allocator = {
        allocateUniform: (schema, initial) => count(inner.allocateUniform(schema, initial)),
        allocateReadonly: (schema, initial) => count(inner.allocateReadonly(schema, initial)),
        allocateMutable: (schema, initial) => count(inner.allocateMutable(schema, initial)),
        allocateReadonlyArray: (elementSchema, options) =>
          count(inner.allocateReadonlyArray(elementSchema, options)),
        allocateMutableArray: (elementSchema, options) =>
          count(inner.allocateMutableArray(elementSchema, options)),
        bind: (pipeline) => inner.bind(pipeline),
      };

      return { allocator, counts };
    }

    const { allocator, counts } = countingAllocator(common.dedicatedAllocator(root));
    allocator.allocateUniform(d.f32);
    allocator.allocateUniform(d.f32);
    allocator.allocateMutableArray(d.f32, { count: 2 });

    expect(counts).toStrictEqual({ uniform: 2, readonly: 0, mutable: 1 });
  });

  it('can back allocations with existing TypeGPU resources', ({ root }) => {
    // The interface of fixed resources is a superset of what an allocation needs, bar `free` and `copyFrom`
    function allocateUniform<T extends d.AnyWgslData>(schema: T): common.AllocatedUniform<T> {
      const anySchema: d.AnyWgslData = schema;
      const uniform = root.createUniform(anySchema);
      return {
        access: 'uniform',
        dataType: schema,
        write: (data) => uniform.write(data as never),
        patch: (data) => uniform.patch(data as never),
        read: () => uniform.read() as Promise<d.Infer<T>>,
        copyFrom: (source) => uniform.buffer.copyFrom(source as never),
        free: () => uniform.buffer.destroy(),
        $name(label) {
          uniform.$name(label);
          return this;
        },
        get $() {
          return uniform.$ as d.InferGPU<T>;
        },
      };
    }

    const time = allocateUniform(d.f32).$name('time');
    const main = () => {
      'use gpu';
      return time.$ * 2;
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> time: f32;

      fn main() -> f32 {
        return (time * 2f);
      }"
    `);
  });
});
