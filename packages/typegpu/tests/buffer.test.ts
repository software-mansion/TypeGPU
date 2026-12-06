import { attest } from '@ark/attest';
import { describe, expect, expectTypeOf, vi } from 'vitest';
import { d, common } from 'typegpu';
import { sizeOf } from 'typegpu/data';
import type {
  TgpuBuffer,
  ValidateBufferSchema,
  ValidUsagesFor,
  TgpuUniformBuffer,
  TgpuStorageBuffer,
  TgpuVertexBuffer,
  TgpuIndexBuffer,
} from 'typegpu';
import { it } from 'typegpu-testing-utility';

function toUint8Array(...arrays: Array<ArrayBufferView>): Uint8Array {
  let totalByteLength = 0;
  for (const arr of arrays) {
    totalByteLength += arr.byteLength;
  }

  const merged = new Uint8Array(totalByteLength);
  let offset = 0;
  for (const arr of arrays) {
    merged.set(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength), offset);
    offset += arr.byteLength;
  }

  return merged;
}

describe('TgpuBuffer', () => {
  it('widens storage buffers with a generic array schema', ({ root }) => {
    function bar(buffer: TgpuStorageBuffer<d.WgslArray>) {
      return buffer;
    }

    function foo<T extends d.WgslArray>(buffer: TgpuStorageBuffer<T>) {
      return bar(buffer);
    }

    const buffer = root.createBuffer(d.arrayOf(d.vec4f, 2)).$usage('storage');
    expect(foo(buffer)).toBe(buffer);
  });

  it('widens a concrete storage buffer to an unspecified array schema', ({ root }) => {
    function widen(buffer: TgpuStorageBuffer<d.WgslArray>) {
      return buffer;
    }

    const buffer = root.createBuffer(d.arrayOf(d.vec4f, 2)).$usage('storage');
    expect(widen(buffer)).toBe(buffer);
  });

  it('widens buffers of array and disarray unions', ({ root }) => {
    type Wide = d.WgslArray | d.Disarray;
    type Narrow = d.WgslArray<d.Vec4f> | d.Disarray<d.Vec4f>;

    expectTypeOf<TgpuBuffer<Narrow>>().toExtend<TgpuBuffer<Wide>>();
    expectTypeOf<TgpuBuffer<Wide>>().not.toExtend<TgpuBuffer<Narrow>>();
    expectTypeOf<TgpuVertexBuffer<Narrow>>().toExtend<TgpuVertexBuffer<Wide>>();

    const widen = (buffer: TgpuBuffer<Narrow>): TgpuBuffer<Wide> => buffer;
    const widenVertex = (buffer: TgpuVertexBuffer<Narrow>): TgpuVertexBuffer<Wide> => buffer;
    const array = root.createBuffer(d.arrayOf(d.vec4f, 2)).$usage('vertex');
    const disarray = root.createBuffer(d.disarrayOf(d.vec4f, 2)).$usage('vertex');

    expect(widen(array)).toBe(array);
    expect(widen(disarray)).toBe(disarray);
    expect(widenVertex(array)).toBe(array);
    expect(widenVertex(disarray)).toBe(disarray);
  });

  it('accepts any array buffer when widened to TgpuBuffer<WgslArray>', ({ root }) => {
    expectTypeOf<TgpuBuffer<d.WgslArray<d.F32>>>().toExtend<TgpuBuffer<d.WgslArray>>();
    expectTypeOf<TgpuBuffer<d.WgslArray<d.Vec3f>>>().toExtend<TgpuBuffer<d.WgslArray>>();
    expectTypeOf<TgpuBuffer<d.WgslArray<d.WgslStruct<{ value: d.F32 }>>>>().toExtend<
      TgpuBuffer<d.WgslArray>
    >();
    expectTypeOf<TgpuBuffer<d.WgslArray<d.WgslArray<d.F32>>>>().toExtend<TgpuBuffer<d.WgslArray>>();
    expectTypeOf<TgpuBuffer<d.WgslArray>>().not.toExtend<TgpuBuffer<d.WgslArray<d.F32>>>();

    const widen = <T extends d.BaseData>(
      buffer: TgpuBuffer<d.WgslArray<T>>,
    ): TgpuBuffer<d.WgslArray> => buffer;

    const buffer = root.createBuffer(d.arrayOf(d.f32, 2));
    expectTypeOf(buffer).toExtend<TgpuBuffer<d.WgslArray>>();
    const storageBuffer: TgpuStorageBuffer<d.WgslArray> = buffer.$usage('storage');
    expect(storageBuffer).toBe(buffer);
    expect(widen(buffer)).toBe(buffer);

    const arrayBuffers: TgpuBuffer<d.WgslArray>[] = [
      root.createBuffer(d.arrayOf(d.f16, 2)).$usage('storage'),
      root.createBuffer(d.arrayOf(d.i32, 2)).$usage('storage'),
      root.createBuffer(d.arrayOf(d.u32, 2)).$usage('storage'),
      root.createBuffer(d.arrayOf(d.u16, 2)).$usage('index'),
      root.createBuffer(d.arrayOf(d.vec3f, 2)).$usage('vertex'),
      root.createBuffer(d.arrayOf(d.mat4x4f, 2)).$usage('uniform'),
      root.createBuffer(d.arrayOf(d.struct({ value: d.f32 }), 2)).$usage('storage'),
      root.createBuffer(d.arrayOf(d.arrayOf(d.f32, 2), 2)).$usage('storage'),
    ];
    expect(arrayBuffers).toHaveLength(8);
  });

  it('should be namable', ({ root }) => {
    const buffer = root.createBuffer(d.u32).$name('myBuffer');

    const rawBuffer = root.unwrap(buffer);

    expect(rawBuffer).toBeDefined();
    expect(rawBuffer.label).toBe('myBuffer');
  });

  it('should properly clear a buffer', ({ root, commandEncoder }) => {
    const buffer = root.createBuffer(d.u32);

    buffer.clear();

    const rawBuffer = root.unwrap(buffer);
    expect(rawBuffer).toBeDefined();

    expect(commandEncoder.mock.clearBuffer).toHaveBeenCalledExactlyOnceWith(rawBuffer);
  });

  it('should clear a mapped buffer', ({ root }) => {
    const mappedBuffer = root.device.createBuffer({
      size: 12,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      mappedAtCreation: true,
    });

    const buffer = root.createBuffer(d.arrayOf(d.u32, 3), mappedBuffer);
    buffer.clear();

    expect(mappedBuffer.getMappedRange).toHaveBeenCalled();
    expect(mappedBuffer.unmap).not.toHaveBeenCalled();
  });

  it('should properly write to buffer', ({ root, device }) => {
    const buffer = root.createBuffer(d.u32);

    buffer.write(3);

    const rawBuffer = root.unwrap(buffer);
    expect(rawBuffer).toBeDefined();

    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 0, new Uint32Array([3]).buffer, 0, 4],
    ]);
  });

  it('should properly write to complex buffer', ({ root }) => {
    const s1 = d.struct({ a: d.u32, b: d.u32, c: d.vec3i });
    const s2 = d.struct({ a: d.u32, b: s1, c: d.vec4u });

    const dataBuffer = root.createBuffer(s2).$usage('uniform');

    root.unwrap(dataBuffer);
    expect(root.device.createBuffer).toBeCalledWith({
      label: 'dataBuffer',
      mappedAtCreation: false,
      size: 64,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });

    dataBuffer.write({
      a: 3,
      b: { a: 4, b: 5, c: d.vec3i(6, 7, 8) },
      c: d.vec4u(9, 10, 11, 12),
    });

    const mockBuffer = root.unwrap(dataBuffer);
    expect(mockBuffer).toBeDefined();

    expect(root.device.queue.writeBuffer).toBeCalledWith(mockBuffer, 0, new ArrayBuffer(64), 0, 64);
  });

  it('should initialize a buffer from a mapped callback using common.writeSoA', ({ root }) => {
    const Entry = d.struct({
      id: d.u32,
      values: d.arrayOf(d.vec3f, 2),
    });

    const buffer = root.createBuffer(d.arrayOf(Entry, 2), (mappedBuffer) => {
      common.writeSoA(mappedBuffer, {
        id: new Uint32Array([10, 20]),
        values: new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
      });
    });

    const rawBuffer = root.unwrap(buffer);
    const writtenBuffer = vi.mocked(rawBuffer.getMappedRange).mock.results[0]?.value as ArrayBuffer;

    expect(root.device.createBuffer).toBeCalledWith(
      expect.objectContaining({
        mappedAtCreation: true,
        size: sizeOf(d.arrayOf(Entry, 2)),
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
      }),
    );
    expect(rawBuffer.getMappedRange).toHaveBeenCalledTimes(1);
    expect(root.device.queue.writeBuffer).not.toHaveBeenCalled();
    const ids = [
      new DataView(writtenBuffer).getUint32(0, true),
      new DataView(writtenBuffer).getUint32(48, true),
    ];
    const values = [
      new Float32Array(writtenBuffer, 16, 3),
      new Float32Array(writtenBuffer, 32, 3),
      new Float32Array(writtenBuffer, 64, 3),
      new Float32Array(writtenBuffer, 80, 3),
    ];

    expect(ids).toStrictEqual([10, 20]);
    expect([...values[0]!]).toStrictEqual([1, 2, 3]);
    expect([...values[1]!]).toStrictEqual([4, 5, 6]);
    expect([...values[2]!]).toStrictEqual([7, 8, 9]);
    expect([...values[3]!]).toStrictEqual([10, 11, 12]);
  });

  it('should write to a mapped buffer', ({ root }) => {
    const mappedBuffer = root.device.createBuffer({
      size: 12,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      mappedAtCreation: true,
    });

    const buffer = root.createBuffer(d.arrayOf(d.u32, 3), mappedBuffer);
    buffer.write([1, 2, 3]);

    expect(mappedBuffer.getMappedRange).toHaveBeenCalled();
    expect(mappedBuffer.unmap).not.toHaveBeenCalled();
  });

  it('should write to a mapped buffer', ({ root }) => {
    const buffer = root.createBuffer(d.arrayOf(d.u32, 3), () => {
      buffer.write([1, 2, 3]);

      const layout = d.memoryLayoutOf(d.arrayOf(d.u32, 3), (a) => a[1]);
      buffer.write([22], { startOffset: layout.offset });
    });

    const rawBuffer = root.unwrap(buffer);
    const writtenBuffer = vi.mocked(rawBuffer.getMappedRange).mock.results[0]?.value as ArrayBuffer;
    expect([...new Uint32Array(writtenBuffer)]).toStrictEqual([1, 22, 3]);
  });

  it('should write a scalar array chunk from startOffset through the end when endOffset is omitted', ({
    root,
    device,
  }) => {
    const schema = d.arrayOf(d.u32, 6);
    const buffer = root.createBuffer(schema);
    const rawBuffer = root.unwrap(buffer);
    const layout = d.memoryLayoutOf(schema, (a) => a[3]);

    buffer.write([4, 5, 6], {
      startOffset: layout.offset,
    });

    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [
        rawBuffer,
        layout.offset,
        expect.any(ArrayBuffer),
        layout.offset,
        sizeOf(schema) - layout.offset,
      ],
    ]);

    const uploadedBuffer = device.mock.queue.writeBuffer.mock.calls[0]?.[2] as ArrayBuffer;
    expect([...new Uint32Array(uploadedBuffer)]).toStrictEqual([0, 0, 0, 4, 5, 6]);
  });

  it('should write a padded array chunk from startOffset through the end when endOffset is omitted', ({
    root,
    device,
  }) => {
    const schema = d.arrayOf(d.vec3u, 4);
    const buffer = root.createBuffer(schema);
    const rawBuffer = root.unwrap(buffer);
    const layout = d.memoryLayoutOf(schema, (a) => a[1]?.x);

    buffer.write([d.vec3u(4, 5, 6), d.vec3u(7, 8, 9), d.vec3u(10, 11, 12)], {
      startOffset: layout.offset,
    });

    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [
        rawBuffer,
        layout.offset,
        expect.any(ArrayBuffer),
        layout.offset,
        sizeOf(schema) - layout.offset,
      ],
    ]);

    const uploadedBuffer = device.mock.queue.writeBuffer.mock.calls[0]?.[2] as ArrayBuffer;
    expect([...new Uint32Array(uploadedBuffer)]).toStrictEqual([
      0, 0, 0, 0, 4, 5, 6, 0, 7, 8, 9, 0, 10, 11, 12, 0,
    ]);
  });

  it('should write only the provided scalar elements and not to the end of the buffer when endOffset is omitted', ({
    root,
    device,
  }) => {
    const schema = d.arrayOf(d.u32, 6);
    const buffer = root.createBuffer(schema);
    const rawBuffer = root.unwrap(buffer);

    buffer.write([4, 5], { startOffset: 4 });

    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 4, expect.any(ArrayBuffer), 4, 8],
    ]);

    const uploadedBuffer = device.mock.queue.writeBuffer.mock.calls[0]?.[2] as ArrayBuffer;
    expect([...new Uint32Array(uploadedBuffer)]).toStrictEqual([0, 4, 5, 0, 0, 0]);
  });

  it('should write only the provided padded elements and not to the end of the buffer when endOffset is omitted', ({
    root,
    device,
  }) => {
    const schema = d.arrayOf(d.vec3u, 4);
    const buffer = root.createBuffer(schema);
    const rawBuffer = root.unwrap(buffer);
    const layout = d.memoryLayoutOf(schema, (a) => a[1]);

    buffer.write([d.vec3u(4, 5, 6)], { startOffset: layout.offset });

    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, layout.offset, expect.any(ArrayBuffer), layout.offset, 16],
    ]);

    const uploadedBuffer = device.mock.queue.writeBuffer.mock.calls[0]?.[2] as ArrayBuffer;
    expect([...new Uint32Array(uploadedBuffer)]).toStrictEqual([
      0, 0, 0, 0, 4, 5, 6, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
  });

  it('should write a TypedArray up to startOffset + byteLength when endOffset is omitted', ({
    root,
    device,
  }) => {
    const schema = d.arrayOf(d.f32, 8);
    const buffer = root.createBuffer(schema);
    const rawBuffer = root.unwrap(buffer);

    const data = new Float32Array([1, 2]);
    buffer.write(data, { startOffset: 8 });

    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 8, expect.any(ArrayBuffer), 8, 8],
    ]);

    const uploadedBuffer = device.mock.queue.writeBuffer.mock.calls[0]?.[2] as ArrayBuffer;
    expect([...new Float32Array(uploadedBuffer)]).toStrictEqual([0, 0, 1, 2, 0, 0, 0, 0]);
  });

  it('should write an array of structs from a given startOffset until the values are exhausted when endOffset is omitted', ({
    root,
    device,
  }) => {
    const simpleStruct = d.struct({ a: d.u32, b: d.vec3i });
    const nestedStruct = d.struct({ x: d.f32, y: simpleStruct });

    const schema = d.arrayOf(nestedStruct, 4);
    const buffer = root.createBuffer(schema);
    const rawBuffer = root.unwrap(buffer);
    const layout = d.memoryLayoutOf(schema, (a) => a[1]);

    buffer.write([{ x: 1, y: { a: 2, b: [3, 4, 5] } }], { startOffset: layout.offset });

    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, layout.offset, expect.any(ArrayBuffer), layout.offset, 48],
    ]);

    const emptyStruct = new Float32Array(new ArrayBuffer(48));
    const uploadedBuffer = device.mock.queue.writeBuffer.mock.calls[0]?.[2] as ArrayBuffer;
    expect([...new Float32Array(uploadedBuffer, 0, 12)]).toStrictEqual([...emptyStruct]);
    expect([...new Float32Array(uploadedBuffer, 48, 1)]).toStrictEqual([1]);
    expect([...new Uint32Array(uploadedBuffer, 64, 1)]).toStrictEqual([2]);
    expect([...new Int32Array(uploadedBuffer, 80, 3)]).toStrictEqual([3, 4, 5]);
  });

  it('should write a single padded element when both startOffset and endOffset are provided', ({
    root,
    device,
  }) => {
    const schema = d.arrayOf(d.vec3u, 4);
    const buffer = root.createBuffer(schema);
    const rawBuffer = root.unwrap(buffer);
    const startLayout = d.memoryLayoutOf(schema, (a) => a[1]);
    const endLayout = d.memoryLayoutOf(schema, (a) => a[2]);

    buffer.write([d.vec3u(4, 5, 6)], {
      startOffset: startLayout.offset,
      endOffset: endLayout.offset,
    });

    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [
        rawBuffer,
        startLayout.offset,
        expect.any(ArrayBuffer),
        startLayout.offset,
        endLayout.offset - startLayout.offset,
      ],
    ]);

    const uploadedBuffer = device.mock.queue.writeBuffer.mock.calls[0]?.[2] as ArrayBuffer;
    expect([...new Uint32Array(uploadedBuffer)]).toStrictEqual([
      0, 0, 0, 0, 4, 5, 6, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
  });

  it('should write a single padded element to a mapped buffer when both startOffset and endOffset are provided', ({
    root,
  }) => {
    const schema = d.arrayOf(d.vec3u, 4);
    const mappedBuffer = root.device.createBuffer({
      size: sizeOf(schema),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      mappedAtCreation: true,
    });
    const buffer = root.createBuffer(schema, mappedBuffer);
    const startLayout = d.memoryLayoutOf(schema, (a) => a[1]);
    const endLayout = d.memoryLayoutOf(schema, (a) => a[2]);

    buffer.write([d.vec3u(4, 5, 6)], {
      startOffset: startLayout.offset,
      endOffset: endLayout.offset,
    });

    const writtenBuffer = vi.mocked(mappedBuffer.getMappedRange).mock.results[0]
      ?.value as ArrayBuffer;
    expect([...new Uint32Array(writtenBuffer)]).toStrictEqual([
      0, 0, 0, 0, 4, 5, 6, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
  });

  it('should map a mappable buffer before reading', async ({ root }) => {
    const rawBuffer = root.device.createBuffer({
      size: 12,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const buffer = root.createBuffer(d.arrayOf(d.u32, 3), rawBuffer);
    const data = await buffer.read();

    expect(root.device.createBuffer).toHaveBeenCalledOnce(); // No staging buffer was created
    expect(rawBuffer.mapAsync).toHaveBeenCalled();
    expect(data).toBeDefined();
  });

  it('should read from a mapped buffer', async ({ root }) => {
    const mappedBuffer = root.device.createBuffer({
      size: 12,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    await mappedBuffer.mapAsync(GPUMapMode.READ);

    const buffer = root.createBuffer(d.arrayOf(d.u32, 3), mappedBuffer);
    const data = await buffer.read();

    expect(root.device.createBuffer).toHaveBeenCalledOnce(); // only creating the mapped buffer
    expect(data).toBeDefined();
    expect(mappedBuffer.getMappedRange).toHaveBeenCalled();
    expect(mappedBuffer.unmap).not.toHaveBeenCalled();
  });

  it('should read from a mappable buffer', async ({ root }) => {
    const rawBuffer = root.device.createBuffer({
      size: 12,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const buffer = root.createBuffer(d.arrayOf(d.u32, 3), rawBuffer);
    const data = await buffer.read();

    expect(root.device.createBuffer).toHaveBeenCalledOnce(); // No staging buffer was created
    expect(data).toBeDefined();
    expect(rawBuffer.getMappedRange).toHaveBeenCalled();
    expect(rawBuffer.unmap).toHaveBeenCalled();
  });

  it('should read from a buffer', async ({ root, device, commandEncoder }) => {
    const buffer = root.createBuffer(d.arrayOf(d.u32, 3));
    const data = await buffer.read();

    expect(device.mock.createBuffer.mock.calls).toStrictEqual([
      // First call (raw buffer)
      [
        {
          label: 'buffer',
          mappedAtCreation: false,
          size: 12,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
        },
      ],
      // Second call (staging buffer)
      [
        {
          size: 12,
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        },
      ],
    ]);

    const stagingBuffer = device.mock.createBuffer.mock.results[1]?.value as GPUBuffer;

    expect(commandEncoder.copyBufferToBuffer).toHaveBeenCalledWith(
      buffer.buffer,
      0,
      stagingBuffer,
      0,
      12,
    );
    expect(device.queue.submit).toHaveBeenCalled();
    expect(stagingBuffer.mapAsync).toHaveBeenCalled();
    expect(stagingBuffer.getMappedRange).toHaveBeenCalled();
    expect(stagingBuffer.unmap).toHaveBeenCalled();
    expect(stagingBuffer.destroy).toHaveBeenCalled();

    expect(data).toBeDefined();
  });

  it('should not destroy passed in external buffer', ({ root }) => {
    const rawBuffer = root.device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.COPY_DST,
    });

    const buffer = root.createBuffer(d.f32, rawBuffer);
    buffer.destroy();

    expect(rawBuffer.destroy).not.toHaveBeenCalled();
  });

  it('should destroy inner buffer if it was responsible for creating it', ({ root }) => {
    const buffer = root.createBuffer(d.f32);
    const rawBuffer = root.unwrap(buffer); // Triggering the creation of a buffer
    buffer.destroy();

    expect(rawBuffer.destroy).toHaveBeenCalled();
    expect(() => root.unwrap(buffer)).toThrow();
  });

  it('should allow for partial writes', ({ root, device }) => {
    const buffer = root.createBuffer(d.struct({ a: d.u32, b: d.u32 }));
    const rawBuffer = root.unwrap(buffer);
    expect(rawBuffer).toBeDefined();

    buffer.writePartial({ a: 3 });
    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 0, toUint8Array(new Uint32Array([3]))],
    ]);
    device.mock.queue.writeBuffer.mockClear();

    buffer.writePartial({ b: 4 });
    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 4, toUint8Array(new Uint32Array([4]))],
    ]);
    device.mock.queue.writeBuffer.mockClear();

    buffer.writePartial({ a: 5, b: 6 }); // should merge the writes
    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 0, toUint8Array(new Uint32Array([5, 6]))],
    ]);
  });

  it('should allow for partial writes with complex data', ({ root, device }) => {
    const buffer = root.createBuffer(
      d.struct({
        a: d.u32,
        b: d.struct({ c: d.vec2f }),
        d: d.arrayOf(d.u32, 3),
      }),
    );
    const rawBuffer = root.unwrap(buffer);
    expect(rawBuffer).toBeDefined();

    buffer.writePartial({ a: 3 });
    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 0, toUint8Array(new Uint32Array([3]))],
    ]);
    device.mock.queue.writeBuffer.mockClear();

    buffer.writePartial({ b: { c: d.vec2f(1, 2) } });
    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 8, toUint8Array(new Float32Array([1, 2]))],
    ]);
    device.mock.queue.writeBuffer.mockClear();

    buffer.writePartial({
      d: [
        { idx: 0, value: 1 },
        { idx: 2, value: 3 },
      ],
    });
    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 16, toUint8Array(new Uint32Array([1]))],
      [rawBuffer, 24, toUint8Array(new Uint32Array([3]))],
    ]);
    device.mock.queue.writeBuffer.mockClear();

    buffer.writePartial({
      b: { c: d.vec2f(3, 4) },
      d: [
        { idx: 0, value: 2 },
        { idx: 1, value: 3 },
      ],
    }); // should merge the writes
    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 8, toUint8Array(new Float32Array([3, 4]), new Uint32Array([2, 3]))],
    ]);
  });

  it('should allow for partial writes with loose data', ({ root, device }) => {
    const buffer = root.createBuffer(
      d.unstruct({
        a: d.disarrayOf(d.unorm16x2, 4),
        b: d.snorm8x2,
        c: d.unstruct({ d: d.u32 }),
      }),
    );

    buffer.writePartial({ a: [{ idx: 2, value: d.vec2f(0.5, 0.5) }] });

    const rawBuffer = root.unwrap(buffer);
    expect(rawBuffer).toBeDefined();

    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 8, new Uint8Array([0, 128, 0, 128])],
    ]);

    // `b` is 2 bytes long and `c` starts at byte 18, which WebGPU cannot write to on their own
    expect(() => buffer.writePartial({ b: d.vec2f(-0.5, 0.5) })).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot write to bytes 16-18 of buffer 'buffer'. WebGPU requires writes to start and end at a multiple of 4 bytes. Align the range to 4 bytes, write the whole buffer, or use 4-byte elements (e.g. d.u32 instead of d.u16).]`,
    );
    expect(() => buffer.writePartial({ c: { d: 3 } })).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot write to bytes 18-22 of buffer 'buffer'. WebGPU requires writes to start and end at a multiple of 4 bytes. Align the range to 4 bytes, write the whole buffer, or use 4-byte elements (e.g. d.u32 instead of d.u16).]`,
    );

    // Patching `b` and `c` together covers bytes 16-22, which reaches the end of the schema
    buffer.writePartial({ b: d.vec2f(-0.5, 0.5), c: { d: 3 } });

    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 8, new Uint8Array([0, 128, 0, 128])],
      [rawBuffer, 16, new Uint8Array([193, 64, 3, 0, 0, 0, 0, 0])],
    ]);
  });

  it('should be able to copy from a buffer identical on the byte level', ({ root }) => {
    const buffer = root.createBuffer(d.u32);
    const copy = root.createBuffer(d.atomic(d.u32));

    buffer.copyFrom(copy);

    const buffer2 = root.createBuffer(
      d.struct({
        one: d.location(0, d.f32), // does nothing outside an IO struct
        two: d.atomic(d.u32),
        three: d.arrayOf(d.u32, 3),
      }),
    );
    const copy2 = root.createBuffer(
      d.struct({
        one: d.f32,
        two: d.u32,
        three: d.arrayOf(d.atomic(d.u32), 3),
      }),
    );

    buffer2.copyFrom(copy2);

    const buffer3 = root.createBuffer(
      d.struct({
        one: d.size(16, d.f32),
        two: d.atomic(d.u32),
      }),
    );

    const copy3 = root.createBuffer(
      d.struct({
        one: d.f32,
        two: d.u32,
      }),
    );

    const copy31 = root.createBuffer(
      d.struct({
        one: d.location(0, d.f32),
        two: d.u32,
      }),
    );

    const copy32 = root.createBuffer(
      d.struct({
        one: d.size(12, d.f32),
        two: d.u32,
      }),
    );

    // @ts-expect-error
    buffer3.copyFrom(copy3);
    // @ts-expect-error
    buffer3.copyFrom(copy31);
    // @ts-expect-error
    buffer3.copyFrom(copy32);
  });

  it('records clear into a given command encoder', ({ root, commandEncoder, device }) => {
    const buffer = root.createBuffer(d.u32);

    const encoder = root.createCommandEncoder();
    buffer.clear(encoder);

    expect(commandEncoder.clearBuffer).toHaveBeenCalledWith(root.unwrap(buffer));
    expect(device.queue.submit).not.toHaveBeenCalled();

    encoder.submit();
    expect(device.queue.submit).toHaveBeenCalledTimes(1);
  });

  it('records copyFrom into a given command encoder', ({ root, commandEncoder, device }) => {
    const src = root.createBuffer(d.u32);
    const dst = root.createBuffer(d.u32);

    const encoder = root.createCommandEncoder();
    dst.copyFrom(src, encoder);

    expect(commandEncoder.copyBufferToBuffer).toHaveBeenCalledWith(
      root.unwrap(src),
      0,
      root.unwrap(dst),
      0,
      4,
    );
    expect(device.queue.submit).not.toHaveBeenCalled();

    encoder.submit();
    expect(device.queue.submit).toHaveBeenCalledTimes(1);
  });

  describe('schemas with a size that is not a multiple of 4', () => {
    const Indices = d.arrayOf(d.u16, 3); // 6 bytes

    it('pads the GPU buffer to a multiple of 4', ({ root }) => {
      const buffer = root.createBuffer(Indices, [1, 2, 3]).$usage('index');
      root.unwrap(buffer);

      expect(sizeOf(Indices)).toBe(6);
      expect(root.device.createBuffer).toBeCalledWith(
        expect.objectContaining({ size: 8, mappedAtCreation: true }),
      );
    });

    it('pads full writes to a multiple of 4', ({ root, device }) => {
      const buffer = root.createBuffer(Indices).$usage('index');
      buffer.write([1, 2, 3]);

      expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
        [root.unwrap(buffer), 0, new Uint16Array([1, 2, 3, 0]).buffer, 0, 8],
      ]);
    });

    it('does not pad writes that end before the last element', ({ root, device }) => {
      const buffer = root.createBuffer(Indices).$usage('index');
      buffer.write([1, 2]);

      expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
        [root.unwrap(buffer), 0, new Uint16Array([1, 2, 0, 0]).buffer, 0, 4],
      ]);
    });

    it('pads copies to a multiple of 4', ({ root, commandEncoder }) => {
      const src = root.createBuffer(Indices).$usage('index');
      const dst = root.createBuffer(Indices).$usage('index');
      dst.copyFrom(src);

      expect(commandEncoder.copyBufferToBuffer).toHaveBeenCalledWith(
        root.unwrap(src),
        0,
        root.unwrap(dst),
        0,
        8,
      );
    });

    it('pads the staging buffer used for reading', async ({ root, device, commandEncoder }) => {
      const buffer = root.createBuffer(Indices).$usage('index');
      const data = await buffer.read();

      const stagingBuffer = device.mock.createBuffer.mock.results[1]?.value as GPUBuffer;
      expect(device.mock.createBuffer.mock.calls[1]).toStrictEqual([
        { size: 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ },
      ]);
      expect(commandEncoder.copyBufferToBuffer).toHaveBeenCalledWith(
        root.unwrap(buffer),
        0,
        stagingBuffer,
        0,
        8,
      );
      expect(stagingBuffer.mapAsync).toHaveBeenCalledWith(GPUMapMode.READ, 0, 8);
      expect(data).toHaveLength(3);
    });

    it('throws a clear error for unaligned partial writes', ({ root, device }) => {
      const buffer = root.createBuffer(Indices).$usage('index').$name('indices');

      expect(() =>
        buffer.write([9], { startOffset: 2, endOffset: 4 }),
      ).toThrowErrorMatchingInlineSnapshot(
        `[Error: Cannot write to bytes 2-4 of buffer 'indices'. WebGPU requires writes to start and end at a multiple of 4 bytes. Align the range to 4 bytes, write the whole buffer, or use 4-byte elements (e.g. d.u32 instead of d.u16).]`,
      );
      expect(device.mock.queue.writeBuffer).not.toHaveBeenCalled();
    });

    it('allows unaligned partial writes while the buffer is mapped', async ({ root }) => {
      const rawBuffer = root.device.createBuffer({
        size: 8,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      });
      await rawBuffer.mapAsync(GPUMapMode.READ);
      const buffer = root.createBuffer(Indices, rawBuffer);

      expect(() => buffer.write([9], { startOffset: 2, endOffset: 4 })).not.toThrow();
      expect(() => buffer.patch({ 1: 9 })).not.toThrow();
      expect(root.device.queue.writeBuffer).not.toHaveBeenCalled();
    });

    it('pads patches that reach the end of the schema', ({ root, device }) => {
      const buffer = root.createBuffer(Indices).$usage('index');
      buffer.patch({ 2: 7 });

      expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
        [root.unwrap(buffer), 4, new Uint8Array([7, 0, 0, 0])],
      ]);
    });

    it('throws a clear error for unaligned patches, without applying any part of them', ({
      root,
      device,
    }) => {
      const buffer = root.createBuffer(d.arrayOf(d.u16, 6)).$usage('index').$name('indices');

      // Elements 0-1 are aligned, element 3 is not
      expect(() => buffer.patch({ 0: 1, 1: 2, 3: 4 })).toThrowErrorMatchingInlineSnapshot(
        `[Error: Cannot write to bytes 6-8 of buffer 'indices'. WebGPU requires writes to start and end at a multiple of 4 bytes. Align the range to 4 bytes, write the whole buffer, or use 4-byte elements (e.g. d.u32 instead of d.u16).]`,
      );
      expect(device.mock.queue.writeBuffer).not.toHaveBeenCalled();
      // The rejected values must not be left behind for a later `write(buffer.arrayBuffer)`
      expect(new Uint16Array(buffer.arrayBuffer)).toStrictEqual(new Uint16Array(6));
    });

    it('throws a clear error for unaligned SoA writes, without applying any part of them', ({
      root,
      device,
    }) => {
      const schema = d.arrayOf(d.struct({ a: d.f16 }), 3); // stride 2, 6 bytes
      const buffer = root.createBuffer(schema);

      expect(() =>
        common.writeSoA(buffer, { a: new Float16Array([42]) }, { startOffset: 2, endOffset: 4 }),
      ).toThrowErrorMatchingInlineSnapshot(
        `[Error: Cannot write to bytes 2-4 of buffer 'buffer'. WebGPU requires writes to start and end at a multiple of 4 bytes. Align the range to 4 bytes, write the whole buffer, or use 4-byte elements (e.g. d.u32 instead of d.u16).]`,
      );
      expect(device.mock.queue.writeBuffer).not.toHaveBeenCalled();
      expect(new Float16Array(buffer.arrayBuffer)).toStrictEqual(new Float16Array(4));
    });
  });

  it('should be able to write to a buffer with atomic data', ({ root, device }) => {
    const buffer = root.createBuffer(d.arrayOf(d.atomic(d.u32), 3));
    const NestedSchema = d.struct({
      a: d.struct({
        aa: d.arrayOf(d.atomic(d.u32), 3),
        ab: d.atomic(d.u32),
      }),
      b: d.atomic(d.u32),
    });
    const nestedBuffer = root.createBuffer(NestedSchema);

    buffer.write([1, 2, 3]);
    nestedBuffer.write({
      a: { aa: [4, 5, 6], ab: 7 },
      b: 8,
    });

    const rawBuffer = root.unwrap(buffer);
    expect(rawBuffer).toBeDefined();
    const rawNestedBuffer = root.unwrap(nestedBuffer);
    expect(rawNestedBuffer).toBeDefined();

    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 0, new Uint32Array([1, 2, 3]).buffer, 0, 12],
      [rawNestedBuffer, 0, new Uint32Array([4, 5, 6, 7, 8]).buffer, 0, 20],
    ]);
  });

  it('should be able to write to a buffer with decorated data', ({ root, device }) => {
    const DecoratedSchema = d.struct({
      a: d.size(12, d.f32),
      b: d.align(16, d.u32),
      c: d.arrayOf(d.u32, 3),
    });

    const decoratedBuffer = root.createBuffer(DecoratedSchema);

    decoratedBuffer.write({
      a: 1.0,
      b: 2,
      c: [3, 4, 5],
    });

    const rawDecoratedBuffer = root.unwrap(decoratedBuffer);
    expect(rawDecoratedBuffer).toBeDefined();

    const expectedBuffer = new ArrayBuffer(32);
    const floatView = new Float32Array(expectedBuffer, 0, 1);
    floatView[0] = 1.0;
    const uint32View1 = new Uint32Array(expectedBuffer, 16, 1);
    uint32View1[0] = 2;
    const uint32View2 = new Uint32Array(expectedBuffer, 20, 3);
    uint32View2[0] = 3;
    uint32View2[1] = 4;
    uint32View2[2] = 5;
    const expectedData = new Uint8Array(expectedBuffer);

    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawDecoratedBuffer, 0, expectedData.buffer, 0, 32],
    ]);
  });

  it('should fast-path aligned raw input for a buffer with decorated data', ({ root, device }) => {
    const DecoratedSchema = d.struct({
      a: d.size(12, d.f32),
      b: d.align(16, d.u32),
      c: d.arrayOf(d.u32, 3),
    });

    const decoratedBuffer = root.createBuffer(DecoratedSchema);
    const rawDecoratedBuffer = root.unwrap(decoratedBuffer);

    const aligned = new ArrayBuffer(32);
    new Float32Array(aligned, 0, 1)[0] = 1.0;
    new Uint32Array(aligned, 16, 1)[0] = 2;
    new Uint32Array(aligned, 20, 3).set([3, 4, 5]);

    decoratedBuffer.write(aligned);

    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawDecoratedBuffer, 0, expect.any(ArrayBuffer), 0, 32],
    ]);

    const uploaded = device.mock.queue.writeBuffer.mock.calls[0]?.[2] as ArrayBuffer;
    expect([...new Uint8Array(uploaded)]).toStrictEqual([...new Uint8Array(aligned)]);
  });

  it('should throw an error on the type level when using a schema containing boolean', ({
    root,
  }) => {
    const boolSchema = d.struct({
      a: d.u32,
      b: d.bool,
    });

    // @ts-expect-error: boolean is not allowed in buffer schemas
    attest(root.createBuffer(boolSchema)).type.errors.snap(
      "Argument of type 'WgslStruct<{ a: U32; b: Bool; }>' is not assignable to parameter of type '\"(Error) in struct property 'b' — Bool is not host-shareable, use U32 or I32 instead\"'.",
    );

    const nestedBoolSchema = d.struct({
      a: d.u32,
      b: d.struct({
        c: d.f32,
        d: d.struct({
          e: d.bool,
        }),
      }),
    });

    // @ts-expect-error: boolean is not allowed in buffer schemas
    attest(root.createBuffer(nestedBoolSchema)).type.errors.snap(
      "Argument of type 'WgslStruct<{ a: U32; b: WgslStruct<{ c: F32; d: WgslStruct<{ e: Bool; }>; }>; }>' is not assignable to parameter of type '\"(Error) in struct property 'b' — in struct property 'd' — in struct property 'e' — Bool is not host-shareable, use U32 or I32 instead\"'.",
    );
  });

  it('should throw an error on the type level when using a u16 schema outside of an array', ({
    root,
  }) => {
    const fine = d.arrayOf(d.u16, 32);
    root.createBuffer(fine);

    const notFine = d.struct({
      a: d.u16,
      b: d.u32,
    });

    // @ts-expect-error
    attest(root.createBuffer(notFine)).type.errors.snap(
      "Argument of type 'WgslStruct<{ a: U16; b: U32; }>' is not assignable to parameter of type '\"(Error) in struct property 'a' — U16 is only usable inside arrays for index buffers, use U32 or I32 instead\"'.",
    );

    const alsoNotFine = d.struct({
      a: d.u32,
      b: d.arrayOf(d.u16, 32),
      c: d.f32,
    });

    // @ts-expect-error
    attest(root.createBuffer(alsoNotFine)).type.errors.snap(
      "Argument of type 'WgslStruct<{ a: U32; b: WgslArray<U16>; c: F32; }>' is not assignable to parameter of type '\"(Error) in struct property 'b' — in array element — U16 is only usable inside arrays for index buffers, use U32 or I32 instead\"'.",
    );
  });

  it('should only allow index usage for valid u16 schemas', ({ root }) => {
    const buffer = root.createBuffer(d.arrayOf(d.u16, 32));

    expectTypeOf<Parameters<typeof buffer.$usage>>().toEqualTypeOf<
      ['index' | 'indirect', ...('index' | 'indirect')[]]
    >();
  });

  it('should accept Uint16Array when writing to an arrayOf(u16) buffer at the type level', ({
    root,
  }) => {
    const buffer = root.createBuffer(d.arrayOf(d.u16, 32));

    expectTypeOf(buffer.write)
      .parameter(0)
      .toEqualTypeOf<number[] | readonly number[] | Uint16Array | ArrayBuffer>();
  });

  it('should write an arrayOf(u16) buffer from a Uint16Array', ({ root, device }) => {
    const buffer = root.createBuffer(d.arrayOf(d.u16, 4));
    const data = new Uint16Array([10, 20, 30, 40]);

    buffer.write(data);

    const written = device.mock.queue.writeBuffer.mock.calls[0]?.[2] as ArrayBuffer;
    expect([...new Uint16Array(written, 0, 4)]).toStrictEqual([10, 20, 30, 40]);
  });

  it('should accept typed views when writing to arrays of atomics at the type level', ({
    root,
  }) => {
    const u32Buffer = root.createBuffer(d.arrayOf(d.atomic(d.u32), 4));
    const i32Buffer = root.createBuffer(d.arrayOf(d.atomic(d.i32), 4));

    expectTypeOf(u32Buffer.write)
      .parameter(0)
      .toEqualTypeOf<number[] | readonly number[] | Uint32Array | ArrayBuffer>();

    expectTypeOf(i32Buffer.write)
      .parameter(0)
      .toEqualTypeOf<number[] | readonly number[] | Int32Array | ArrayBuffer>();
  });

  it('should fast-path typed views when writing to arrays of atomics', ({ root, device }) => {
    const u32Buffer = root.createBuffer(d.arrayOf(d.atomic(d.u32), 4));
    const i32Buffer = root.createBuffer(d.arrayOf(d.atomic(d.i32), 4));
    const rawU32Buffer = root.unwrap(u32Buffer);
    const rawI32Buffer = root.unwrap(i32Buffer);

    u32Buffer.write(new Uint32Array([10, 20, 30, 40]));
    i32Buffer.write(new Int32Array([-1, -2, -3, -4]));

    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawU32Buffer, 0, expect.any(ArrayBuffer), 0, 16],
      [rawI32Buffer, 0, expect.any(ArrayBuffer), 0, 16],
    ]);

    const writtenU32 = device.mock.queue.writeBuffer.mock.calls[0]?.[2] as ArrayBuffer;
    const writtenI32 = device.mock.queue.writeBuffer.mock.calls[1]?.[2] as ArrayBuffer;

    expect([...new Uint32Array(writtenU32, 0, 4)]).toStrictEqual([10, 20, 30, 40]);
    expect([...new Int32Array(writtenI32, 0, 4)]).toStrictEqual([-1, -2, -3, -4]);
  });

  it('should allow an array of u32 to be used as an index buffer as well as any other usage', ({
    root,
  }) => {
    const validSchema = d.arrayOf(d.u32, 32);
    const buffer = root.createBuffer(validSchema);

    expectTypeOf<Parameters<typeof buffer.$usage>>().toEqualTypeOf<
      [
        'index' | 'storage' | 'uniform' | 'vertex' | 'indirect',
        ...('index' | 'storage' | 'uniform' | 'vertex' | 'indirect')[],
      ]
    >();
  });

  it('.$usage is assignable to named Tgpu*Buffer aliases', ({ root }) => {
    const uniformBuf = root.createBuffer(d.u32).$usage('uniform');
    expectTypeOf(uniformBuf).toExtend<TgpuUniformBuffer<d.U32>>();

    const storageBuf = root.createBuffer(d.u32).$usage('storage');
    expectTypeOf(storageBuf).toExtend<TgpuStorageBuffer<d.U32>>();

    const vertexBuf = root.createBuffer(d.u32).$usage('vertex');
    expectTypeOf(vertexBuf).toExtend<TgpuVertexBuffer<d.U32>>();

    const indexBuf = root.createBuffer(d.arrayOf(d.u16, 32)).$usage('index');
    expectTypeOf(indexBuf).toExtend<TgpuIndexBuffer<d.WgslArray<d.U16>>>();
  });
});

