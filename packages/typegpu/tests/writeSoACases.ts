import { describe, expect, vi } from 'vitest';
import { common, d, type TgpuBuffer } from 'typegpu';
import { it, type MockDevice } from 'typegpu-testing-utility';

const columnType = {
  f32: Float32Array,
  u32: Uint32Array,
  i32: Int32Array,
  f16: Float16Array,
} as const;

type Scalar = keyof typeof columnType;
type Props = Record<string, d.AnyWgslData>;

function bareOf(schema: d.AnyWgslData): d.AnyWgslData {
  if (d.isDecorated(schema) || d.isAtomic(schema)) {
    return bareOf(schema.inner as d.AnyWgslData);
  }
  return schema;
}

function scalarOf(schema: d.AnyWgslData): Scalar {
  const bare = bareOf(schema);
  if (d.isWgslArray(bare)) {
    return scalarOf(bare.elementType as d.AnyWgslData);
  }
  return ('primitive' in bare ? bare.primitive.type : bare.type) as Scalar;
}

function valueOf(schema: d.AnyWgslData, next: () => number): [unknown, number[]] {
  const bare = bareOf(schema);
  if (d.isWgslArray(bare)) {
    const items = Array.from({ length: bare.elementCount }, () =>
      valueOf(bare.elementType as d.AnyWgslData, next),
    );
    return [items.map(([row]) => row), items.flatMap(([, flat]) => flat)];
  }
  const half = scalarOf(bare) === 'f16';
  const n = Number(bare.type.at(3) ?? 1);
  const flat = Array.from({ length: bare.type.startsWith('mat') ? n * n : n }, () =>
    half ? next() / 2 : next(),
  );
  const make = bare as unknown as (...values: number[]) => unknown;
  return ['primitive' in bare ? make(...flat) : flat[0], flat];
}

function dataFor(props: Props, n: number) {
  let counter = 1;
  const next = () => counter++ % 1000;
  const flat: Record<string, number[]> = Object.fromEntries(Object.keys(props).map((k) => [k, []]));
  const rows = Array.from({ length: n }, () =>
    Object.fromEntries(
      Object.entries(props).map(([key, schema]) => {
        const [row, values] = valueOf(schema, next);
        flat[key]?.push(...values);
        return [key, row];
      }),
    ),
  );
  const columns = Object.fromEntries(
    Object.entries(props).map(([key, schema]) => [
      key,
      columnType[scalarOf(schema)].from(flat[key] ?? []),
    ]),
  );
  return { schema: d.arrayOf(d.struct(props), n), rows, columns };
}

function uploaded(device: MockDevice, buffer: TgpuBuffer<d.AnyWgslData>) {
  const call = (device.mock.queue.writeBuffer.mock.calls as unknown[][]).findLast(
    (c) => c[0] === buffer.buffer,
  );
  expect(call, 'no upload to this buffer').toBeDefined();
  const [, offset, data, dataOffset, size] = call as [unknown, number, ArrayBuffer, number, number];
  const gpu = new Uint8Array(data.byteLength);
  gpu.set(new Uint8Array(data, dataOffset, size), offset);
  return gpu;
}

