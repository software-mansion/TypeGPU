import { describe, expect } from 'vitest';
import { common, d } from 'typegpu';
import { it } from 'typegpu-testing-utility';

describe('writeSoA against the array-of-structs writer', () => {
  function uploaded(device: {
    mock: { queue: { writeBuffer: { mock: { calls: unknown[][] } } } };
  }) {
    const call = device.mock.queue.writeBuffer.mock.calls.at(-1) as unknown[];
    return new Uint8Array(call[2] as ArrayBuffer).slice();
  }

  it('lays out vectors, matrices, arrays and 16-bit fields like buffer.write', ({
    root,
    device,
  }) => {
    const Entry = d.struct({
      id: d.u32,
      half: d.f16,
      position: d.vec3f,
      cell: d.vec2i,
      basis: d.mat3x3f,
      weights: d.arrayOf(d.vec3f, 2),
      scale: d.f32,
    });
    const n = 37;
    const next = (() => {
      let s = 1;
      return () => {
        s = (Math.imul(s, 747796405) + 2891336453) >>> 0;
        return (s >>> 16) / 64 - 512;
      };
    })();
    const columns = {
      id: Uint32Array.from({ length: n }, (_, i) => i * 3 + 1),
      half: Float16Array.from({ length: n }, () => next()),
      position: Float32Array.from({ length: n * 3 }, () => next()),
      cell: Int32Array.from({ length: n * 2 }, () => Math.round(next())),
      basis: Float32Array.from({ length: n * 9 }, () => next()),
      weights: Float32Array.from({ length: n * 6 }, () => next()),
      scale: Float32Array.from({ length: n }, () => next()),
    };
    const at = (a: ArrayLike<number>, i: number) => a[i] as number;
    const vec3 = (a: Float32Array, i: number) => d.vec3f(at(a, i), at(a, i + 1), at(a, i + 2));
    const rows = Array.from({ length: n }, (_, i) => {
      const b = columns.basis;
      const m = i * 9;
      return {
        id: at(columns.id, i),
        half: at(columns.half, i),
        position: vec3(columns.position, i * 3),
        cell: d.vec2i(at(columns.cell, i * 2), at(columns.cell, i * 2 + 1)),
        basis: d.mat3x3f(
          at(b, m),
          at(b, m + 1),
          at(b, m + 2),
          at(b, m + 3),
          at(b, m + 4),
          at(b, m + 5),
          at(b, m + 6),
          at(b, m + 7),
          at(b, m + 8),
        ),
        weights: [vec3(columns.weights, i * 6), vec3(columns.weights, i * 6 + 3)],
        scale: at(columns.scale, i),
      };
    });

    const schema = d.arrayOf(Entry, n);
    const asStructs = root.createBuffer(schema);
    root.unwrap(asStructs);
    asStructs.write(rows);
    const expected = uploaded(device);

    const asColumns = root.createBuffer(schema);
    root.unwrap(asColumns);
    common.writeSoA(asColumns, columns);
    expect(uploaded(device)).toStrictEqual(expected);

    // a range in the middle: elements 5 to 20 only, the rest stays zero
    const stride = d.sizeOf(schema) / n;
    const part = root.createBuffer(schema);
    root.unwrap(part);
    const slice = <T extends { subarray(a: number, b: number): T }>(a: T, per: number) =>
      a.subarray(0, 15 * per);
    common.writeSoA(
      part,
      {
        id: slice(columns.id, 1),
        half: slice(columns.half, 1),
        position: slice(columns.position, 3),
        cell: slice(columns.cell, 2),
        basis: slice(columns.basis, 9),
        weights: slice(columns.weights, 6),
        scale: slice(columns.scale, 1),
      },
      { startOffset: 5 * stride, endOffset: 20 * stride },
    );
    const host = uploaded(device);
    expect(host.subarray(5 * stride, 20 * stride)).toStrictEqual(expected.subarray(0, 15 * stride));
    expect(host.subarray(0, 5 * stride).every((b) => b === 0)).toBe(true);
    expect(host.subarray(20 * stride).every((b) => b === 0)).toBe(true);
  });

  it('reads a column that is a view into the buffer before overwriting it', ({ root, device }) => {
    const schema = d.arrayOf(d.struct({ id: d.u32, position: d.vec3f }), 1);
    const buffer = root.createBuffer(schema);
    root.unwrap(buffer);
    const position = new Float32Array(buffer.arrayBuffer, 12, 3);
    position.set([1, 2, 3]);
    common.writeSoA(buffer, { id: new Uint32Array([7]), position });
    expect([...new Float32Array(uploaded(device).buffer, 16, 3)]).toStrictEqual([1, 2, 3]);
  });

  it('writes what a short column has of its last value when endOffset is explicit', ({
    root,
    device,
  }) => {
    const schema = d.arrayOf(d.struct({ position: d.vec3f }), 1);
    const buffer = root.createBuffer(schema);
    root.unwrap(buffer);
    common.writeSoA(buffer, { position: new Float32Array([42]) }, { endOffset: 4 });
    expect(new Float32Array(uploaded(device).buffer)[0]).toBe(42);
  });

  it('copies columns that are views into the buffer before writing any field', ({
    root,
    device,
  }) => {
    const schema = d.arrayOf(d.struct({ a: d.vec3f, b: d.f32 }), 1);
    const buffer = root.createBuffer(schema);
    root.unwrap(buffer);
    const b = new Float32Array(buffer.arrayBuffer, 0, 1);
    b[0] = 5;
    common.writeSoA(buffer, { a: new Float32Array([1, 2, 3]), b });
    expect([...new Float32Array(uploaded(device).buffer, 0, 4)]).toStrictEqual([1, 2, 3, 5]);
  });

  it('copies a byte column at an odd offset', ({ root, device }) => {
    const schema = d.arrayOf(d.struct({ id: d.u32, position: d.vec3f }), 2);
    const buffer = root.createBuffer(schema);
    root.unwrap(buffer);
    const packed = new Float32Array([1, 2, 3, 4, 5, 6]);
    const odd = new Uint8Array(new ArrayBuffer(25), 1, 24);
    odd.set(new Uint8Array(packed.buffer));
    common.writeSoA(buffer, {
      id: new Uint32Array([7, 8]),
      position: odd as unknown as Float32Array,
    });
    const bytes = uploaded(device);
    expect([...new Float32Array(bytes.buffer, 16, 3)]).toStrictEqual([1, 2, 3]);
    expect([...new Float32Array(bytes.buffer, 48, 3)]).toStrictEqual([4, 5, 6]);
  });

  it('leaves the buffer untouched when a column is missing', ({ root }) => {
    const schema = d.arrayOf(d.struct({ id: d.u32, position: d.vec3f }), 1);
    const buffer = root.createBuffer(schema);
    root.unwrap(buffer);
    const before = new Uint8Array(buffer.arrayBuffer).slice();
    expect(() =>
      common.writeSoA(buffer, { id: new Uint32Array([7]) } as unknown as Parameters<
        typeof common.writeSoA<{ id: d.U32; position: d.Vec3f }>
      >[1]),
    ).toThrow();
    expect(new Uint8Array(buffer.arrayBuffer)).toStrictEqual(before);
  });

  it('lays out fields with many runs like buffer.write', ({ root, device }) => {
    const k = 12;
    const per = k * 3;
    const Entry = d.struct({ points: d.arrayOf(d.vec3f, k), w: d.f32 });
    const n = 5;
    const points = Float32Array.from({ length: n * per }, (_, i) => i + 0.5);
    const w = Float32Array.from({ length: n }, (_, i) => -i);
    const at = (j: number) => points[j] as number;
    const rows = Array.from({ length: n }, (_, i) => ({
      points: Array.from({ length: k }, (_, p) => {
        const j = i * per + p * 3;
        return d.vec3f(at(j), at(j + 1), at(j + 2));
      }),
      w: w[i] as number,
    }));
    const schema = d.arrayOf(Entry, n);
    const asStructs = root.createBuffer(schema);
    root.unwrap(asStructs);
    asStructs.write(rows);
    const expected = uploaded(device);
    const asColumns = root.createBuffer(schema);
    root.unwrap(asColumns);
    common.writeSoA(asColumns, { points, w });
    expect(uploaded(device)).toStrictEqual(expected);

    const stride = d.sizeOf(schema) / n;
    const part = root.createBuffer(schema);
    root.unwrap(part);
    common.writeSoA(
      part,
      { points: points.subarray(2 * per), w: w.subarray(2) },
      { startOffset: 2 * stride },
    );
    const host = uploaded(device);
    expect(host.subarray(2 * stride)).toStrictEqual(expected.subarray(2 * stride));
    expect(host.subarray(0, 2 * stride).every((b) => b === 0)).toBe(true);
  });

  it('lays out half-float fields like buffer.write', ({ root, device }) => {
    const k = 12;
    const Entry = d.struct({ h: d.vec3h, hs: d.arrayOf(d.vec3h, k), x: d.f16 });
    const n = 4;
    const h = Float16Array.from({ length: n * 3 }, (_, i) => i + 0.5);
    const hs = Float16Array.from({ length: n * k * 3 }, (_, i) => (i % 500) - 250);
    const x = Float16Array.from({ length: n }, (_, i) => -i - 0.25);
    const at = (a: Float16Array, j: number) => a[j] as number;
    const rows = Array.from({ length: n }, (_, i) => ({
      h: d.vec3h(at(h, i * 3), at(h, i * 3 + 1), at(h, i * 3 + 2)),
      hs: Array.from({ length: k }, (_, p) => {
        const j = (i * k + p) * 3;
        return d.vec3h(at(hs, j), at(hs, j + 1), at(hs, j + 2));
      }),
      x: at(x, i),
    }));
    const schema = d.arrayOf(Entry, n);
    const asStructs = root.createBuffer(schema);
    root.unwrap(asStructs);
    asStructs.write(rows);
    const expected = uploaded(device);
    const asColumns = root.createBuffer(schema);
    root.unwrap(asColumns);
    common.writeSoA(asColumns, { h, hs, x });
    expect(uploaded(device)).toStrictEqual(expected);
  });
});