describe('TgpuBuffer (InferInput)', () => {
  it('should accept plain tuples and TypedArrays for vec schemas at the type level', ({ root }) => {
    const vec3fBuf = root.createBuffer(d.vec3f);
    const vec2iBuf = root.createBuffer(d.vec2i);
    const mat3x3fBuf = root.createBuffer(d.mat3x3f);
    const mat4x4fBuf = root.createBuffer(d.mat4x4f);
    const arrBuf = root.createBuffer(d.arrayOf(d.vec3f, 2));
    const scalarArrBuf = root.createBuffer(d.arrayOf(d.f32, 3));

    expectTypeOf(vec3fBuf.write)
      .parameter(0)
      .toEqualTypeOf<d.v3f | readonly [number, number, number] | Float32Array | ArrayBuffer>();

    expectTypeOf(vec2iBuf.write)
      .parameter(0)
      .toEqualTypeOf<d.v2i | readonly [number, number] | Int32Array | ArrayBuffer>();

    expectTypeOf(mat3x3fBuf.write)
      .parameter(0)
      .toEqualTypeOf<
        | d.m3x3f
        | readonly [number, number, number, number, number, number, number, number, number]
        | Float32Array
        | ArrayBuffer
      >();

    expectTypeOf(mat4x4fBuf.write).parameter(0).toEqualTypeOf<
      | d.m4x4f
      // oxfmt-ignore
      | readonly [number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number]
      | Float32Array
      | ArrayBuffer
    >();

    expectTypeOf(arrBuf.write)
      .parameter(0)
      .toEqualTypeOf<
        | readonly (d.v3f | readonly [number, number, number] | Float32Array)[]
        | Float32Array
        | ArrayBuffer
        | d.v3f[]
      >();

    expectTypeOf(scalarArrBuf.write)
      .parameter(0)
      .toEqualTypeOf<number[] | readonly number[] | Float32Array | ArrayBuffer>();
  });

  it('should write a vec3f from a plain tuple', ({ root, device }) => {
    const buffer = root.createBuffer(d.vec3f);

    buffer.write([1, 2, 3]);

    const rawBuffer = root.unwrap(buffer);
    const [uploadedBuffer] = device.mock.queue.writeBuffer.mock.calls[0] ?? [];
    expect(uploadedBuffer).toBe(rawBuffer);
    const data = device.mock.queue.writeBuffer.mock.calls[0]?.[2] as ArrayBuffer;
    expect([...new Float32Array(data, 0, 3)]).toStrictEqual([1, 2, 3]);
  });

  it('should write a single struct element with mixed TypedArray and plain fields using startOffset and endOffset', ({
    root,
    device,
  }) => {
    const Element = d.struct({
      weight: d.f32,
      offsets: d.arrayOf(d.vec3f, 2),
      flags: d.u32,
    });
    const schema = d.arrayOf(Element, 4);
    const buffer = root.createBuffer(schema);
    const rawBuffer = root.unwrap(buffer);

    const startLayout = d.memoryLayoutOf(schema, (a) => a[2]);
    const endLayout = d.memoryLayoutOf(schema, (a) => a[3]);

    buffer.write([{ weight: 0.5, offsets: new Float32Array([1, 2, 3, 0, 4, 5, 6, 0]), flags: 7 }], {
      startOffset: startLayout.offset,
      endOffset: endLayout.offset,
    });

    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [
        rawBuffer,
        startLayout.offset,
        expect.any(ArrayBuffer),
        startLayout.offset,
        endLayout.offset - startLayout.offset,
      ],
    ]);

    const data = device.mock.queue.writeBuffer.mock.calls[0]?.[2] as ArrayBuffer;
    expect([...new Float32Array(data, 0, 32)]).toStrictEqual(Array(32).fill(0));
    expect(new Float32Array(data, startLayout.offset, 1)[0]).toBeCloseTo(0.5);
    expect([...new Float32Array(data, startLayout.offset + 16, 8)]).toStrictEqual([
      1, 2, 3, 0, 4, 5, 6, 0,
    ]);
    expect(new Uint32Array(data, startLayout.offset + 48, 1)[0]).toBe(7);
    expect([...new Float32Array(data, endLayout.offset, 16)]).toStrictEqual(Array(16).fill(0));
  });

  it('should write a struct field as a raw ArrayBuffer using startOffset and endOffset', ({
    root,
    device,
  }) => {
    const Schema = d.struct({
      flags: d.u32,
      colors: d.arrayOf(d.vec4f, 3),
      count: d.u32,
    });
    const buffer = root.createBuffer(Schema);
    const rawBuffer = root.unwrap(buffer);

    const colorsLayout = d.memoryLayoutOf(Schema, (s) => s.colors);
    const countLayout = d.memoryLayoutOf(Schema, (s) => s.count);
    const fieldSize = countLayout.offset - colorsLayout.offset;

    const raw = new ArrayBuffer(fieldSize);
    new Float32Array(raw).set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

    buffer.write(raw, { startOffset: colorsLayout.offset, endOffset: countLayout.offset });

    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, colorsLayout.offset, expect.any(ArrayBuffer), colorsLayout.offset, fieldSize],
    ]);

    const data = device.mock.queue.writeBuffer.mock.calls[0]?.[2] as ArrayBuffer;
    expect([...new Uint8Array(data, 0, colorsLayout.offset)]).toStrictEqual(
      Array(colorsLayout.offset).fill(0),
    );
    expect([...new Float32Array(data, colorsLayout.offset, 12)]).toStrictEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);
    expect([...new Uint8Array(data, countLayout.offset)]).toStrictEqual(
      Array(d.sizeOf(Schema) - countLayout.offset).fill(0),
    );
  });

  it('hints initial struct props in buffers', ({ root }) => {
    const Boid = d.struct({ id: d.u32, prop: d.vec2u });
    attest(() =>
      root.createBuffer(Boid, {
        // @ts-expect-error
        '': undefined,
      }),
    ).completions({
      '': ['id', 'prop'],
    });
  });
});

