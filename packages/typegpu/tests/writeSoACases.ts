import { describe, expect, vi } from 'vitest';
import { common, d, type TgpuBuffer } from 'typegpu';
import { it, type MockDevice } from 'typegpu-testing-utility';

type Scalar = 'f32' | 'u32' | 'i32' | 'f16';
type Field =
  | Scalar
  | { vec: 2 | 3 | 4; of: Scalar }
  | { mat: 2 | 3 | 4 }
  | { array: Field; count: number }
  | { atomic: 'u32' | 'i32' }
  | { align: number; of: Field }
  | { size: number; of: Field };

const vecSuffix = { f32: 'f', u32: 'u', i32: 'i', f16: 'h' } as const;
const columnType = {
  f32: Float32Array,
  u32: Uint32Array,
  i32: Int32Array,
  f16: Float16Array,
} as const;

// oxlint-disable-next-line typescript/no-explicit-any
const D = d as any;

// oxlint-disable-next-line typescript/no-explicit-any
function schemaOf(field: Field): any {
  if (typeof field === 'string') return D[field];
  if ('vec' in field) return D[`vec${field.vec}${vecSuffix[field.of]}`];
  if ('mat' in field) return D[`mat${field.mat}x${field.mat}f`];
  if ('array' in field) return d.arrayOf(schemaOf(field.array), field.count);
  if ('atomic' in field) return d.atomic(D[field.atomic]);
  if ('align' in field) return d.align(field.align, schemaOf(field.of));
  return d.size(field.size, schemaOf(field.of));
}

function scalarOf(field: Field): Scalar {
  if (typeof field === 'string') return field;
  if ('vec' in field) return field.of;
  if ('mat' in field) return 'f32';
  if ('atomic' in field) return field.atomic;
  return scalarOf('array' in field ? field.array : field.of);
}

function valueOf(field: Field, next: () => number): [unknown, number[]] {
  if (typeof field === 'string') {
    const v = field === 'f16' ? next() / 2 : next();
    return [v, [v]];
  }
  if ('vec' in field) {
    const flat = Array.from({ length: field.vec }, () =>
      field.of === 'f16' ? next() / 2 : next(),
    );
    return [D[`vec${field.vec}${vecSuffix[field.of]}`](...flat), flat];
  }
  if ('mat' in field) {
    const flat = Array.from({ length: field.mat * field.mat }, next);
    return [D[`mat${field.mat}x${field.mat}f`](...flat), flat];
  }
  if ('array' in field) {
    const items = Array.from({ length: field.count }, () => valueOf(field.array, next));
    return [items.map(([row]) => row), items.flatMap(([, flat]) => flat)];
  }
  if ('atomic' in field) return valueOf(field.atomic, next);
  return valueOf(field.of, next);
}

function dataFor(fields: Record<string, Field>, n: number) {
  let counter = 1;
  const next = () => counter++ % 1000;
  const flat: Record<string, number[]> = Object.fromEntries(
    Object.keys(fields).map((k) => [k, []]),
  );
  const rows = Array.from({ length: n }, () =>
    Object.fromEntries(
      Object.entries(fields).map(([key, field]) => {
        const [row, values] = valueOf(field, next);
        flat[key]?.push(...values);
        return [key, row];
      }),
    ),
  );
  const columns = Object.fromEntries(
    Object.entries(fields).map(([key, field]) => [
      key,
      columnType[scalarOf(field)].from(flat[key] ?? []),
    ]),
  );
  const schema = d.arrayOf(
    d.struct(Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, schemaOf(f)]))),
    n,
  );
  return { schema, rows, columns };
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
    const layouts: Record<string, Record<string, Field>> = {
      'scalars, vectors, atomics and decorated fields': {
        id: { atomic: 'u32' },
        position: { size: 32, of: { vec: 3, of: 'f32' } },
        cell: { vec: 2, of: 'i32' },
        w: { align: 16, of: 'f32' },
      },
      'all matrices': { m2: { mat: 2 }, m3: { mat: 3 }, m4: { mat: 4 }, id: 'u32' },
      'matrices with a custom alignment': {
        m: { align: 32, of: { mat: 3 } },
        z: 'f32',
        k: { align: 16, of: { mat: 2 } },
      },
      'half floats': {
        h: { vec: 3, of: 'f16' },
        x: 'f16',
        y: { vec: 2, of: 'f16' },
        v: { vec: 4, of: 'f16' },
      },
      'half floats with a stride of 6': { a: { array: 'f16', count: 2 }, b: 'f16' },
      'a 4-byte field at an offset of 2 mod 4': {
        x: 'f16',
        a: { array: 'f16', count: 2 },
        y: 'f16',
      },
      'many runs per element': { points: { array: { vec: 3, of: 'f32' }, count: 12 }, w: 'f32' },
      'nested arrays': {
        grid: { array: { array: 'f32', count: 3 }, count: 2 },
        hs: { array: { vec: 2, of: 'f16' }, count: 3 },
        id: 'u32',
      },
      'long runs': {
        a: { array: 'f32', count: 100 },
        p: { array: { vec: 3, of: 'f32' }, count: 30 },
        id: 'u32',
      },
      'arrays of matrices': { ms: { array: { mat: 3 }, count: 3 }, s: 'f16' },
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
      const { schema, rows, columns } = dataFor(
        layouts['many runs per element'] as Record<string, Field>,
        6,
      );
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
      const { schema, rows, columns } = dataFor(
        layouts['many runs per element'] as Record<string, Field>,
        40,
      );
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
      const { schema, rows, columns } = dataFor(
        { a: 'u32', b: { vec: 3, of: 'f32' }, c: 'u32' },
        3,
      );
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
