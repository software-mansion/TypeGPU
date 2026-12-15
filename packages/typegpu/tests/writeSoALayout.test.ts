import { describe, expect } from 'vitest';
import { common, d } from 'typegpu';
import { it } from 'typegpu-testing-utility';

describe('writeSoA against the array-of-structs writer', () => {
  /** What `buffer.write` sent for the same values given as an array of structs. */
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
});