describe('TgpuBuffer (.patch() with out of bounds indices)', () => {
  it('throws without uploading anything', ({ root, device }) => {
    const Schema = d.struct({ a: d.arrayOf(d.u32, 2), b: d.u32 });
    const buffer = root.createBuffer(Schema, { a: [1, 2], b: 3 });

    expect(() => buffer.patch({ a: { 2: 99 } })).toThrow(
      'Index 2 is out of bounds for an array of 2 elements.',
    );
    expect(device.mock.queue.writeBuffer).not.toHaveBeenCalled();
  });

  it('leaves the host buffer untouched when a later index is out of bounds', ({ root, device }) => {
    const buffer = root.createBuffer(d.arrayOf(d.u32, 4), [0, 0, 0, 0]);
    void buffer.buffer;

    expect(() => buffer.patch({ 0: 5, 9: 1 })).toThrow(
      'Index 9 is out of bounds for an array of 4 elements.',
    );
    expect(device.mock.queue.writeBuffer).not.toHaveBeenCalled();
    expect([...new Uint32Array(buffer.arrayBuffer)]).toStrictEqual([0, 0, 0, 0]);
  });
});

describe('TgpuBuffer (.patch() with flexible inputs)', () => {
  it('should patch a mapped buffer', ({ root }) => {
    const mappedBuffer = root.device.createBuffer({
      size: 12,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      mappedAtCreation: true,
    });

    const buffer = root.createBuffer(d.arrayOf(d.u32, 3), mappedBuffer);
    buffer.patch({ 1: 67 });

    expect(mappedBuffer.getMappedRange).toHaveBeenCalledExactlyOnceWith();
    expect(mappedBuffer.unmap).not.toHaveBeenCalled();
    const writtenBuffer = vi.mocked(mappedBuffer.getMappedRange).mock.results[0]?.value;
    expect(writtenBuffer).toMatchInlineSnapshot(`
      ArrayBuffer [
        0,
        0,
        0,
        0,
        67,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
      ]
    `);
  });

  it('should accept tuples, TypedArrays, and number[] for leaf types at the type level', ({
    root,
  }) => {
    const structBuf = root.createBuffer(
      d.struct({ pos: d.vec3f, color: d.vec4f, transform: d.mat3x3f }),
    );

    expectTypeOf<d.InferPatch<d.Vec3f>>().toEqualTypeOf<
      d.v3f | readonly [number, number, number] | Float32Array | undefined
    >();

    expectTypeOf<d.InferPatch<d.Mat3x3f>>().toEqualTypeOf<
      | d.m3x3f
      | readonly [number, number, number, number, number, number, number, number, number]
      | Float32Array
      | undefined
    >();

    // Struct patch should accept flexible types for fields
    structBuf.patch({ pos: [1, 2, 3] });
    structBuf.patch({ pos: new Float32Array([1, 2, 3]) });
    structBuf.patch({ transform: [1, 2, 3, 4, 5, 6, 7, 8, 9] });
    structBuf.patch({ transform: new Float32Array(12) });
  });

  it('should accept both sparse and full-replacement forms for arrays at the type level', ({
    root,
  }) => {
    const arrBuf = root.createBuffer(d.struct({ items: d.arrayOf(d.vec3f, 4), count: d.u32 }));

    // Sparse form (Record<number, T>)
    arrBuf.patch({ items: { 0: d.vec3f(1, 2, 3) } });
    arrBuf.patch({ items: { 0: [1, 2, 3] } });

    // Full replacement with plain array
    arrBuf.patch({
      items: [
        [1, 2, 3],
        [4, 5, 6],
        [7, 8, 9],
        [10, 11, 12],
      ],
    });

    // Full replacement with TypedArray
    arrBuf.patch({ items: new Float32Array(64) });
  });

  it('should patch a vec3f struct field from a tuple', ({ root, device }) => {
    const buffer = root.createBuffer(d.struct({ a: d.u32, b: d.vec3f }));

    buffer.patch({ b: [1, 2, 3] });

    const rawBuffer = root.unwrap(buffer);
    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 16, toUint8Array(new Float32Array([1, 2, 3]))],
    ]);
  });

  it('should patch a vec3f struct field from a Float32Array', ({ root, device }) => {
    const buffer = root.createBuffer(d.struct({ a: d.u32, b: d.vec3f }));

    buffer.patch({ b: new Float32Array([4, 5, 6]) });

    const rawBuffer = root.unwrap(buffer);
    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 16, toUint8Array(new Float32Array([4, 5, 6]))],
    ]);
  });

  it('should patch a mat3x3f struct field from a packed number[]', ({ root, device }) => {
    const buffer = root.createBuffer(d.struct({ a: d.u32, b: d.mat3x3f }));

    // 9 packed floats (no column padding)
    buffer.patch({ b: [1, 2, 3, 4, 5, 6, 7, 8, 9] });

    const rawBuffer = root.unwrap(buffer);
    // mat3x3f is padded: each column is 16 bytes (vec3f + 4 bytes padding)
    // Offset: a=u32 (4 bytes) + padding to 16 = 16
    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 16, toUint8Array(new Float32Array([1, 2, 3, 0, 4, 5, 6, 0, 7, 8, 9, 0]))],
    ]);
  });

  it('should patch a mat3x3f struct field from a padded Float32Array', ({ root, device }) => {
    const buffer = root.createBuffer(d.struct({ a: d.u32, b: d.mat3x3f }));

    // 12-element padded Float32Array (with column padding)
    buffer.patch({ b: new Float32Array([1, 2, 3, 0, 4, 5, 6, 0, 7, 8, 9, 0]) });

    const rawBuffer = root.unwrap(buffer);
    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 16, toUint8Array(new Float32Array([1, 2, 3, 0, 4, 5, 6, 0, 7, 8, 9, 0]))],
    ]);
  });

  it('should patch an array field with full TypedArray replacement', ({ root, device }) => {
    const buffer = root.createBuffer(d.struct({ tag: d.u32, values: d.arrayOf(d.f32, 3) }));

    buffer.patch({ values: new Float32Array([10, 20, 30]) });

    const rawBuffer = root.unwrap(buffer);
    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 4, toUint8Array(new Float32Array([10, 20, 30]))],
    ]);
  });

  it('should patch an array field with full plain-array replacement', ({ root, device }) => {
    const buffer = root.createBuffer(d.struct({ tag: d.u32, values: d.arrayOf(d.u32, 3) }));

    buffer.patch({ values: [100, 200, 300] });

    const rawBuffer = root.unwrap(buffer);
    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 4, toUint8Array(new Uint32Array([100, 200, 300]))],
    ]);
  });

  it('should patch an array of vec3f with full replacement using tuples', ({ root, device }) => {
    const buffer = root.createBuffer(d.struct({ values: d.arrayOf(d.vec3f, 2) }));

    buffer.patch({
      values: [
        [1, 2, 3],
        [4, 5, 6],
      ],
    });

    const rawBuffer = root.unwrap(buffer);
    // vec3f elements are 12 bytes each with 4 bytes padding between them
    // (the trailing padding after the last element is not included)
    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 0, toUint8Array(new Float32Array([1, 2, 3, 0, 4, 5, 6]))],
    ]);
  });

  it('should patch an array with sparse indexed updates using flexible value types', ({
    root,
    device,
  }) => {
    const buffer = root.createBuffer(d.arrayOf(d.vec3f, 4));

    buffer.patch({
      3: [40, 50, 60],
      1: [10, 20, 30],
    });

    const rawBuffer = root.unwrap(buffer);
    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 16, toUint8Array(new Float32Array([10, 20, 30]))],
      [rawBuffer, 48, toUint8Array(new Float32Array([40, 50, 60]))],
    ]);
  });

  it('should not false-positive on struct elements with idx/value fields', ({ root, device }) => {
    const WeirdSchema = d.struct({ idx: d.u32, value: d.f32 });
    const buffer = root.createBuffer(d.arrayOf(WeirdSchema, 4));

    // Sparse: update index 1 only
    buffer.patch({ 1: { idx: 42, value: 3.14 } });

    const rawBuffer = root.unwrap(buffer);
    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 8, toUint8Array(new Uint32Array([42]), new Float32Array([3.14]))],
    ]);
  });
});

