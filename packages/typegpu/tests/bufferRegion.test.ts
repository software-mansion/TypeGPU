import { describe, expect, expectTypeOf } from 'vitest';
import { d, tgpu } from 'typegpu';
import type { StorageFlag, TgpuBufferRegion, UniformFlag, VertexFlag } from 'typegpu';
import { it } from 'typegpu-testing-utility';

const Boid = d.struct({
  position: d.vec2f,
  velocity: d.vec2f,
});

const Scene = d.struct({
  time: d.f32,
  boids: d.arrayOf(Boid, 100),
});

describe('tgpu.bufferRegion', () => {
  it('covers the element the function returns', ({ root }) => {
    const buffer = root.createBuffer(Scene).$usage('storage');

    const regions = [
      tgpu.bufferRegion(buffer, Boid, (scene) => scene.boids[2]),
      tgpu.bufferRegion(buffer, d.vec2f, (scene) => scene.boids[2]?.velocity),
      // a structurally equal schema
      tgpu.bufferRegion(
        buffer,
        d.struct({ position: d.vec2f, velocity: d.vec2f }),
        (scene) => scene.boids[1],
      ),
      // a prefix of an array
      tgpu.bufferRegion(buffer, d.arrayOf(Boid, 10), (scene) => scene.boids),
      // a run of the array elements starting at an element
      tgpu.bufferRegion(buffer, d.arrayOf(Boid, 10), (scene) => scene.boids[90]),
    ];

    expect(regions.map((region) => [region.offset, region.size])).toStrictEqual([
      [40, 16],
      [48, 8],
      [24, 16],
      [8, 160],
      [1448, 160],
    ]);
  });

  it('rejects schemas that do not fit the element', ({ root }) => {
    const buffer = root.createBuffer(Scene).$usage('storage');

    expect(() =>
      // @ts-expect-error: the function returns a boid, not a vec4f
      tgpu.bufferRegion(buffer, d.vec4f, (scene) => scene.boids[1]),
    ).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot create a region of type 'vec4f' over a value of type 'struct:Boid'. To reinterpret the memory, pass { offsetBytes: 24 } instead of a function.]`,
    );
    expect(() =>
      tgpu.bufferRegion(buffer, d.arrayOf(Boid, 11), (scene) => scene.boids[90]),
    ).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot create a region of type 'arrayOf(struct:Boid, 11)' over a value of type 'struct:Boid' (its array has 10 items from there on). To reinterpret the memory, pass { offsetBytes: 1448 } instead of a function.]`,
    );
  });

  it('starts at a byte offset, the only way into loose schemas', ({ root }) => {
    const words = root.createBuffer(d.arrayOf(d.u32, 64)).$usage('storage').$name('words');
    const colors = root.createBuffer(d.disarrayOf(d.unorm8x4, 4)).$name('colors');

    const boids = tgpu.bufferRegion(words, d.arrayOf(Boid, 2), { offsetBytes: 128 });
    expect([boids.offset, boids.size]).toStrictEqual([128, 32]);

    expect(() =>
      tgpu.bufferRegion(words, d.arrayOf(Boid, 2), { offsetBytes: 240 }),
    ).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot create a region of type 'arrayOf(struct:Boid, 2)' (32 bytes) at offset 240 of buffer 'words' (256 bytes), as it would end past the buffer. Use a smaller schema or a lower offset.]`,
    );
    expect(() =>
      tgpu.bufferRegion(colors, d.vec4f, (colors) => colors[1]),
    ).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot navigate the loose schema of buffer 'colors' with a function. Pass { offsetBytes } instead.]`,
    );
  });

  it('rejects non host-shareable schemas in types', ({ root }) => {
    const buffer = root.createBuffer(d.arrayOf(d.u32, 4));

    // @ts-expect-error
    () => tgpu.bufferRegion(buffer, d.ptrFn(d.u32), { offsetBytes: 4 });
    // @ts-expect-error
    () => tgpu.bufferRegion(buffer, d.comparisonSampler(), { offsetBytes: 4 });
    // @ts-expect-error
    () => tgpu.bufferRegion(buffer, d.bool, { offsetBytes: 4 });
  });

  it('takes its usage flags from the buffer', ({ root }) => {
    const storage = root.createBuffer(Scene).$usage('storage');
    const uniform = root.createBuffer(Scene).$usage('uniform', 'vertex');

    const storageRegion = tgpu.bufferRegion(storage, Boid, (scene) => scene.boids[0]);
    const uniformRegion = tgpu.bufferRegion(uniform, Boid, (scene) => scene.boids[0]);

    expectTypeOf(storageRegion).toEqualTypeOf<TgpuBufferRegion<typeof Boid> & StorageFlag>();
    expectTypeOf(uniformRegion).toEqualTypeOf<
      TgpuBufferRegion<typeof Boid> & UniformFlag & VertexFlag
    >();
    const pool = root.createBuffer(d.arrayOf(d.u32, 16)).$usage('storage', 'vertex', 'index');
    const positions = d.disarrayOf(d.float32x3, 4);
    expectTypeOf(tgpu.bufferRegion(pool, positions, { offsetBytes: 0 })).toEqualTypeOf<
      TgpuBufferRegion<typeof positions> & VertexFlag
    >();
    expectTypeOf(tgpu.bufferRegion(pool, d.vec2u, { offsetBytes: 0 })).toEqualTypeOf<
      TgpuBufferRegion<d.Vec2u> & StorageFlag & VertexFlag
    >();
    // @ts-expect-error: the buffer is not usable as a uniform
    expect(() => storageRegion.as('uniform')).toThrow();
  });
});

