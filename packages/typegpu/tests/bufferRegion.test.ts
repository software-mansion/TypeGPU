import { describe, expect } from 'vitest';
import { d, tgpu } from 'typegpu';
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