describe('TgpuBuffer (wrapped runtime-sized buffers)', () => {
  it('rejects reads before allocating a staging buffer', async ({ root, device }) => {
    const rawBuffer = root.device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const buffer = root.createBuffer(d.arrayOf(d.u32, 0), rawBuffer);
    device.mock.createBuffer.mockClear();

    await expect(buffer.read()).rejects.toThrow('Cannot read using a runtime-sized schema.');
    expect(device.mock.createBuffer).not.toHaveBeenCalled();
  });

  it('patches a wrapped runtime-sized array from a plain array', ({ root, device }) => {
    const rawBuffer = root.device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const buffer = root.createBuffer(d.arrayOf(d.u32, 0), rawBuffer);

    buffer.patch([1, 2, 3]);

    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 0, toUint8Array(new Uint32Array([1, 2, 3]))],
    ]);
  });

  it('patches a wrapped runtime-sized array from a TypedArray, clamping to buffer size', ({
    root,
    device,
  }) => {
    const rawBuffer = root.device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const buffer = root.createBuffer(d.arrayOf(d.u32, 0), rawBuffer);

    buffer.patch(new Uint32Array([10, 20, 30, 40, 50, 60]));

    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 0, toUint8Array(new Uint32Array([10, 20, 30, 40]))],
    ]);
  });

  it('does not call writeBuffer when patching with an empty TypedArray', ({ root, device }) => {
    const rawBuffer = root.device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const buffer = root.createBuffer(d.arrayOf(d.u32, 0), rawBuffer);

    buffer.patch(new Uint32Array(0));

    expect(device.mock.queue.writeBuffer).not.toHaveBeenCalled();
  });

  it('supports sparse indexed patches and rejects out-of-bounds indices', ({ root, device }) => {
    const rawBuffer = root.device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const buffer = root.createBuffer(d.arrayOf(d.u32, 0), rawBuffer);

    buffer.patch({ 1: 42, 3: 99 });

    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 4, toUint8Array(new Uint32Array([42]))],
      [rawBuffer, 12, toUint8Array(new Uint32Array([99]))],
    ]);
    device.mock.queue.writeBuffer.mockClear();

    expect(() => buffer.patch({ 0: 7, 4: 1 })).toThrow(
      'Index 4 is out of bounds for an array of 4 elements.',
    );
    expect(device.mock.queue.writeBuffer).not.toHaveBeenCalled();
    expect([...new Uint32Array(buffer.arrayBuffer)]).toStrictEqual([0, 42, 0, 99]);
  });

  it('patches structs with a trailing runtime-sized array', ({ root, device }) => {
    const Schema = d.struct({
      count: d.u32,
      items: d.arrayOf(d.u32, 0),
    });
    const rawBuffer = root.device.createBuffer({
      size: 20,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const buffer = root.createBuffer(Schema, rawBuffer);

    buffer.patch({ count: 3 });
    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 0, toUint8Array(new Uint32Array([3]))],
    ]);
    device.mock.queue.writeBuffer.mockClear();

    buffer.patch({ items: { 1: 20, 3: 40 } });
    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 8, toUint8Array(new Uint32Array([20]))],
      [rawBuffer, 16, toUint8Array(new Uint32Array([40]))],
    ]);
    device.mock.queue.writeBuffer.mockClear();

    buffer.patch({ count: 2, items: [10, 20] });
    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 0, toUint8Array(new Uint32Array([2, 10, 20]))],
    ]);
  });

  it('patches structs with a d.align-decorated trailing runtime-sized array', ({
    root,
    device,
  }) => {
    const Schema = d.struct({
      count: d.u32,
      items: d.align(16, d.arrayOf(d.u32, 0)),
    });
    const rawBuffer = root.device.createBuffer({
      size: 32,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const buffer = root.createBuffer(Schema, rawBuffer);

    buffer.patch({ count: 5 });
    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 0, toUint8Array(new Uint32Array([5]))],
    ]);
    device.mock.queue.writeBuffer.mockClear();

    buffer.patch({ items: [100, 200] });
    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 16, toUint8Array(new Uint32Array([100, 200]))],
    ]);
    device.mock.queue.writeBuffer.mockClear();

    buffer.patch({ count: 7, items: [300, 400] });
    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 0, toUint8Array(new Uint32Array([7, 0, 0, 0, 300, 400]))],
    ]);
  });

  it('extends writes into element alignment padding for d.arrayOf(d.vec3h, 0)', ({
    root,
    device,
  }) => {
    const rawBuffer = root.device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const buffer = root.createBuffer(d.arrayOf(d.vec3h, 0), rawBuffer);

    buffer.patch({ 0: d.vec3h(1, 2, 3) });

    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 0, toUint8Array(new Float16Array([1, 2, 3, 0]))],
    ]);
    device.mock.queue.writeBuffer.mockClear();

    buffer.patch([d.vec3h(1, 2, 3), d.vec3h(4, 5, 6)]);

    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 0, toUint8Array(new Float16Array([1, 2, 3, 0, 4, 5, 6, 0]))],
    ]);
  });

  it('does not extend a truncated typed array patch into the next element', ({ root, device }) => {
    const Schema = d.struct({ a: d.arrayOf(d.f16, 3), b: d.u32 });
    const rawBuffer = root.device.createBuffer({
      size: 12,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const buffer = root.createBuffer(Schema, rawBuffer).$name('truncated');

    expect(() => buffer.patch({ a: new Float16Array([1]) })).toThrow(
      "Cannot write to bytes 0-2 of buffer 'truncated'.",
    );
    expect(device.mock.queue.writeBuffer).not.toHaveBeenCalled();

    buffer.patch({ a: new Float16Array([1, 2, 3]) });
    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 0, toUint8Array(new Float16Array([1, 2, 3, 0]))],
    ]);
  });

  it('still throws on unaligned partial writes for d.arrayOf(d.u16, 0)', ({ root, device }) => {
    const rawBuffer = root.device.createBuffer({
      size: 12,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    const buffer = root.createBuffer(d.arrayOf(d.u16, 0), rawBuffer).$name('indices');

    expect(() => buffer.patch({ 0: 1 })).toThrow("Cannot write to bytes 0-2 of buffer 'indices'.");
    expect(device.mock.queue.writeBuffer).not.toHaveBeenCalled();

    buffer.patch({ 0: 1, 1: 2 });
    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [rawBuffer, 0, toUint8Array(new Uint16Array([1, 2]))],
    ]);
  });

  it('patches a mapped wrapped runtime-sized buffer', ({ root, device }) => {
    const mappedBuffer = root.device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      mappedAtCreation: true,
    });
    const buffer = root.createBuffer(d.arrayOf(d.u32, 0), mappedBuffer);

    buffer.patch([1, 2, 3]);

    expect(device.mock.queue.writeBuffer).not.toHaveBeenCalled();
    expect(mappedBuffer.getMappedRange).toHaveBeenCalledExactlyOnceWith();
    expect(mappedBuffer.unmap).not.toHaveBeenCalled();
    const writtenBuffer = vi.mocked(mappedBuffer.getMappedRange).mock.results[0]
      ?.value as ArrayBuffer;
    expect([...new Uint32Array(writtenBuffer)]).toStrictEqual([1, 2, 3, 0]);
  });

  it('throws when materializing a runtime-sized buffer without wrapping an existing GPUBuffer', ({
    root,
    device,
  }) => {
    const buffer = root.createBuffer(d.arrayOf(d.u32, 0)).$name('runtimeBuf');

    expect(device.mock.createBuffer).not.toHaveBeenCalled();

    expect(() => root.unwrap(buffer)).toThrow(
      "Cannot create buffer 'runtimeBuf' with a runtime-sized schema without wrapping an existing GPUBuffer.",
    );
    expect(device.mock.createBuffer).not.toHaveBeenCalled();
  });
});

