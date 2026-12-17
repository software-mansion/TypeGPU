import { beforeEach, describe, expect, expectTypeOf } from 'vitest';
import { d, tgpu } from 'typegpu';
import type {
  TgpuBindGroupLayout,
  TgpuBuffer,
  TgpuTextureView,
  UniformFlag,
  ExtractBindGroupInputFromLayout,
  TgpuBindGroup,
  TgpuLayoutComparisonSampler,
  TgpuLayoutSampler,
  TgpuUniform,
} from 'typegpu';
import { it } from 'typegpu-testing-utility';

const DEFAULT_READONLY_VISIBILITY_FLAGS =
  GPUShaderStage.COMPUTE | GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
const DEFAULT_MUTABLE_VISIBILITY_FLAGS = GPUShaderStage.COMPUTE | GPUShaderStage.FRAGMENT;

describe('TgpuBindGroupLayout', () => {
  it('works for entries passed as functions returning TgpuData', ({ root }) => {
    const layout = tgpu.bindGroupLayout({
      a: {
        storage: d.arrayOf(d.u32),
        access: 'mutable',
      },
      b: { storage: d.arrayOf(d.vec3f) },
    });

    tgpu.bindGroupLayout({
      // @ts-expect-error
      c: { uniform: d.arrayOf(d.vec3f) },
    });

    expectTypeOf(layout).toEqualTypeOf<
      TgpuBindGroupLayout<{
        a: {
          storage: (_: number) => d.WgslArray<d.U32>;
          access: 'mutable';
        };
        b: {
          storage: (_: number) => d.WgslArray<d.Vec3f>;
        };
      }>
    >();

    expectTypeOf<typeof layout.$.a>().toEqualTypeOf<number[]>();
    expectTypeOf<typeof layout.$.b>().toEqualTypeOf<d.v3f[]>();

    const aBuffer = root.createBuffer(d.arrayOf(d.u32, 4)).$usage('storage');
    const bBuffer = root.createBuffer(d.arrayOf(d.vec3f, 4)).$usage('storage');

    const bindGroup = root.createBindGroup(layout, {
      a: aBuffer,
      b: bBuffer,
    });

    expectTypeOf(bindGroup).toEqualTypeOf<
      TgpuBindGroup<{
        a: {
          storage: (_: number) => d.WgslArray<d.U32>;
          access: 'mutable';
        };
        b: {
          storage: (_: number) => d.WgslArray<d.Vec3f>;
        };
      }>
    >();

    root.unwrap(bindGroup);

    expect(root.device.createBindGroup).toBeCalledWith({
      label: 'layout',
      layout: root.unwrap(layout),
      entries: [
        {
          binding: 0,
          resource: {
            buffer: root.unwrap(aBuffer),
          },
        },
        {
          binding: 1,
          resource: {
            buffer: root.unwrap(bBuffer),
          },
        },
      ],
    });

    expect(root.device.createBindGroupLayout).toBeCalledWith({
      label: 'layout',
      entries: [
        {
          binding: 0,
          visibility: DEFAULT_MUTABLE_VISIBILITY_FLAGS,
          buffer: {
            type: 'storage',
          },
        },
        {
          binding: 1,
          visibility: DEFAULT_READONLY_VISIBILITY_FLAGS,
          buffer: {
            type: 'read-only-storage',
          },
        },
      ],
    });
  });

  it('omits null properties', ({ root }) => {
    const layout = tgpu.bindGroupLayout({
      a: { uniform: d.vec3f }, // binding 0
      _0: null, // binding 1
      c: { storage: d.vec3f }, // binding 2
    });

    expectTypeOf(layout).toEqualTypeOf<
      TgpuBindGroupLayout<{
        a: { uniform: d.Vec3f };
        _0: null;
        c: { storage: d.Vec3f };
      }>
    >();

    root.unwrap(layout); // Creating the WebGPU resource

    expect(root.device.createBindGroupLayout).toBeCalledWith({
      label: 'layout',
      entries: [
        {
          binding: 0,
          visibility: DEFAULT_READONLY_VISIBILITY_FLAGS,
          buffer: {
            type: 'uniform',
          },
        },
        {
          binding: 2,
          visibility: DEFAULT_READONLY_VISIBILITY_FLAGS,
          buffer: {
            type: 'read-only-storage',
          },
        },
      ],
    });
  });

  it('makes only read-only storage textures visible to vertex shaders by default', ({ root }) => {
    const layout = tgpu.bindGroupLayout({
      readOnly: { storageTexture: d.textureStorage2d('rgba8unorm', 'read-only') },
      writeOnly: { storageTexture: d.textureStorage2d('rgba8unorm', 'write-only') },
      readWrite: { storageTexture: d.textureStorage2d('r32float', 'read-write') },
      defaultAccess: { storageTexture: d.textureStorage2d('rgba8unorm') },
    });

    root.unwrap(layout);

    expect(root.device.createBindGroupLayout).toBeCalledWith({
      label: 'layout',
      entries: [
        {
          binding: 0,
          visibility: DEFAULT_READONLY_VISIBILITY_FLAGS,
          storageTexture: { access: 'read-only', format: 'rgba8unorm', viewDimension: '2d' },
        },
        {
          binding: 1,
          visibility: DEFAULT_MUTABLE_VISIBILITY_FLAGS,
          storageTexture: { access: 'write-only', format: 'rgba8unorm', viewDimension: '2d' },
        },
        {
          binding: 2,
          visibility: DEFAULT_MUTABLE_VISIBILITY_FLAGS,
          storageTexture: { access: 'read-write', format: 'r32float', viewDimension: '2d' },
        },
        {
          binding: 3,
          visibility: DEFAULT_MUTABLE_VISIBILITY_FLAGS,
          storageTexture: { access: 'write-only', format: 'rgba8unorm', viewDimension: '2d' },
        },
      ],
    });
  });

  it('resolves textures to valid WGSL code', () => {
    const layout = tgpu.bindGroupLayout({
      fooTexture: { texture: d.texture1d(d.f32) },
    });

    const main = tgpu.fn([])`() { textureLoad(layout.$.fooTexture); }`.$uses({ layout });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var fooTexture: texture_1d<f32>;

      fn main() { textureLoad(fooTexture); }"
    `);
  });

  // The second layout silently overwrites the first group index.
  it.fails('rejects two layouts with the same explicit group index in one shader', () => {
    const first = tgpu.bindGroupLayout({ a: { uniform: d.u32 } }).$idx(0);
    const second = tgpu.bindGroupLayout({ b: { uniform: d.u32 } }).$idx(0);
    const main = tgpu.computeFn({ workgroupSize: [1] })(() => {
      'use gpu';
      const sum = first.$.a + second.$.b;
    });

    expect(() => tgpu.resolve([main])).toThrow(
      `Bind group layouts 'first' and 'second' are both used by the shader, and both have the group index 0 (set with '.$idx()').`,
    );
  });

  it('infers atomics as GPU atomic types in layout.$', () => {
    const layout = tgpu.bindGroupLayout({
      counter: { storage: d.atomic(d.u32), access: 'mutable' },
      signedCounter: { storage: d.atomic(d.i32), access: 'mutable' },
      atomicArray: { storage: d.arrayOf(d.atomic(d.u32)), access: 'mutable' },
    });

    expectTypeOf<typeof layout.$.counter>().toEqualTypeOf<d.atomicU32>();
    expectTypeOf<typeof layout.$.signedCounter>().toEqualTypeOf<d.atomicI32>();
    expectTypeOf<typeof layout.$.atomicArray>().toEqualTypeOf<d.atomicU32[]>();
  });

  it('takes a pointer to layout.$... if assigned to a const variable', () => {
    const Boid = d.struct({
      pos: d.vec3f,
      vel: d.vec3f,
    });

    const layout = tgpu.bindGroupLayout({
      boids: { storage: d.arrayOf(Boid), access: 'mutable' },
    });

    const getFirst = () => {
      'use gpu';
      const boids = layout.$.boids;
      return Boid(boids[0]);
    };

    expect(tgpu.resolve([getFirst])).toMatchInlineSnapshot(`
      "struct Boid {
        pos: vec3f,
        vel: vec3f,
      }

      @group(0) @binding(0) var<storage, read_write> boids_1: array<Boid>;

      fn getFirst() -> Boid {
        let boids = (&boids_1);
        return (*boids)[0i];
      }"
    `);
  });
});

describe('TgpuBindGroup', () => {
  describe('buffer layout', () => {
    let layout: TgpuBindGroupLayout<{ foo: { uniform: d.Vec3f } }>;

    beforeEach(() => {
      layout = tgpu
        .bindGroupLayout({
          foo: { uniform: d.vec3f },
        })
        .$name('example');
    });

    it('populates a simple layout with a raw buffer', ({ root }) => {
      const buffer = root.createBuffer(d.vec3f).$usage('uniform');
      const bindGroup = root.createBindGroup(layout, {
        foo: root.unwrap(buffer),
      });

      expect(root.device.createBindGroupLayout).not.toBeCalled();
      root.unwrap(bindGroup);
      expect(root.device.createBindGroupLayout).toBeCalled();

      expect(root.device.createBindGroup).toBeCalledWith({
        label: 'example',
        layout: root.unwrap(layout),
        entries: [
          {
            binding: 0,
            resource: {
              buffer: root.unwrap(buffer),
            },
          },
        ],
      });
    });

    it('populates a simple layout with a typed buffer', ({ root }) => {
      const buffer = root.createBuffer(d.vec3f).$usage('uniform');
      const bindGroup = root.createBindGroup(layout, { foo: buffer });

      expect(root.device.createBindGroupLayout).not.toBeCalled();
      root.unwrap(bindGroup);
      expect(root.device.createBindGroupLayout).toBeCalled();

      expect(root.device.createBindGroup).toBeCalledWith({
        label: 'example',
        layout: root.unwrap(layout),
        entries: [
          {
            binding: 0,
            resource: {
              buffer: root.unwrap(buffer),
            },
          },
        ],
      });
    });
  });

  describe('simple layout with atomics', () => {
    let layout: TgpuBindGroupLayout<{
      foo: { uniform: d.U32 };
      bar: { uniform: d.WgslArray<d.I32> };
      baz: { storage: d.WgslStruct<{ a: d.U32; b: d.I32 }> };
      qux: { storage: (n: number) => d.WgslArray<d.I32> };
    }>;
    beforeEach(() => {
      layout = tgpu
        .bindGroupLayout({
          foo: { uniform: d.u32 },
          bar: { uniform: d.arrayOf(d.i32, 4) },
          baz: { storage: d.struct({ a: d.u32, b: d.i32 }) },
          qux: { storage: d.arrayOf(d.i32) },
        })
        .$name('example');
    });

    it('populates a simple layout with a raw buffer', ({ root }) => {
      const scalarBuffer = root.createBuffer(d.u32).$usage('uniform');
      const arrayBuffer = root.createBuffer(d.arrayOf(d.i32, 4)).$usage('storage');
      const structBuffer = root.createBuffer(d.struct({ a: d.u32, b: d.i32 })).$usage('uniform');
      const runtimeArrayBuffer = root.createBuffer(d.arrayOf(d.i32, 4)).$usage('storage');
      const bindGroup = root.createBindGroup(layout, {
        foo: root.unwrap(scalarBuffer),
        bar: root.unwrap(arrayBuffer),
        baz: root.unwrap(structBuffer),
        qux: root.unwrap(runtimeArrayBuffer),
      });

      expect(root.device.createBindGroupLayout).not.toBeCalled();
      root.unwrap(bindGroup);
      expect(root.device.createBindGroupLayout).toBeCalled();

      expect(root.device.createBindGroup).toBeCalledWith({
        label: 'example',
        layout: root.unwrap(layout),
        entries: [
          {
            binding: 0,
            resource: {
              buffer: root.unwrap(scalarBuffer),
            },
          },
          {
            binding: 1,
            resource: {
              buffer: root.unwrap(arrayBuffer),
            },
          },
          {
            binding: 2,
            resource: {
              buffer: root.unwrap(structBuffer),
            },
          },
          {
            binding: 3,
            resource: {
              buffer: root.unwrap(runtimeArrayBuffer),
            },
          },
        ],
      });
    });

    it('populates a simple layout with an atomic version of a primitive buffer', ({ root }) => {
      const atomicScalarBuffer = root.createBuffer(d.atomic(d.u32)).$usage('uniform');
      const atomicArrayBuffer = root.createBuffer(d.arrayOf(d.atomic(d.i32), 4)).$usage('uniform');
      const atomicStructBuffer = root
        .createBuffer(d.struct({ a: d.atomic(d.u32), b: d.atomic(d.i32) }))
        .$usage('storage');
      const atomicRuntimeArrayBuffer = root
        .createBuffer(d.arrayOf(d.atomic(d.i32), 4))
        .$usage('storage');
      const bindGroup = root.createBindGroup(layout, {
        foo: atomicScalarBuffer,
        bar: atomicArrayBuffer,
        baz: atomicStructBuffer,
        qux: atomicRuntimeArrayBuffer,
      });

      expect(root.device.createBindGroupLayout).not.toBeCalled();
      root.unwrap(bindGroup);
      expect(root.device.createBindGroupLayout).toBeCalled();

      expect(root.device.createBindGroup).toBeCalledWith({
        label: 'example',
        layout: root.unwrap(layout),
        entries: [
          {
            binding: 0,
            resource: {
              buffer: root.unwrap(atomicScalarBuffer),
            },
          },
          {
            binding: 1,
            resource: {
              buffer: root.unwrap(atomicArrayBuffer),
            },
          },
          {
            binding: 2,
            resource: {
              buffer: root.unwrap(atomicStructBuffer),
            },
          },
          {
            binding: 3,
            resource: {
              buffer: root.unwrap(atomicRuntimeArrayBuffer),
            },
          },
        ],
      });
    });
  });

  describe('filtering sampler layout', () => {
    let layout: TgpuBindGroupLayout<{ foo: TgpuLayoutSampler }>;

    beforeEach(() => {
      layout = tgpu
        .bindGroupLayout({
          foo: { sampler: 'filtering' },
        })
        .$name('example');
    });

    it('populates a simple layout with a raw sampler', ({ root }) => {
      const sampler = root.device.createSampler();

      const bindGroup = root.createBindGroup(layout, {
        foo: sampler,
      });

      expect(root.device.createBindGroupLayout).not.toBeCalled();
      root.unwrap(bindGroup);
      expect(root.device.createBindGroupLayout).toBeCalled();

      expect(root.device.createBindGroup).toBeCalledWith({
        label: 'example',
        layout: root.unwrap(layout),
        entries: [
          {
            binding: 0,
            resource: sampler,
          },
        ],
      });
    });

    it('populates a simple layout with a typed sampler', ({ root }) => {
      const sampler = root.createSampler({
        magFilter: 'linear',
        minFilter: 'linear',
      });

      const bindGroup = root.createBindGroup(layout, {
        foo: sampler,
      });

      expect(root.device.createBindGroupLayout).not.toBeCalled();
      root.unwrap(bindGroup);
      expect(root.device.createBindGroupLayout).toBeCalled();

      expect(root.device.createBindGroup).toBeCalledWith({
        label: 'example',
        layout: root.unwrap(layout),
        entries: [
          {
            binding: 0,
            resource: root.unwrap(sampler),
          },
        ],
      });
    });

    it('accepts filtering/non-filtering sampler when creating bind group, but not comparison', ({
      root,
    }) => {
      root.createBindGroup(layout, {
        foo: root.createSampler({ minFilter: 'linear' }),
      });

      root.createBindGroup(layout, {
        foo: root.createSampler({ minFilter: 'nearest' }),
      });

      root.createBindGroup(layout, {
        foo: root.device.createSampler(),
      });

      root.createBindGroup(layout, {
        // @ts-expect-error
        foo: root.createComparisonSampler({ compare: 'less' }),
      });
    });
  });

  describe('comparison sampler layout', () => {
    let layout: TgpuBindGroupLayout<{ foo: TgpuLayoutComparisonSampler }>;

    beforeEach(() => {
      layout = tgpu
        .bindGroupLayout({
          foo: { sampler: 'comparison' },
        })
        .$name('example');
    });

    it('populates a simple layout with a raw sampler', ({ root }) => {
      const sampler = root.device.createSampler();

      const bindGroup = root.createBindGroup(layout, {
        foo: sampler,
      });

      expect(root.device.createBindGroupLayout).not.toBeCalled();
      root.unwrap(bindGroup);
      expect(root.device.createBindGroupLayout).toBeCalled();

      expect(root.device.createBindGroup).toBeCalledWith({
        label: 'example',
        layout: root.unwrap(layout),
        entries: [
          {
            binding: 0,
            resource: sampler,
          },
        ],
      });
    });

    it('populates a simple layout with a typed sampler', ({ root }) => {
      const sampler = root.createComparisonSampler({
        compare: 'equal',
      });

      const bindGroup = root.createBindGroup(layout, {
        foo: sampler,
      });

      expect(root.device.createBindGroupLayout).not.toBeCalled();
      root.unwrap(bindGroup);
      expect(root.device.createBindGroupLayout).toBeCalled();

      expect(root.device.createBindGroup).toBeCalledWith({
        label: 'example',
        layout: root.unwrap(layout),
        entries: [
          {
            binding: 0,
            resource: root.unwrap(sampler),
          },
        ],
      });
    });

    it('accepts comparison sampler when creating bind group, but not filtering/non-filtering', ({
      root,
    }) => {
      root.createBindGroup(layout, {
        foo: root.createComparisonSampler({ compare: 'equal' }),
      });

      root.createBindGroup(layout, {
        foo: root.device.createSampler(),
      });

      () => {
        root.createBindGroup(layout, {
          // @ts-expect-error
          foo: root.createSampler({ minFilter: 'linear' }),
        });
      };

      () => {
        root.createBindGroup(layout, {
          // @ts-expect-error
          foo: root.createSampler({ minFilter: 'nearest' }),
        });
      };
    });
  });

  describe('texture layout', () => {
    let layout2d: TgpuBindGroupLayout<{
      foo: { texture: d.WgslTexture2d<d.F32> };
    }>;
    let layout3d: TgpuBindGroupLayout<{
      foo: { texture: d.WgslTexture3d<d.F32> };
    }>;
    let layoutCube: TgpuBindGroupLayout<{
      foo: { texture: d.WgslTextureCube<d.F32> };
    }>;

    beforeEach(() => {
      layout2d = tgpu
        .bindGroupLayout({
          foo: { texture: d.texture2d(d.f32) },
        })
        .$name('example');
      layout3d = tgpu
        .bindGroupLayout({
          foo: { texture: d.texture3d(d.f32) },
        })
        .$name('example');
      layoutCube = tgpu
        .bindGroupLayout({
          foo: { texture: d.textureCube(d.f32) },
        })
        .$name('example');
    });

    it('populates a simple layout with a raw texture view', ({ root }) => {
      const view = root.device
        .createTexture({
          format: 'rgba8unorm',
          size: [32, 32],
          usage: GPUTextureUsage.TEXTURE_BINDING,
        })
        .createView();

      const bindGroup = root.createBindGroup(layout2d, {
        foo: view,
      });

      expect(root.device.createBindGroupLayout).not.toBeCalled();
      root.unwrap(bindGroup);
      expect(root.device.createBindGroupLayout).toBeCalled();

      expect(root.device.createBindGroup).toBeCalledWith({
        label: 'example',
        layout: root.unwrap(layout2d),
        entries: [
          {
            binding: 0,
            resource: view,
          },
        ],
      });
    });

    it('populates a simple layout with a typed texture', ({ root }) => {
      const texture = root
        .createTexture({
          size: [32, 128],
          format: 'rgba8unorm',
        })
        .$usage('sampled');

      const bindGroup = root.createBindGroup(layout2d, {
        foo: texture,
      });

      expect(root.device.createBindGroupLayout).not.toBeCalled();
      root.unwrap(bindGroup);
      expect(root.device.createBindGroupLayout).toBeCalled();

      expect(root.device.createBindGroup).toBeCalledWith({
        label: 'example',
        layout: root.unwrap(layout2d),
        entries: [
          {
            binding: 0,
            resource: {
              label: '<unnamed>',
            },
          },
        ],
      });
    });

    it('populates a simple layout with a typed texture view', ({ root }) => {
      const texture = root
        .createTexture({
          dimension: '2d',
          size: [1024, 1024, 6],
          format: 'rgba8unorm',
        })
        .$usage('sampled');

      const bindGroup = root.createBindGroup(layoutCube, {
        foo: texture.createView(d.textureCube(d.f32)),
      });

      expect(root.device.createBindGroupLayout).not.toBeCalled();
      root.unwrap(bindGroup);
      expect(root.device.createBindGroupLayout).toBeCalled();

      expect(root.device.createBindGroup).toBeCalledWith({
        label: 'example',
        layout: root.unwrap(layoutCube),
        entries: [
          {
            binding: 0,
            resource: {
              label: 'foo',
            },
          },
        ],
      });
    });

    it('rejects typed textures of incorrect type', ({ root }) => {
      const texture = root
        .createTexture({
          size: [64, 64],
          format: 'r16uint',
        })
        .$usage('sampled');

      const texture3d = root
        .createTexture({
          size: [64, 64, 64],
          format: 'rgba8unorm',
          dimension: '3d',
        })
        .$usage('sampled');

      const textureControl = root
        .createTexture({
          size: [64, 64],
          format: 'rgba8unorm',
        })
        .$usage('sampled');

      // TODO: add back when valiation is here
      // root.createBindGroup(layout2d, {
      //   // @ts-expect-error - incompatible format
      //   foo: texture,
      // });
      // root.createBindGroup(layout2d, {
      //   // @ts-expect-error - incompatible dimension
      //   foo: texture3d,
      // });
      // root.createBindGroup(layout2d, {
      //   foo: textureControl,
      // });
      // root.createBindGroup(layout3d, {
      //   // @ts-expect-error - incompatible dimension
      //   foo: texture,
      // });
      // root.createBindGroup(layout3d, {
      //   foo: texture3d,
      // });
    });
  });

  describe('storage texture layout', () => {
    let layout3d: TgpuBindGroupLayout<{
      foo: {
        storageTexture: d.WgslStorageTexture3d<'rgba8unorm', 'write-only'>;
      };
    }>;

    let layout2d: TgpuBindGroupLayout<{
      foo: {
        storageTexture: d.WgslStorageTexture2dArray<'rgba8unorm', 'write-only'>;
      };
    }>;

    beforeEach(() => {
      layout3d = tgpu
        .bindGroupLayout({
          foo: {
            storageTexture: d.textureStorage3d('rgba8unorm', 'write-only'),
          },
        })
        .$name('example');
      layout2d = tgpu
        .bindGroupLayout({
          foo: {
            storageTexture: d.textureStorage2dArray('rgba8unorm', 'write-only'),
          },
        })
        .$name('example');
    });

    it('populates a simple layout with a raw texture view', ({ root }) => {
      const view = root.device
        .createTexture({
          format: 'rgba8unorm',
          size: [32, 32],
          usage: GPUTextureUsage.TEXTURE_BINDING,
        })
        .createView();

      const bindGroup = root.createBindGroup(layout3d, {
        foo: view,
      });

      expect(root.device.createBindGroupLayout).not.toBeCalled();
      root.unwrap(bindGroup);
      expect(root.device.createBindGroupLayout).toBeCalled();

      expect(root.device.createBindGroup).toBeCalledWith({
        label: 'example',
        layout: root.unwrap(layout3d),
        entries: [
          {
            binding: 0,
            resource: view,
          },
        ],
      });
    });

    it('populates a simple layout with a typed storage texture', ({ root }) => {
      const texture = root
        .createTexture({
          size: [32, 32],
          format: 'rgba8unorm',
          dimension: '3d',
        })
        .$usage('storage');

      const bindGroup = root.createBindGroup(layout3d, {
        foo: texture,
      });

      expect(root.device.createBindGroupLayout).not.toBeCalled();
      root.unwrap(bindGroup);
      expect(root.device.createBindGroupLayout).toBeCalled();

      expect(root.device.createBindGroup).toBeCalledWith({
        label: 'example',
        layout: root.unwrap(layout3d),
        entries: [
          {
            binding: 0,
            resource: {
              label: '<unnamed>',
            },
          },
        ],
      });
    });

    it('populates a simple layout with a typed storage texture view', ({ root }) => {
      const texture = root
        .createTexture({
          size: [32, 32, 32],
          format: 'rgba8unorm',
          dimension: '3d',
        })
        .$usage('storage');

      const bindGroup = root.createBindGroup(layout3d, {
        foo: texture.createView(d.textureStorage3d('rgba8unorm', 'write-only')),
      });

      // TODO: add back when valiation is here
      // root.createBindGroup(layout3d, {
      //   // @ts-expect-error - invalid access
      //   foo: texture.createView('mutable', {
      //     dimension: '3d',
      //   }),
      // });

      expect(root.device.createBindGroupLayout).not.toBeCalled();
      root.unwrap(bindGroup);
      expect(root.device.createBindGroupLayout).toBeCalled();

      expect(root.device.createBindGroup).toBeCalledWith({
        label: 'example',
        layout: root.unwrap(layout3d),
        entries: [
          {
            binding: 0,
            resource: {
              label: 'foo',
            },
          },
        ],
      });
    });

    it('rejects typed storage textures of incorrect type', ({ root }) => {
      const texture2d = root
        .createTexture({
          size: [64, 64],
          format: 'rgba8unorm',
          dimension: '2d',
        })
        .$usage('storage');

      const texture3d = root
        .createTexture({
          size: [64, 64, 64],
          format: 'rgba8unorm',
          dimension: '3d',
        })
        .$usage('storage');

      const texture1d = root
        .createTexture({
          size: [64],
          format: 'rgba8snorm',
          dimension: '1d',
        })
        .$usage('storage');

      // TODO: add back when valiation is here
      // root.createBindGroup(layout3d, {
      //   // @ts-expect-error - incompatible dimension
      //   foo: texture2d,
      // });
      // root.createBindGroup(layout3d, {
      //   // @ts-expect-error - incompatible dimension and format
      //   foo: texture1d,
      // });
      // root.createBindGroup(layout3d, {
      //   foo: texture3d,
      // });
      // root.createBindGroup(layout2d, {
      //   // @ts-expect-error - incompatible dimension
      //   foo: texture3d,
      // });
      // root.createBindGroup(layout2d, {
      //   // @ts-expect-error - incompatible dimension and format
      //   foo: texture1d,
      // });
      // root.createBindGroup(layout2d, {
      //   foo: texture2d,
      // });
    });
  });

  describe('external texture layout', () => {
    let layout: TgpuBindGroupLayout<{
      foo: { externalTexture: d.WgslExternalTexture };
    }>;

    beforeEach(() => {
      layout = tgpu
        .bindGroupLayout({ foo: { externalTexture: d.textureExternal() } })
        .$name('example');
    });

    it('populates a simple layout with a raw texture view', ({ root }) => {
      const externalTexture = root.device.importExternalTexture({
        source: undefined as unknown as HTMLVideoElement,
      });

      const bindGroup = root.createBindGroup(layout, {
        foo: externalTexture,
      });

      expect(root.device.createBindGroupLayout).not.toBeCalled();
      root.unwrap(bindGroup);
      expect(root.device.createBindGroupLayout).toBeCalled();

      expect(root.device.createBindGroup).toBeCalledWith({
        label: 'example',
        layout: root.unwrap(layout),
        entries: [
          {
            binding: 0,
            resource: externalTexture,
          },
        ],
      });
    });

    it('populates a simple layout with a typed texture and texture view', ({ root }) => {
      const texture = root
        .createTexture({ size: [32, 32], format: 'rgba8unorm', mipLevelCount: 4 })
        .$usage('sampled');
      const view = texture.createView(d.texture2d(), { mipLevelCount: 1 });

      root.unwrap(root.createBindGroup(layout, { foo: texture }));
      expect(root.unwrap(texture).createView).toBeCalledWith(
        expect.objectContaining({ dimension: '2d', mipLevelCount: 1 }),
      );

      root.unwrap(root.createBindGroup(layout, { foo: view }));
      expect(root.device.createBindGroup).toHaveBeenLastCalledWith(
        expect.objectContaining({ entries: [{ binding: 0, resource: root.unwrap(view) }] }),
      );
    });
  });

  describe('multiple-entry layout', () => {
    let layout: TgpuBindGroupLayout<{
      a: { uniform: d.Vec3f };
      b: { storage: d.U32; access: 'mutable' };
      _: null;
      d: { storage: d.F32; access: 'readonly' };
    }>;

    beforeEach(() => {
      layout = tgpu
        .bindGroupLayout({
          a: { uniform: d.vec3f },
          b: { storage: d.u32, access: 'mutable' },
          _: null,
          d: { storage: d.f32, access: 'readonly' },
        })
        .$name('example');
    });

    it('requires all non-null entries to be populated', ({ root }) => {
      const aBuffer = root.createBuffer(d.vec3f).$usage('uniform');
      const bBuffer = root.createBuffer(d.u32).$usage('storage');

      expect(() => {
        // @ts-expect-error
        const bindGroup = root.createBindGroup(layout, {
          a: aBuffer,
          b: bBuffer,
        });
      }).toThrowErrorMatchingInlineSnapshot(
        `[Error: Bind group 'example' is missing a required binding 'd']`,
      );
    });

    it('creates bind group in layout-defined order, not the insertion order of the populate parameter', ({
      root,
    }) => {
      const aBuffer = root.createBuffer(d.vec3f).$usage('uniform');
      const bBuffer = root.createBuffer(d.u32).$usage('storage');
      const dBuffer = root.createBuffer(d.f32).$usage('storage');

      const bindGroup = root.createBindGroup(layout, {
        // purposefully out of order
        d: dBuffer,
        b: bBuffer,
        a: aBuffer,
      });

      root.unwrap(bindGroup);

      expect(root.device.createBindGroup).toBeCalledWith({
        label: 'example',
        layout: root.unwrap(layout),
        entries: [
          {
            binding: 0,
            resource: {
              buffer: root.unwrap(aBuffer),
            },
          },
          {
            binding: 1,
            resource: {
              buffer: root.unwrap(bBuffer),
            },
          },
          // note that binding 2 is missing, as it gets skipped on purpose by using the null prop.
          {
            binding: 3,
            resource: {
              buffer: root.unwrap(dBuffer),
            },
          },
        ],
      });
    });
  });

  describe('wide type', () => {
    it('accepts wide buffer', ({ root }) => {
      const layout = tgpu.bindGroupLayout({}) as TgpuBindGroupLayout;
      const anyBuffer = root.createBuffer(d.f32) as TgpuBuffer<d.AnyWgslData>;
      const baseBuffer = root.createBuffer(d.f32) as TgpuBuffer<d.BaseData>;

      root.createBindGroup(layout, {
        foo: anyBuffer,
      });
      root.createBindGroup(layout, {
        foo: baseBuffer,
      });
    });

    it('accepts wide uniform buffer', ({ root }) => {
      const layout = tgpu.bindGroupLayout({}) as TgpuBindGroupLayout;

      const anyBuffer = root.createBuffer(d.f32).$usage('uniform') as TgpuBuffer<d.AnyWgslData> &
        UniformFlag;
      const baseBuffer = root.createBuffer(d.f32).$usage('uniform') as TgpuBuffer<d.BaseData> &
        UniformFlag;

      root.createBindGroup(layout, {
        foo: anyBuffer,
      });
      root.createBindGroup(layout, {
        foo: baseBuffer,
      });
    });

    it('accepts wide buffer binding', ({ root }) => {
      const layout = tgpu.bindGroupLayout({}) as TgpuBindGroupLayout;

      const anyBuffer = root.createUniform(d.f32) as TgpuUniform<d.AnyWgslData>;
      const baseBuffer = root.createUniform(d.f32) as TgpuUniform<d.BaseData>;

      root.createBindGroup(layout, {
        foo: anyBuffer,
      });
      root.createBindGroup(layout, {
        foo: baseBuffer,
      });
    });

    it('allows to write generic function implementations', ({ root }) => {
      function fooLib() {
        const fooBuffer = root.createBuffer(d.f32).$usage('uniform');

        function createGroupWithFoo<T extends { foo: { uniform: d.F32 } }>(
          layout: TgpuBindGroupLayout<T>,
          rest: Omit<ExtractBindGroupInputFromLayout<T>, 'foo'>,
        ) {
          return root.createBindGroup(layout, {
            ...rest,
            foo: fooBuffer,
          } as ExtractBindGroupInputFromLayout<T>);
        }

        return {
          createGroupWithFoo,
        };
      }

      const { createGroupWithFoo } = fooLib();

      const layout = tgpu.bindGroupLayout({
        custom: { storage: d.u32, access: 'readonly' },
        foo: { uniform: d.f32 }, // required by the library
      });

      const customBuffer = root.createBuffer(d.u32).$usage('storage');

      // the library fulfills the `foo` resource
      const group = createGroupWithFoo(layout, { custom: customBuffer });
    });
  });
});
