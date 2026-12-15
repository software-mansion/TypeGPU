import { describe, expect } from 'vitest';
import { common, d, type TgpuBuffer, type TgpuRoot } from 'typegpu';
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

// oxlint-disable-next-line typescript-eslint/no-explicit-any -- schemas are built from a runtime description
type AnySchema = any;
const D = d as AnySchema;

function schemaOf(field: Field): AnySchema {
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

function uploaded(device: MockDevice, buffer: TgpuBuffer<AnySchema>) {
  const call = (device.mock.queue.writeBuffer.mock.calls as unknown[][]).findLast(
    (c) => c[0] === buffer.buffer,
  );
  expect(call, 'no upload to this buffer').toBeDefined();
  return new Uint8Array((call as unknown[])[2] as ArrayBuffer).slice();
}

describe('writeSoA against buffer.write', () => {
  const layouts: Record<string, Record<string, Field>> = {
    'scalars and vectors': {
      id: 'u32',
      position: { vec: 3, of: 'f32' },
      cell: { vec: 2, of: 'i32' },
      w: 'f32',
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
    'a 4-byte field at an offset of 2 mod 4': { x: 'f16', a: { array: 'f16', count: 2 }, y: 'f16' },
    'many runs per element': { points: { array: { vec: 3, of: 'f32' }, count: 12 }, w: 'f32' },
    'nested arrays': {
      grid: { array: { array: 'f32', count: 3 }, count: 2 },
      hs: { array: { vec: 2, of: 'f16' }, count: 3 },
      id: 'u32',
    },
    'arrays of matrices': { ms: { array: { mat: 3 }, count: 3 }, s: 'f16' },
    'atomics and decorated fields': {
      count: { atomic: 'u32' },
      p: { size: 32, of: { vec: 3, of: 'f32' } },
      w: { align: 16, of: 'f32' },
    },
  };

  for (const [name, fields] of Object.entries(layouts)) {
    it(`lays out ${name} the same way`, ({ root, device }) => {
      const { schema, rows, columns } = dataFor(fields, 5);
      const asStructs = root.createBuffer(schema, rows);
      root.unwrap(asStructs);
      asStructs.write(rows);
      const asColumns = root.createBuffer(schema);
      root.unwrap(asColumns);
      common.writeSoA(asColumns, columns as never);
      expect(uploaded(device, asColumns)).toStrictEqual(uploaded(device, asStructs));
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
    const from = (column: Float32Array, per: number) => column.subarray(2 * per, 4 * per);
    common.writeSoA(
      part,
      { points: from(columns.points as Float32Array, 36), w: from(columns.w as Float32Array, 1) },
      { startOffset: 2 * stride, endOffset: 4 * stride },
    );
    const host = new Uint8Array(part.arrayBuffer);
    expect(host.subarray(2 * stride, 4 * stride)).toStrictEqual(
      expected.subarray(2 * stride, 4 * stride),
    );
    expect(host.subarray(0, 2 * stride).every((b) => b === 0)).toBe(true);
    expect(host.subarray(4 * stride).every((b) => b === 0)).toBe(true);
  });

  it('stops at an endOffset inside an element, like buffer.write', ({ root }) => {
    const { schema, rows, columns } = dataFor({ a: 'u32', b: { vec: 3, of: 'f32' }, c: 'u32' }, 3);
    const stride = d.sizeOf(schema) / 3;
    for (const endOffset of [4, stride + 4, stride + 20, 2 * stride + 32]) {
      const asStructs = root.createBuffer(schema);
      asStructs.write(rows, { endOffset });
      const asColumns = root.createBuffer(schema);
      common.writeSoA(asColumns, columns as never, { endOffset });
      expect(new Uint8Array(asColumns.arrayBuffer)).toStrictEqual(
        new Uint8Array(asStructs.arrayBuffer),
      );
    }
  });
});

describe('writeSoA columns', () => {
  const Entry = d.struct({ id: d.u32, position: d.vec3f });

  it('reads columns from getters, inherited properties and proxies', ({ root, device }) => {
    const id = new Uint32Array([7, 8]);
    const position = new Float32Array([1, 2, 3, 4, 5, 6]);
    class Store {
      #id = id;
      get id() {
        return this.#id;
      }
      get position() {
        return position;
      }
    }
    const reference = root.createBuffer(d.arrayOf(Entry, 2));
    root.unwrap(reference);
    common.writeSoA(reference, { id, position });
    const expected = uploaded(device, reference);
    for (const data of [
      new Store(),
      Object.create({ id, position }),
      new Proxy({}, { get: (_, key) => ({ id, position })[key as 'id'] }),
    ]) {
      const buffer = root.createBuffer(d.arrayOf(Entry, 2));
      root.unwrap(buffer);
      common.writeSoA(buffer, data);
      expect(uploaded(device, buffer)).toStrictEqual(expected);
    }
  });

  it('accepts a proxy that stands in for a typed array, like a Float16Array polyfill', ({
    root,
    device,
  }) => {
    const schema = d.arrayOf(d.struct({ h: d.f16, x: d.f32 }), 2);
    const bits = new Uint16Array([0x3c00, 0x4000]);
    const polyfilled = new Proxy(bits, {
      get: (target, key) => {
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const buffer = root.createBuffer(schema);
    root.unwrap(buffer);
    common.writeSoA(buffer, {
      h: polyfilled as unknown as Float16Array,
      x: new Float32Array([3, 4]),
    });
    const bytes = uploaded(device, buffer);
    expect([...new Uint16Array(bytes.buffer)]).toStrictEqual([
      0x3c00, 0, 0, 0x4040, 0x4000, 0, 0, 0x4080,
    ]);
  });

  it('copies a byte column at an odd offset', ({ root, device }) => {
    const buffer = root.createBuffer(d.arrayOf(Entry, 2));
    root.unwrap(buffer);
    const odd = new Uint8Array(new ArrayBuffer(25), 1, 24);
    odd.set(new Uint8Array(new Float32Array([1, 2, 3, 4, 5, 6]).buffer));
    common.writeSoA(buffer, {
      id: new Uint32Array([7, 8]),
      position: odd as unknown as Float32Array,
    });
    const bytes = uploaded(device, buffer);
    expect([...new Float32Array(bytes.buffer, 16, 3)]).toStrictEqual([1, 2, 3]);
    expect([...new Float32Array(bytes.buffer, 48, 3)]).toStrictEqual([4, 5, 6]);
  });

  it('writes what a short column has of its last value when endOffset is explicit', ({ root }) => {
    const buffer = root.createBuffer(d.arrayOf(d.struct({ position: d.vec3f }), 1));
    common.writeSoA(buffer, { position: new Float32Array([42]) }, { endOffset: 4 });
    expect([...new Float32Array(buffer.arrayBuffer)]).toStrictEqual([42, 0, 0, 0]);
  });

  it('reads columns that are views into the buffer before writing any field', ({ root }) => {
    const buffer = root.createBuffer(d.arrayOf(d.struct({ a: d.vec3f, b: d.f32 }), 1));
    const b = new Float32Array(buffer.arrayBuffer, 0, 1);
    b[0] = 5;
    common.writeSoA(buffer, { a: new Float32Array([1, 2, 3]), b });
    expect([...new Float32Array(buffer.arrayBuffer)]).toStrictEqual([1, 2, 3, 5]);
  });
});

describe('writeSoA errors', () => {
  const Entry = d.struct({ id: d.u32, position: d.vec3f });
  const columns = { id: new Uint32Array([7, 8]), position: new Float32Array(6) };

  function throwsUntouched(root: TgpuRoot, write: (buffer: TgpuBuffer<AnySchema>) => void) {
    const buffer = root.createBuffer(d.arrayOf(Entry, 2));
    root.unwrap(buffer);
    new Uint8Array(buffer.arrayBuffer).fill(9);
    let error: unknown;
    try {
      write(buffer);
    } catch (e) {
      error = e;
    }
    expect(new Uint8Array(buffer.arrayBuffer).every((b) => b === 9)).toBe(true);
    return error;
  }

  it('rejects missing columns and values that are not typed arrays', ({ root }) => {
    expect(
      throwsUntouched(root, (b) => common.writeSoA(b, { id: columns.id } as never)),
    ).toMatchInlineSnapshot(`[Error: Missing SoA data for field 'position']`);
    expect(
      throwsUntouched(root, (b) =>
        common.writeSoA(b, { ...columns, position: [1, 2, 3] } as never),
      ),
    ).toMatchInlineSnapshot(
      `[Error: SoA data for field 'position' must be a typed array or a DataView]`,
    );
    const WithToString = d.struct({ a: d.f32, toString: d.f32 });
    expect(
      () =>
        root.createBuffer(d.arrayOf(WithToString, 2), (b) => {
          common.writeSoA(b, { a: new Float32Array(2) } as never);
        }).buffer,
    ).toThrowErrorMatchingInlineSnapshot(
      `[Error: SoA data for field 'toString' must be a typed array or a DataView]`,
    );
  });

  it('rejects a column in a detached ArrayBuffer before writing', ({ root }) => {
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 2 });
    const position = new Float32Array(memory.buffer, 0, 6);
    memory.grow(1);
    for (const options of [undefined, { endOffset: 64 }]) {
      expect(
        throwsUntouched(root, (b) => common.writeSoA(b, { id: columns.id, position }, options)),
      ).toMatchInlineSnapshot(
        `[Error: SoA data for field 'position' is in a detached ArrayBuffer]`,
      );
    }
  });

  it('rejects offsets outside the buffer, out of order or not integers', ({ root }) => {
    const errors = [
      { startOffset: -32 },
      { startOffset: 64 + 32 },
      { endOffset: -4 },
      { endOffset: 96 },
      { endOffset: Number.POSITIVE_INFINITY },
      { endOffset: Number.NaN },
      { startOffset: 32, endOffset: 16 },
      { startOffset: 4.5 },
      { startOffset: 16 },
    ].map((options) => String(throwsUntouched(root, (b) => common.writeSoA(b, columns, options))));
    expect(errors).toMatchInlineSnapshot(`
      [
        "Error: startOffset (-32) must be an integer between 0 and 64",
        "Error: startOffset (96) must be an integer between 0 and 64",
        "Error: endOffset (-4) must be an integer between 0 and 64",
        "Error: endOffset (96) must be an integer between 0 and 64",
        "Error: endOffset (Infinity) must be an integer between 0 and 64",
        "Error: endOffset (NaN) must be an integer between 0 and 64",
        "Error: endOffset (16) must be an integer between 32 and 64",
        "Error: startOffset (4.5) must be an integer between 0 and 64",
        "Error: startOffset (16) must be a multiple of the element stride (32)",
      ]
    `);
  });

  it('treats null offsets like missing ones', ({ root, device }) => {
    const buffer = root.createBuffer(d.arrayOf(Entry, 2));
    root.unwrap(buffer);
    common.writeSoA(buffer, columns, { startOffset: null, endOffset: null } as never);
    expect(uploaded(device, buffer).byteLength).toBe(64);
  });

  it('throws before writing when the data does not fit in a mapped buffer', ({ root, device }) => {
    const raw = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      mappedAtCreation: true,
    });
    const buffer = root.createBuffer(d.arrayOf(Entry, 2), raw);
    const before = new Uint8Array(buffer.arrayBuffer).slice();
    expect(() => common.writeSoA(buffer, columns)).toThrowErrorMatchingInlineSnapshot(
      `[Error: Field 'id' does not fit in the 16 bytes of the buffer]`,
    );
    expect(new Uint8Array(buffer.arrayBuffer)).toStrictEqual(before);
  });
});