describe('ValidateBufferSchema', () => {
  it('is strict for exact types', () => {
    expectTypeOf<ValidateBufferSchema<d.U32>>().toEqualTypeOf<d.U32>();
    expectTypeOf<
      ValidateBufferSchema<d.Bool>
    >().toEqualTypeOf<'(Error) Bool is not host-shareable, use U32 or I32 instead'>();
  });

  // Could be not host-shareable, but we let it go to not be annoying
  it('is lenient for union types', () => {
    expectTypeOf<ValidateBufferSchema<d.U32 | d.Bool>>().toEqualTypeOf<d.U32 | d.Bool>();

    expectTypeOf<ValidateBufferSchema<d.AnyData>>().toEqualTypeOf<d.AnyData>();
  });

  it('can be used to wrap `createBuffer` in a generic function (schema and usages customizable)', ({
    root,
  }) => {
    function createMyBuffer<T extends d.AnyData>(
      schema: ValidateBufferSchema<T>,
      usages: [ValidUsagesFor<T>, ...ValidUsagesFor<T>[]],
    ) {
      const buffer = root.createBuffer(schema).$usage(...usages);
      return buffer;
    }

    // Invalid
    // @ts-expect-error: Cannot create buffers with bools in them
    () => createMyBuffer(d.bool, ['']);
    // @ts-expect-error: Cannot create uniform buffers with vertex formats in them
    () => createMyBuffer(d.unorm8x4, ['uniform']);

    // Valid
    createMyBuffer(d.f32, ['uniform']);
    createMyBuffer(d.unorm8x4, ['vertex']);
  });

  it('should write struct-of-arrays (SoA) data to an array-of-structs buffer', ({
    root,
    device,
  }) => {
    const Particle = d.struct({
      pos: d.vec3f,
      vel: d.f32,
    });

    const schema = d.arrayOf(Particle, 2);
    const buffer = root.createBuffer(schema);
    const rawBuffer = root.unwrap(buffer);

    common.writeSoA(buffer, {
      pos: new Float32Array([1, 2, 3, 4, 5, 6]),
      vel: new Float32Array([10, 20]),
    });

    const uploadedBuffer = device.mock.queue.writeBuffer.mock.calls[0]?.[2] as ArrayBuffer;
    const result = new Float32Array(uploadedBuffer);

    expect([...result]).toStrictEqual([1, 2, 3, 10, 4, 5, 6, 20]);
  });

  it('should write SoA data with integer fields', ({ root, device }) => {
    const Entry = d.struct({
      id: d.u32,
      heading: d.vec3i,
    });
    const schema = d.arrayOf(Entry, 2);
    const buffer = root.createBuffer(schema);
    root.unwrap(buffer);

    common.writeSoA(buffer, {
      id: new Uint32Array([100, 200]),
      heading: new Int32Array([1, 2, 3, 4, 5, 6]),
    });

    const uploadedBuffer = device.mock.queue.writeBuffer.mock.calls[0]?.[2] as ArrayBuffer;

    const ids = [
      new DataView(uploadedBuffer).getUint32(0, true),
      new DataView(uploadedBuffer).getUint32(32, true),
    ];
    const headings = [new Int32Array(uploadedBuffer, 16, 3), new Int32Array(uploadedBuffer, 48, 3)];

    expect(ids).toStrictEqual([100, 200]);
    expect([...headings[0]!]).toStrictEqual([1, 2, 3]);
    expect([...headings[1]!]).toStrictEqual([4, 5, 6]);
  });

  it('should treat atomics like normal scalars when writing SoA', ({ root, device }) => {
    const Entry = d.struct({
      id: d.atomic(d.u32),
      states: d.arrayOf(d.atomic(d.i32), 4),
    });

    const schema = d.arrayOf(Entry, 2);
    const buffer = root.createBuffer(schema);
    root.unwrap(buffer);

    common.writeSoA(buffer, {
      id: new Uint32Array([1000, 2000]),
      states: new Int32Array([1, 2, 3, 4, 5, 6, 7, 8]),
    });

    const uploadedBuffer = device.mock.queue.writeBuffer.mock.calls[0]?.[2] as ArrayBuffer;

    const ids = [
      new DataView(uploadedBuffer).getUint32(0, true),
      new DataView(uploadedBuffer).getUint32(20, true),
    ];
    const states = [new Int32Array(uploadedBuffer, 4, 4), new Int32Array(uploadedBuffer, 24, 4)];

    expect(ids).toStrictEqual([1000, 2000]);
    expect([...states[0]!]).toStrictEqual([1, 2, 3, 4]);
    expect([...states[1]!]).toStrictEqual([5, 6, 7, 8]);
  });

  it('should treat decorated types like normal types when writing SoA', ({ root, device }) => {
    const Entry = d.struct({
      magic: d.u32,
      id: d.align(16, d.u32),
      pos: d.size(64, d.vec3f),
      someData: d.arrayOf(d.f32, 4),
    });

    const schema = d.arrayOf(Entry, 2);
    const buffer = root.createBuffer(schema);
    root.unwrap(buffer);

    common.writeSoA(buffer, {
      magic: new Uint32Array([10, 20]),
      id: new Uint32Array([100, 200]),
      pos: new Float32Array([1, 2, 3, 4, 5, 6]),
      someData: new Float32Array([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]),
    });

    const uploadedBuffer = device.mock.queue.writeBuffer.mock.calls[0]?.[2] as ArrayBuffer;

    const magics = [
      new DataView(uploadedBuffer).getUint32(0, true),
      new DataView(uploadedBuffer).getUint32(112, true),
    ];
    const ids = [
      new DataView(uploadedBuffer).getUint32(16, true),
      new DataView(uploadedBuffer).getUint32(128, true),
    ];
    const positions = [
      new Float32Array(uploadedBuffer, 32, 3),
      new Float32Array(uploadedBuffer, 144, 3),
    ];
    const someData = [
      new Float32Array(uploadedBuffer, 96, 4),
      new Float32Array(uploadedBuffer, 208, 4),
    ];

    expect(magics).toStrictEqual([10, 20]);
    expect(ids).toStrictEqual([100, 200]);
    expect([...positions[0]!]).toStrictEqual([1, 2, 3]);
    expect([...positions[1]!]).toStrictEqual([4, 5, 6]);
    expect([...someData[0]!].map((value) => Number(value.toFixed(6)))).toStrictEqual([
      0.1, 0.2, 0.3, 0.4,
    ]);
    expect([...someData[1]!].map((value) => Number(value.toFixed(6)))).toStrictEqual([
      0.5, 0.6, 0.7, 0.8,
    ]);
  });

  it('should treat decorated array fields like normal types when writing SoA', ({
    root,
    device,
  }) => {
    const Entry = d.struct({
      id: d.u32,
      values: d.align(16, d.arrayOf(d.f32, 4)),
    });

    const schema = d.arrayOf(Entry, 2);
    const buffer = root.createBuffer(schema);
    root.unwrap(buffer);

    common.writeSoA(buffer, {
      id: new Uint32Array([7, 8]),
      values: new Float32Array([1, 2, 3, 4, 5, 6, 7, 8]),
    });

    const uploadedBuffer = device.mock.queue.writeBuffer.mock.calls[0]?.[2] as ArrayBuffer;
    const ids = [
      new DataView(uploadedBuffer).getUint32(0, true),
      new DataView(uploadedBuffer).getUint32(32, true),
    ];
    const values = [
      new Float32Array(uploadedBuffer, 16, 4),
      new Float32Array(uploadedBuffer, 48, 4),
    ];

    expect(ids).toStrictEqual([7, 8]);
    expect([...values[0]!]).toStrictEqual([1, 2, 3, 4]);
    expect([...values[1]!]).toStrictEqual([5, 6, 7, 8]);
  });

  it('should write SoA data for decorated array fields with padded elements', ({
    root,
    device,
  }) => {
    const Entry = d.struct({
      values: d.align(16, d.arrayOf(d.vec3f, 2)),
    });

    const schema = d.arrayOf(Entry, 2);
    const buffer = root.createBuffer(schema);
    root.unwrap(buffer);

    common.writeSoA(buffer, {
      values: new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
    });

    const uploadedBuffer = device.mock.queue.writeBuffer.mock.calls[0]?.[2] as ArrayBuffer;
    const result = new Float32Array(uploadedBuffer);

    expect([...result]).toStrictEqual([1, 2, 3, 0, 4, 5, 6, 0, 7, 8, 9, 0, 10, 11, 12, 0]);
  });

  it('should accept SoA input for struct fields that are fixed-size arrays of primitives', () => {
    type Test = {
      a: d.F32;
      b: d.Vec3u;
      c: d.Mat4x4f;
      d: d.WgslArray<d.F32>;
      e: d.WgslArray<d.Vec3i>;
      f: d.WgslArray<d.Mat3x3f>;
    };

    expectTypeOf<common.writeSoA.InputFor<Test>>().toEqualTypeOf<{
      a: Float32Array;
      b: Uint32Array;
      c: Float32Array;
      d: Float32Array;
      e: Int32Array;
      f: Float32Array;
    }>();
  });

  it('should accept SoA input for decorated array fields', () => {
    type Test = {
      id: d.U32;
      values: d.Decorated<d.WgslArray<d.F32>, [d.Align<16>]>;
    };

    expectTypeOf<common.writeSoA.InputFor<Test>>().toEqualTypeOf<{
      id: Uint32Array;
      values: Float32Array;
    }>();
  });

  it('should reject SoA input for struct fields that contain nested structs', () => {
    const Nested = d.struct({
      x: d.f32,
    });

    type Test = {
      a: d.F32;
      nested: typeof Nested;
    };

    expectTypeOf<common.writeSoA.InputFor<Test>>().toEqualTypeOf<never>();
  });

  it('should write SoA data for struct fields that are fixed-size arrays of primitives', ({
    root,
    device,
  }) => {
    const Entry = d.struct({
      id: d.u32,
      values: d.arrayOf(d.f32, 3),
    });

    const schema = d.arrayOf(Entry, 2);
    const buffer = root.createBuffer(schema);
    root.unwrap(buffer);

    common.writeSoA(buffer, {
      id: new Uint32Array([10, 20]),
      values: new Float32Array([1, 2, 3, 4, 5, 6]),
    });

    const uploadedBuffer = device.mock.queue.writeBuffer.mock.calls[0]?.[2] as ArrayBuffer;
    const ids = [
      new DataView(uploadedBuffer).getUint32(0, true),
      new DataView(uploadedBuffer).getUint32(16, true),
    ];
    const values = [
      new Float32Array(uploadedBuffer, 4, 3),
      new Float32Array(uploadedBuffer, 20, 3),
    ];

    expect(ids).toStrictEqual([10, 20]);
    expect([...values[0]!]).toStrictEqual([1, 2, 3]);
    expect([...values[1]!]).toStrictEqual([4, 5, 6]);
  });

  it('should write SoA data for struct fields that are arrays of padded vectors', ({
    root,
    device,
  }) => {
    const Entry = d.struct({
      values: d.arrayOf(d.vec3f, 2),
    });

    const schema = d.arrayOf(Entry, 2);
    const buffer = root.createBuffer(schema);
    root.unwrap(buffer);

    common.writeSoA(buffer, {
      values: new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
    });

    const uploadedBuffer = device.mock.queue.writeBuffer.mock.calls[0]?.[2] as ArrayBuffer;
    const result = new Float32Array(uploadedBuffer);

    expect([...result]).toStrictEqual([1, 2, 3, 0, 4, 5, 6, 0, 7, 8, 9, 0, 10, 11, 12, 0]);
  });

  it('should write SoA data for struct fields that are arrays of arrays of padded vectors', ({
    root,
    device,
  }) => {
    const Entry = d.struct({
      values: d.arrayOf(d.arrayOf(d.vec3f, 2), 2),
    });

    const schema = d.arrayOf(Entry, 2);
    const buffer = root.createBuffer(schema);
    root.unwrap(buffer);

    common.writeSoA(buffer, {
      values: new Float32Array([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
      ]),
    });

    const uploadedBuffer = device.mock.queue.writeBuffer.mock.calls[0]?.[2] as ArrayBuffer;
    const result = new Float32Array(uploadedBuffer);

    expect([...result]).toStrictEqual([
      1, 2, 3, 0, 4, 5, 6, 0, 7, 8, 9, 0, 10, 11, 12, 0, 13, 14, 15, 0, 16, 17, 18, 0, 19, 20, 21,
      0, 22, 23, 24, 0,
    ]);
  });

  it('should write SoA data for struct fields that are arrays of padded matrices', ({
    root,
    device,
  }) => {
    const Entry = d.struct({
      basis: d.arrayOf(d.mat3x3f, 2),
    });

    const schema = d.arrayOf(Entry, 1);
    const buffer = root.createBuffer(schema);
    root.unwrap(buffer);

    common.writeSoA(buffer, {
      basis: new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]),
    });

    const uploadedBuffer = device.mock.queue.writeBuffer.mock.calls[0]?.[2] as ArrayBuffer;
    const result = new Float32Array(uploadedBuffer);

    expect([...result]).toStrictEqual([
      1, 2, 3, 0, 4, 5, 6, 0, 7, 8, 9, 0, 10, 11, 12, 0, 13, 14, 15, 0, 16, 17, 18, 0,
    ]);
  });

  it('should write SoA data only for the middle two elements when using startOffset and endOffset', ({
    root,
    device,
  }) => {
    const Entry = d.struct({
      id: d.u32,
      values: d.arrayOf(d.vec3f, 2),
    });

    const schema = d.arrayOf(Entry, 4);
    const buffer = root.createBuffer(schema);
    const rawBuffer = root.unwrap(buffer);
    const startLayout = d.memoryLayoutOf(schema, (a) => a[1]);
    const endLayout = d.memoryLayoutOf(schema, (a) => a[3]);
    const idLayout = d.memoryLayoutOf(Entry, (e) => e.id);
    const value0Layout = d.memoryLayoutOf(Entry, (e) => e.values[0]);
    const value1Layout = d.memoryLayoutOf(Entry, (e) => e.values[1]);
    const stride = sizeOf(Entry);

    common.writeSoA(
      buffer,
      {
        id: new Uint32Array([30, 40]),
        values: new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
      },
      {
        startOffset: startLayout.offset,
        endOffset: endLayout.offset,
      },
    );

    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [
        rawBuffer,
        startLayout.offset,
        expect.any(ArrayBuffer),
        startLayout.offset,
        endLayout.offset - startLayout.offset,
      ],
    ]);

    const uploadedBuffer = device.mock.queue.writeBuffer.mock.calls[0]?.[2] as ArrayBuffer;
    const firstBase = startLayout.offset;
    const secondBase = startLayout.offset + stride;
    const ids = [
      new DataView(uploadedBuffer).getUint32(firstBase + idLayout.offset, true),
      new DataView(uploadedBuffer).getUint32(secondBase + idLayout.offset, true),
    ];
    const valueVectors = [
      new Float32Array(uploadedBuffer, firstBase + value0Layout.offset, 3),
      new Float32Array(uploadedBuffer, firstBase + value1Layout.offset, 3),
      new Float32Array(uploadedBuffer, secondBase + value0Layout.offset, 3),
      new Float32Array(uploadedBuffer, secondBase + value1Layout.offset, 3),
    ];
    const untouchedPrefix = new Uint32Array(uploadedBuffer, 0, startLayout.offset / 4);
    const untouchedSuffix = new Uint32Array(
      uploadedBuffer,
      endLayout.offset,
      (sizeOf(schema) - endLayout.offset) / 4,
    );

    expect([...untouchedPrefix]).toStrictEqual(
      Array.from({ length: startLayout.offset / 4 }, () => 0),
    );
    expect(ids).toStrictEqual([30, 40]);
    expect([...valueVectors[0]!]).toStrictEqual([1, 2, 3]);
    expect([...valueVectors[1]!]).toStrictEqual([4, 5, 6]);
    expect([...valueVectors[2]!]).toStrictEqual([7, 8, 9]);
    expect([...valueVectors[3]!]).toStrictEqual([10, 11, 12]);
    expect([...untouchedSuffix]).toStrictEqual(
      Array.from({ length: (sizeOf(schema) - endLayout.offset) / 4 }, () => 0),
    );
  });

  it('should infer the SoA write range from provided data when endOffset is omitted', ({
    root,
    device,
  }) => {
    const Entry = d.struct({
      id: d.u32,
      values: d.arrayOf(d.vec3f, 2),
    });

    const schema = d.arrayOf(Entry, 4);
    const buffer = root.createBuffer(schema);
    const rawBuffer = root.unwrap(buffer);
    const startLayout = d.memoryLayoutOf(schema, (a) => a[1]);
    const endLayout = d.memoryLayoutOf(schema, (a) => a[3]);
    const idLayout = d.memoryLayoutOf(Entry, (e) => e.id);
    const value0Layout = d.memoryLayoutOf(Entry, (e) => e.values[0]);
    const value1Layout = d.memoryLayoutOf(Entry, (e) => e.values[1]);
    const stride = sizeOf(Entry);

    common.writeSoA(
      buffer,
      {
        id: new Uint32Array([30, 40]),
        values: new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
      },
      {
        startOffset: startLayout.offset,
      },
    );

    expect(device.mock.queue.writeBuffer.mock.calls).toStrictEqual([
      [
        rawBuffer,
        startLayout.offset,
        expect.any(ArrayBuffer),
        startLayout.offset,
        endLayout.offset - startLayout.offset,
      ],
    ]);

    const uploadedBuffer = device.mock.queue.writeBuffer.mock.calls[0]?.[2] as ArrayBuffer;
    const firstBase = startLayout.offset;
    const secondBase = startLayout.offset + stride;
    const ids = [
      new DataView(uploadedBuffer).getUint32(firstBase + idLayout.offset, true),
      new DataView(uploadedBuffer).getUint32(secondBase + idLayout.offset, true),
    ];
    const valueVectors = [
      new Float32Array(uploadedBuffer, firstBase + value0Layout.offset, 3),
      new Float32Array(uploadedBuffer, firstBase + value1Layout.offset, 3),
      new Float32Array(uploadedBuffer, secondBase + value0Layout.offset, 3),
      new Float32Array(uploadedBuffer, secondBase + value1Layout.offset, 3),
    ];
    const untouchedPrefix = new Uint32Array(uploadedBuffer, 0, startLayout.offset / 4);
    const untouchedSuffix = new Uint32Array(
      uploadedBuffer,
      endLayout.offset,
      (sizeOf(schema) - endLayout.offset) / 4,
    );

    expect([...untouchedPrefix]).toStrictEqual(
      Array.from({ length: startLayout.offset / 4 }, () => 0),
    );
    expect(ids).toStrictEqual([30, 40]);
    expect([...valueVectors[0]!]).toStrictEqual([1, 2, 3]);
    expect([...valueVectors[1]!]).toStrictEqual([4, 5, 6]);
    expect([...valueVectors[2]!]).toStrictEqual([7, 8, 9]);
    expect([...valueVectors[3]!]).toStrictEqual([10, 11, 12]);
    expect([...untouchedSuffix]).toStrictEqual(
      Array.from({ length: (sizeOf(schema) - endLayout.offset) / 4 }, () => 0),
    );
  });
});