export function writeSoACases(mode: string) {
  describe(`writeSoA against buffer.write (${mode})`, () => {
    const layouts: Record<string, Props> = {
      'scalars, vectors, atomics and decorated fields': {
        id: d.atomic(d.u32),
        position: d.size(32, d.vec3f),
        cell: d.vec2i,
        w: d.align(16, d.f32),
      },
      'all matrices': { m2: d.mat2x2f, m3: d.mat3x3f, m4: d.mat4x4f, id: d.u32 },
      'matrices with a custom alignment': {
        m: d.align(32, d.mat3x3f),
        z: d.f32,
        k: d.align(16, d.mat2x2f),
      },
      'half floats': { h: d.vec3h, x: d.f16, y: d.vec2h, v: d.vec4h },
      'half floats with a stride of 6': { a: d.arrayOf(d.f16, 2), b: d.f16 },
      'a 4-byte field at an offset of 2 mod 4': { x: d.f16, a: d.arrayOf(d.f16, 2), y: d.f16 },
      'many runs per element': { points: d.arrayOf(d.vec3f, 12), w: d.f32 },
      'nested arrays': {
        grid: d.arrayOf(d.arrayOf(d.f32, 3), 2),
        hs: d.arrayOf(d.vec2h, 3),
        id: d.u32,
      },
      'long runs': { a: d.arrayOf(d.f32, 100), p: d.arrayOf(d.vec3f, 30), id: d.u32 },
      'arrays of matrices': { ms: d.arrayOf(d.mat3x3f, 3), s: d.f16 },
    };

    for (const [name, fields] of Object.entries(layouts)) {
      it(`lays out ${name} the same way`, ({ root, device }) => {
        const warn = vi.spyOn(console, 'warn');
        const { schema, rows, columns } = dataFor(fields, 40);
        const asStructs = root.createBuffer(schema, rows);
        root.unwrap(asStructs);
        asStructs.write(rows);
        const asColumns = root.createBuffer(schema);
        root.unwrap(asColumns);
        common.writeSoA(asColumns, columns as never);
        expect(uploaded(device, asColumns)).toStrictEqual(uploaded(device, asStructs));
        expect(warn).not.toHaveBeenCalled();
        warn.mockRestore();
      });
    }

    it('writes a range in the middle and leaves the rest as it was', ({ root, device }) => {
      const { schema, rows, columns } = dataFor(layouts['many runs per element'] as Props, 6);
      const stride = d.sizeOf(schema) / 6;
      const asStructs = root.createBuffer(schema);
      root.unwrap(asStructs);
      asStructs.write(rows);
      const expected = uploaded(device, asStructs);
      const part = root.createBuffer(schema);
      root.unwrap(part);
      new Uint8Array(part.arrayBuffer).fill(0xee);
      const from = (column: Float32Array, per: number) => column.subarray(2 * per, 4 * per);
      common.writeSoA(
        part,
        { points: from(columns.points as Float32Array, 36), w: from(columns.w as Float32Array, 1) },
        { startOffset: 2 * stride, endOffset: 4 * stride },
      );
      const host = new Uint8Array(part.arrayBuffer);
      const inRange = (i: number) => i >= 2 * stride && i < 4 * stride;
      expect(host.every((b, i) => (inRange(i) && b === expected[i]) || b === 0xee)).toBe(true);
      expect(host.filter((b) => b !== 0xee).length).toBeGreaterThan(stride);
    });

    it('writes from a startOffset with a column that ends mid-element', ({ root, device }) => {
      const { schema, rows, columns } = dataFor(layouts['many runs per element'] as Props, 40);
      const stride = d.sizeOf(schema) / 40;
      const asStructs = root.createBuffer(schema);
      root.unwrap(asStructs);
      asStructs.write(rows);
      const expected = uploaded(device, asStructs);
      const part = root.createBuffer(schema);
      root.unwrap(part);
      new Uint8Array(part.arrayBuffer).fill(0xee);
      const points = (columns.points as Float32Array).subarray(4 * 36, 38 * 36 + 10);
      common.writeSoA(
        part,
        { points, w: (columns.w as Float32Array).subarray(4) },
        { startOffset: 4 * stride, endOffset: 40 * stride },
      );
      const host = new Uint8Array(part.arrayBuffer);
      expect(host.every((b, i) => (i >= 4 * stride && b === expected[i]) || b === 0xee)).toBe(true);
      expect(host.subarray(0, 4 * stride).every((b) => b === 0xee)).toBe(true);
      const words = new Float32Array(part.arrayBuffer);
      expect(words[(38 * stride + 48) / 4]).toBe((columns.points as Float32Array)[38 * 36 + 9]);
      expect(words[(39 * stride + 192) / 4]).toBe((columns.w as Float32Array)[39]);
      expect(host.subarray(39 * stride, 39 * stride + 192).every((b) => b === 0xee)).toBe(true);
    });

    it('stops at an endOffset inside an element, like buffer.write', ({ root, device }) => {
      const { schema, rows, columns } = dataFor({ a: d.u32, b: d.vec3f, c: d.u32 }, 3);
      const stride = d.sizeOf(schema) / 3;
      for (const endOffset of [4, stride + 4, stride + 20, 2 * stride + 32]) {
        const asStructs = root.createBuffer(schema);
        asStructs.write(rows, { endOffset });
        const asColumns = root.createBuffer(schema);
        common.writeSoA(asColumns, columns as never, { endOffset });
        expect(uploaded(device, asColumns)).toStrictEqual(uploaded(device, asStructs));
      }
    });
  });

  describe(`writeSoA columns (${mode})`, () => {
    it('reads columns from getters, inherited properties and proxies', ({ root, device }) => {
      const Entry = d.struct({ id: d.u32, position: d.vec3f });
      const id = new Uint32Array([7, 8]);
      const position = new Float32Array([1, 2, 3, 4, 5, 6]);
      const reference = root.createBuffer(d.arrayOf(Entry, 2));
      root.unwrap(reference);
      common.writeSoA(reference, { id, position });
      const expected = uploaded(device, reference);
      for (const data of [
        {
          get id() {
            return id;
          },
          position,
        },
        Object.create({ id, position }),
        new Proxy({}, { get: (_, key) => ({ id, position })[key as 'id'] }),
      ]) {
        const buffer = root.createBuffer(d.arrayOf(Entry, 2));
        root.unwrap(buffer);
        common.writeSoA(buffer, data);
        expect(uploaded(device, buffer)).toStrictEqual(expected);
      }
    });

    it('reads a column that lives in the buffer it writes to', ({ root }) => {
      for (const n of [2, 40]) {
        const buffer = root.createBuffer(d.arrayOf(d.struct({ v: d.vec3f }), n));
        const v = new Float32Array(buffer.arrayBuffer, 0, n * 3);
        v.set(Array.from({ length: n * 3 }, (_, i) => i + 1));
        common.writeSoA(buffer, { v });
        const host = new Float32Array(buffer.arrayBuffer);
        for (let i = 0; i < n; i++) {
          expect([...host.subarray(4 * i, 4 * i + 3)]).toStrictEqual([
            3 * i + 1,
            3 * i + 2,
            3 * i + 3,
          ]);
        }
      }
    });

    it('writes what a short column has of its last value when endOffset is explicit', ({
      root,
    }) => {
      const buffer = root.createBuffer(d.arrayOf(d.struct({ position: d.vec3f }), 1));
      common.writeSoA(buffer, { position: new Float32Array([42]) }, { endOffset: 4 });
      expect([...new Float32Array(buffer.arrayBuffer)]).toStrictEqual([42, 0, 0, 0]);
    });

    it('keeps the bytes after an endOffset inside a scalar of a mapped buffer', ({
      root,
      device,
    }) => {
      const raw = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        mappedAtCreation: true,
      });
      const buffer = root.createBuffer(d.arrayOf(d.struct({ a: d.u32, b: d.u32 }), 2), raw);
      new Uint8Array(buffer.arrayBuffer).fill(0xee);
      common.writeSoA(
        buffer,
        { a: new Uint32Array([0x01020304]), b: new Uint32Array([0x05060708]) },
        { endOffset: 6 },
      );
      expect([...new Uint8Array(buffer.arrayBuffer, 0, 9)]).toStrictEqual([
        4, 3, 2, 1, 8, 7, 0xee, 0xee, 0xee,
      ]);
    });

    it('throws before writing when the data does not fit in a mapped buffer', ({
      root,
      device,
    }) => {
      const Entry = d.struct({ id: d.u32, position: d.vec3f });
      const raw = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        mappedAtCreation: true,
      });
      const buffer = root.createBuffer(d.arrayOf(Entry, 2), raw);
      const before = new Uint8Array(buffer.arrayBuffer).slice();
      expect(() =>
        common.writeSoA(buffer, { id: new Uint32Array(2), position: new Float32Array(6) }),
      ).toThrowErrorMatchingInlineSnapshot(
        `[Error: Cannot write to bytes 0-64 of buffer 'buffer', which has 16 bytes]`,
      );
      expect(() =>
        common.writeSoA(
          buffer,
          { id: new Uint32Array([7]), position: new Float32Array([42]) },
          { endOffset: 32 },
        ),
      ).toThrowErrorMatchingInlineSnapshot(
        `[Error: Cannot write to bytes 0-32 of buffer 'buffer', which has 16 bytes]`,
      );
      expect(new Uint8Array(buffer.arrayBuffer)).toStrictEqual(before);
    });
  });
}