describe('buffer region IO', () => {
  it("writes and patches only its bytes, through the buffer's CPU copy", ({ root, device }) => {
    const buffer = root.createBuffer(Scene).$usage('storage');
    const rawBuffer = root.unwrap(buffer);
    const third = tgpu.bufferRegion(buffer, Boid, (scene) => scene.boids[2]);

    third.write({ position: d.vec2f(1, 2), velocity: d.vec2f(3, 4) });
    third.patch({ velocity: d.vec2f(5, 6) });

    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 40, buffer.arrayBuffer, 40, 16],
      [rawBuffer, 48, new Uint8Array(new Float32Array([5, 6]).buffer)],
    ]);
    expect([...new Float32Array(buffer.arrayBuffer, 40, 4)]).toStrictEqual([1, 2, 5, 6]);
  });

  it('writes raw bytes from typed arrays as they are', ({ root, device }) => {
    const buffer = root.createBuffer(Scene).$usage('storage');
    const rawBuffer = root.unwrap(buffer);
    const boids = tgpu.bufferRegion(buffer, d.arrayOf(Boid, 4), (scene) => scene.boids);
    const rows = new Float32Array([0, 0, 0, 0, 1, 2, 3, 4]);

    boids.write(rows.subarray(4), { startOffset: 16 });

    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 24, buffer.arrayBuffer, 24, 16],
    ]);
    expect([...new Float32Array(buffer.arrayBuffer, 24, 4)]).toStrictEqual([1, 2, 3, 4]);
  });

  it('keeps writes inside the region', ({ root }) => {
    const buffer = root.createBuffer(d.arrayOf(d.u32, 3));
    const middle = tgpu.bufferRegion(buffer, d.u32, (words) => words[1]);

    middle.write(new Uint32Array([1, 2]), { endOffset: 8 });

    expect([...new Uint32Array(buffer.arrayBuffer)]).toStrictEqual([0, 1, 0]);
  });

  it('rejects writes that do not start and end at a multiple of 4 bytes', ({ root }) => {
    const buffer = root.createBuffer(d.arrayOf(d.f16, 5)).$usage('storage').$name('halves');
    const second = tgpu.bufferRegion(buffer, d.f16, (halves) => halves[1]);

    expect(() => second.clear()).toThrow('Cannot write to bytes 2-4');
    expect(() => second.write(1)).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot write to bytes 2-4 of buffer 'halves'. WebGPU requires writes to start and end at a multiple of 4 bytes. Align the range to 4 bytes, write the whole buffer, or use 4-byte elements (e.g. d.u32 instead of d.u16).]`,
    );
    // a region that ends the buffer covers its trailing padding
    expect(() => tgpu.bufferRegion(buffer, d.f16, (halves) => halves[4]).write(1)).not.toThrow();
  });

  it('clears, copies and reads only its bytes', async ({ root, commandEncoder }) => {
    const source = root.createBuffer(Scene).$usage('storage');
    const target = root.createBuffer(d.arrayOf(Boid, 8)).$usage('storage').$name('boids');
    const encoder = root.createCommandEncoder();
    const third = tgpu.bufferRegion(target, Boid, (boids) => boids[3]);

    third.clear(encoder);
    third.copyFrom(
      tgpu.bufferRegion(source, Boid, (scene) => scene.boids[2]),
      encoder,
    );
    await third.read();

    expect(commandEncoder.mock.clearBuffer).toHaveBeenCalledWith(root.unwrap(target), 48, 16);
    expect(commandEncoder.mock.copyBufferToBuffer.mock.calls).toStrictEqual([
      [root.unwrap(source), 40, root.unwrap(target), 48, 16],
      [root.unwrap(target), 48, expect.anything(), 0, 16],
    ]);
    expect(() =>
      third.copyFrom(tgpu.bufferRegion(target, Boid, (boids) => boids[0])),
    ).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot copy within buffer 'boids'. WebGPU does not allow a buffer to be both the source and the destination of a copy; copy through a second buffer or a compute shader instead.]`,
    );

    const words = root.createBuffer(d.arrayOf(d.u32, 3)).$name('words');
    expect(() =>
      words.copyFrom(tgpu.bufferRegion(source, d.arrayOf(d.u32, 2), { offsetBytes: 0 })),
    ).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot copy 12 bytes into buffer 'words' from a region of 8 bytes.]`,
    );
  });
});

describe('binding buffer regions', () => {
  const Frame = d.struct({
    time: d.f32,
    boids: d.align(256, d.arrayOf(Boid, 10)),
  });

  it('binds only its bytes in bind groups and as a fixed resource', ({ root, device }) => {
    const buffer = root.createBuffer(Frame).$usage('storage');
    const nextBuffer = root.createBuffer(Frame).$usage('storage');
    const boids = tgpu.bufferRegion(buffer, d.arrayOf(Boid, 10), (frame) => frame.boids);
    const nextBoids = tgpu
      .bufferRegion(nextBuffer, d.arrayOf(Boid, 10), (frame) => frame.boids)
      .$name('nextBoids');
    const mutableBoids = nextBoids.as('mutable');
    const layout = tgpu.bindGroupLayout({
      boids: { storage: d.arrayOf(Boid, 10) },
      mutableBoids: { storage: d.arrayOf(Boid, 10), access: 'mutable' },
    });

    root.unwrap(root.createBindGroup(layout, { boids, mutableBoids }));
    () =>
      root.createBindGroup(layout, {
        // @ts-expect-error: the layout expects an array of boids
        boids: tgpu.bufferRegion(buffer, Boid, { offsetBytes: 256 }),
      });

    const main = tgpu.computeFn({ workgroupSize: [1] })(() => {
      'use gpu';
      mutableBoids.$[0]!.velocity *= 0.5;
    });
    const pipeline = root.createComputePipeline({ compute: main });
    pipeline.dispatchWorkgroups(1);

    expect(tgpu.resolve([pipeline])).toMatchInlineSnapshot(`
      "struct Boid {
        position: vec2f,
        velocity: vec2f,
      }

      @group(0) @binding(0) var<storage, read_write> nextBoids: array<Boid, 10>;

      @compute @workgroup_size(1) fn main() {
        nextBoids[0i].velocity *= 0.5;
      }"
    `);
    const region = { buffer: root.unwrap(buffer), offset: 256, size: 160 };
    const nextRegion = { buffer: root.unwrap(nextBuffer), offset: 256, size: 160 };
    expect(device.mock.createBindGroup.mock.calls.map(([desc]) => desc.entries)).toStrictEqual([
      [
        { binding: 0, resource: region },
        { binding: 1, resource: nextRegion },
      ],
      [{ binding: 0, resource: nextRegion }],
    ]);
  });

  it("binds only at offsets the device's alignment allows", ({ root, device }) => {
    const buffer = root.createBuffer(Scene).$usage('uniform').$name('scene');
    const third = tgpu.bufferRegion(buffer, Boid, (scene) => scene.boids[2]).$name('third');
    const layout = tgpu.bindGroupLayout({ boid: { uniform: Boid } });

    expect(() =>
      root.unwrap(root.createBindGroup(layout, { boid: third })),
    ).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot bind region 'third' of buffer 'scene' as a uniform buffer: its offset (40 bytes) is not a multiple of minUniformBufferOffsetAlignment (256 bytes on this device). Place the region at a multiple of 256 bytes (e.g. wrap its struct member in d.align(256, ...)), or bind the whole buffer and access the region through it.]`,
    );

    Object.assign(device.mock.limits, { minUniformBufferOffsetAlignment: 8 });
    root.unwrap(root.createBindGroup(layout, { boid: third }));
    expect(device.mock.createBindGroup.mock.lastCall?.[0].entries).toStrictEqual([
      { binding: 0, resource: { buffer: root.unwrap(buffer), offset: 40, size: 16 } },
    ]);
  });

  it('unwraps to a GPUBufferBinding', ({ root }) => {
    const buffer = root.createBuffer(Scene).$usage('storage');
    const third = tgpu.bufferRegion(buffer, Boid, (scene) => scene.boids[2]).$name('third');

    expect(root.unwrap(third)).toStrictEqual({ buffer: root.unwrap(buffer), offset: 40, size: 16 });
    // @ts-expect-error: region bindings do not unwrap to a GPUBuffer
    expect(() => root.unwrap(third.as('readonly'))).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot unwrap the readonly binding of region 'third' into a GPUBuffer. Unwrap the region to get its GPUBufferBinding.]`,
    );
  });
});

describe('buffer regions as vertex, index and indirect buffers', () => {
  it('draws from regions of one buffer', ({ root, renderPassEncoder }) => {
    const pool = root.createBuffer(d.arrayOf(d.u32, 128)).$usage('vertex', 'index', 'indirect');
    const rawPool = root.unwrap(pool);
    const positions = tgpu.bufferRegion(pool, d.disarrayOf(d.float32x3, 4), { offsetBytes: 64 });
    const indices = tgpu.bufferRegion(pool, d.arrayOf(d.u16, 6), { offsetBytes: 256 });
    const args = tgpu.bufferRegion(pool, d.arrayOf(d.u32, 5), { offsetBytes: 384 });
    const vertexLayout = tgpu.vertexLayout(d.disarrayOf(d.float32x3));

    const pipeline = root
      .createRenderPipeline({
        attribs: { position: vertexLayout.attrib },
        vertex: ({ position }) => {
          'use gpu';
          return { $position: d.vec4f(position, 1) };
        },
        fragment: () => {
          'use gpu';
          return d.vec4f(1);
        },
        targets: { format: 'rgba8unorm' },
      })
      .withColorAttachment({ view: {} as GPUTextureView })
      .with(vertexLayout, positions)
      // offsets count from the start of the region
      .withIndexBuffer(indices, 1, 3);

    pipeline.drawIndexedIndirect(args);

    expect(renderPassEncoder.mock.setVertexBuffer).toHaveBeenCalledWith(0, rawPool, 64, 48);
    expect(renderPassEncoder.mock.setIndexBuffer).toHaveBeenCalledWith(rawPool, 'uint16', 258, 6);
    expect(renderPassEncoder.mock.drawIndexedIndirect).toHaveBeenCalledWith(rawPool, 384);
  });

  it('dispatches with arguments read from a region', ({ root, computePassEncoder }) => {
    const Args = d.struct({ count: d.u32, dispatch: d.vec3u });
    const buffer = root.createBuffer(d.arrayOf(Args, 4)).$usage('indirect');
    const third = tgpu.bufferRegion(buffer, Args, (args) => args[2]);
    const pipeline = root.createComputePipeline({
      compute: tgpu.computeFn({ workgroupSize: [1] })(() => {}),
    });

    pipeline.dispatchWorkgroupsIndirect(
      third,
      d.memoryLayoutOf(Args, (args) => args.dispatch),
    );

    expect(computePassEncoder.mock.dispatchWorkgroupsIndirect).toHaveBeenCalledWith(
      root.unwrap(buffer),
      80,
    );
    expect(() => pipeline.dispatchWorkgroupsIndirect(third, 24)).toThrowErrorMatchingInlineSnapshot(
      `[Error: Buffer too small for dispatchWorkgroupsIndirect. Required: 12 bytes at offset 24, but buffer is only 32 bytes.]`,
    );
  });
});