describe('Uniform alignment', () => {
  it('does not report legit schemas', ({ root }) => {
    using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    root.createUniform(d.u32);
    root.createUniform(d.struct({ p: d.u32 }));
    root.createUniform(d.struct({ p: d.struct({ p: d.u32 }), q: d.vec4f }));
    root.createUniform(d.struct({ p: d.struct({ p: d.u32 }), q: d.align(16, d.u32) }));
    root.createUniform(d.struct({ p: d.struct({ p: d.u32 }), q: d.align(32, d.u32) }));
    root.createUniform(d.struct({ p: d.struct({ p: d.u32 }), q: d.vec3f }));
    root.createUniform(d.struct({ p: d.size(16, d.struct({ p: d.u32 })), q: d.u32 }));
    root.createUniform(d.struct({ p: d.size(32, d.struct({ p: d.u32 })), q: d.u32 }));
    root.createUniform(d.arrayOf(d.vec4f, 3));
    root.createUniform(d.arrayOf(d.vec3f, 3));
    root.createUniform(d.arrayOf(d.struct({ p: d.vec3f }), 3));

    expect(consoleWarnSpy).not.toHaveBeenCalled();
  });

  it('reports props not meeting requiredAlignOf in structs', ({ root }) => {
    using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    root.createUniform(d.struct({ q: d.u32, p: d.struct({ p: d.u32 }) }));

    expect(consoleWarnSpy.mock.calls[0]).toMatchInlineSnapshot(`
      [
        "⚠️ [uniform-schema-misaligned] ",
        "Schema '<unnamed>' is used in a uniform buffer, and its property 'p' does not meet required alignment (offset is 4, required alignment is 16).
      This is not portable (see https://www.w3.org/TR/WGSL/#address-space-layout-constraints), and will break on some devices.
      To address this, wrap the property 'p' in 'd.align(16, ...)'.",
      ]
    `);
  });

  it('reports unaligned props in structs', ({ root }) => {
    using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    root.createUniform(d.struct({ p: d.struct({ p: d.u32 }), q: d.u32 }));

    expect(consoleWarnSpy.mock.calls[0]).toMatchInlineSnapshot(`
      [
        "⚠️ [uniform-schema-misaligned] ",
        "Schema '<unnamed>' is used in a uniform buffer, and the difference between memory offsets of 'p' and 'q' props (4) is less than recommended (16).
      This is not portable (see https://www.w3.org/TR/WGSL/#address-space-layout-constraints), and will break on some devices.
      To address this, wrap the 'p' prop in 'd.size(16, ...)'.",
      ]
    `);
  });

  it('reports further unaligned props in structs', ({ root }) => {
    using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    root.createUniform(d.struct({ p: d.vec4f, q: d.struct({ p: d.u32 }), r: d.u32 }));

    expect(consoleWarnSpy.mock.calls[0]).toMatchInlineSnapshot(`
      [
        "⚠️ [uniform-schema-misaligned] ",
        "Schema '<unnamed>' is used in a uniform buffer, and the difference between memory offsets of 'q' and 'r' props (4) is less than recommended (16).
      This is not portable (see https://www.w3.org/TR/WGSL/#address-space-layout-constraints), and will break on some devices.
      To address this, wrap the 'q' prop in 'd.size(16, ...)'.",
      ]
    `);
  });

  it('reports unaligned props in structs of size greater than 16', ({ root }) => {
    using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // The struct has size 20, therefore the next member must start at 32 or later.
    root.createUniform(
      d.struct({ p: d.struct({ p: d.u32, q: d.u32, r: d.u32, s: d.u32, t: d.u32 }), q: d.u32 }),
    );

    expect(consoleWarnSpy.mock.calls[0]).toMatchInlineSnapshot(`
      [
        "⚠️ [uniform-schema-misaligned] ",
        "Schema '<unnamed>' is used in a uniform buffer, and the difference between memory offsets of 'p' and 'q' props (20) is less than recommended (32).
      This is not portable (see https://www.w3.org/TR/WGSL/#address-space-layout-constraints), and will break on some devices.
      To address this, wrap the 'p' prop in 'd.size(32, ...)'.",
      ]
    `);
  });

  it('reports nested unaligned props in structs', ({ root }) => {
    using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    root.createUniform(
      d.struct({ p: d.vec4f, q: d.struct({ p: d.struct({ p: d.u32 }), q: d.u32 }) }),
    );

    expect(consoleWarnSpy.mock.calls[0]).toMatchInlineSnapshot(`
      [
        "⚠️ [uniform-schema-misaligned] ",
        "Schema 'q' is used in a uniform buffer, and the difference between memory offsets of 'p' and 'q' props (4) is less than recommended (16).
      This is not portable (see https://www.w3.org/TR/WGSL/#address-space-layout-constraints), and will break on some devices.
      To address this, wrap the 'p' prop in 'd.size(16, ...)'.",
      ]
    `);
  });

  it('reports unaligned arrays', ({ root }) => {
    using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    root.createUniform(d.arrayOf(d.u32, 3));

    expect(consoleWarnSpy.mock.calls[0]).toMatchInlineSnapshot(`
      [
        "⚠️ [uniform-schema-misaligned] ",
        "Schema 'u32' is used in an array in a uniform buffer, and its stride (4) is not a multiple of 16.
      This is not portable (see https://www.w3.org/TR/WGSL/#address-space-layout-constraints), and will break on some devices.
      To address this, put the element schema in a struct and wrap the prop in 'd.align(16, ...)', or use a different schema like 'vec4f'.",
      ]
    `);
  });

  it('reports nested unaligned arrays', ({ root }) => {
    using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    root.createUniform(d.arrayOf(d.arrayOf(d.u32, 4), 4));

    expect(consoleWarnSpy.mock.calls[0]).toMatchInlineSnapshot(`
      [
        "⚠️ [uniform-schema-misaligned] ",
        "Schema 'u32' is used in an array in a uniform buffer, and its stride (4) is not a multiple of 16.
      This is not portable (see https://www.w3.org/TR/WGSL/#address-space-layout-constraints), and will break on some devices.
      To address this, put the element schema in a struct and wrap the prop in 'd.align(16, ...)', or use a different schema like 'vec4f'.",
      ]
    `);
  });

  it('reports when giving usage', ({ root }) => {
    using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    root.createBuffer(d.arrayOf(d.u32, 2)).$usage('uniform');

    expect(consoleWarnSpy.mock.calls[0]).toMatchInlineSnapshot(`
      [
        "⚠️ [uniform-schema-misaligned] ",
        "Schema 'u32' is used in an array in a uniform buffer, and its stride (4) is not a multiple of 16.
      This is not portable (see https://www.w3.org/TR/WGSL/#address-space-layout-constraints), and will break on some devices.
      To address this, put the element schema in a struct and wrap the prop in 'd.align(16, ...)', or use a different schema like 'vec4f'.",
      ]
    `);
  });

  it('does not report twice', ({ root }) => {
    using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    root.createBuffer(d.arrayOf(d.u32, 2)).$usage('uniform').as('uniform');

    expect(consoleWarnSpy).toHaveBeenCalledTimes(1);
    expect(consoleWarnSpy.mock.calls[0]).toMatchInlineSnapshot(`
      [
        "⚠️ [uniform-schema-misaligned] ",
        "Schema 'u32' is used in an array in a uniform buffer, and its stride (4) is not a multiple of 16.
      This is not portable (see https://www.w3.org/TR/WGSL/#address-space-layout-constraints), and will break on some devices.
      To address this, put the element schema in a struct and wrap the prop in 'd.align(16, ...)', or use a different schema like 'vec4f'.",
      ]
    `);
  });
});
