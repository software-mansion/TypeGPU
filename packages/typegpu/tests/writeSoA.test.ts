import { afterEach, describe, expect, type MockInstance, vi } from 'vitest';
import { common, d, setGlobalJITPreference } from 'typegpu';
import { it } from 'typegpu-testing-utility';
import { writeSoACases } from './writeSoACases.ts';

writeSoACases('compiled');

function scatterCompiles(spy: MockInstance) {
  return spy.mock.calls.filter((call) => call[0] === 'targets');
}

describe('writeSoA code generation', () => {
  afterEach(() => {
    setGlobalJITPreference('auto');
    vi.restoreAllMocks();
  });

  const Particle = d.struct({ position: d.vec3f, velocity: d.vec3f, mass: d.f32 });
  const columns = (n: number) => ({
    position: new Float32Array(n * 3),
    velocity: new Float32Array(n * 3),
    mass: new Float32Array(n),
  });

  it('compiles one scatter per struct layout and reuses it', ({ root }) => {
    const FunctionSpy = vi.spyOn(globalThis, 'Function');
    const Fresh = d.struct({ position: d.vec3f, velocity: d.vec3f, mass: d.f32 });
    const a = root.createBuffer(d.arrayOf(Fresh, 40));
    const b = root.createBuffer(d.arrayOf(Fresh, 90));
    common.writeSoA(a, columns(40));
    common.writeSoA(a, columns(40));
    common.writeSoA(b, columns(90));
    const scatters = scatterCompiles(FunctionSpy);
    expect(scatters).toHaveLength(1);
    expect(scatters[0]?.at(-1)).toMatchInlineSnapshot(`
      "const { 4: d4 } = targets;
      const [c0, c1, c2] = columns;
      for (let i = 0; i < count; i++) {
      d4[i * 8] = c0[i * 3];
      d4[i * 8 + 1] = c0[i * 3 + 1];
      d4[i * 8 + 2] = c0[i * 3 + 2];
      d4[i * 8 + 4] = c1[i * 3];
      d4[i * 8 + 5] = c1[i * 3 + 1];
      d4[i * 8 + 6] = c1[i * 3 + 2];
      d4[i * 8 + 7] = c2[i];
      }"
    `);
  });

  it('does not generate code when the JIT is disabled', ({ root }) => {
    setGlobalJITPreference('disabled');
    const FunctionSpy = vi.spyOn(globalThis, 'Function');
    const Unseen = d.struct({ position: d.vec3f, velocity: d.vec3f, mass: d.f32 });
    common.writeSoA(root.createBuffer(d.arrayOf(Unseen, 40)), columns(40));
    expect(FunctionSpy).not.toHaveBeenCalled();
  });

  it('writes layouts too large for one function with loops', ({ root }) => {
    const FunctionSpy = vi.spyOn(globalThis, 'Function');
    const n = 40;
    const keys = Array.from({ length: 70 }, (_, i) => `f${i}`);
    const Wide = d.struct(Object.fromEntries(keys.map((key) => [key, d.vec4f])));
    const buffer = root.createBuffer(d.arrayOf(Wide, n));
    const data = Object.fromEntries(
      keys.map((key, i) => [key, Float32Array.from({ length: n * 4 }, (_, j) => i * 1000 + j)]),
    );
    common.writeSoA(buffer, data as never);
    expect(scatterCompiles(FunctionSpy)).toHaveLength(0);
    expect(new Float32Array(buffer.arrayBuffer)).toStrictEqual(
      Float32Array.from({ length: n * 70 * 4 }, (_, w) => {
        const [e, i, k] = [Math.floor(w / 280), Math.floor(w / 4) % 70, w % 4];
        return i * 1000 + e * 4 + k;
      }),
    );
  });

  it('reuses one compiled scatter for columns at any byte offset', ({ root }) => {
    const FunctionSpy = vi.spyOn(globalThis, 'Function');
    const n = 40;
    const S = d.struct({ v: d.vec2f, w: d.f32 });
    const buffer = root.createBuffer(d.arrayOf(S, n));
    const v = Float32Array.from({ length: n * 2 }, (_, i) => i);
    const w = Float32Array.from({ length: n }, (_, i) => 100 + i);
    const backing = new Uint8Array(v.byteLength + 4);
    for (const offset of [0, 1, 2, 3]) {
      const column = backing.subarray(offset, offset + v.byteLength);
      column.set(new Uint8Array(v.buffer));
      common.writeSoA(buffer, { v: column as never, w });
      const words = new Float32Array(buffer.arrayBuffer);
      expect([...words.subarray(0, 8)]).toStrictEqual([0, 1, 100, 0, 2, 3, 101, 0]);
      expect([...words.subarray(4 * (n - 1), 4 * n)]).toStrictEqual([78, 79, 139, 0]);
    }
    expect(scatterCompiles(FunctionSpy)).toHaveLength(1);
  });

  it('keeps a failed compile and does not try again on every write', ({ root }) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const RealFunction = globalThis.Function;
    const FunctionSpy = vi.spyOn(globalThis, 'Function').mockImplementation(function (
      ...args: string[]
    ) {
      if (args[0] === 'targets') {
        throw new EvalError('blocked');
      }
      return new RealFunction(...args);
    } as never);
    const n = 40;
    const S = d.struct({ a: d.vec3f, b: d.f32 });
    const buffer = root.createBuffer(d.arrayOf(S, n));
    const data = {
      a: Float32Array.from({ length: n * 3 }, (_, i) => i),
      b: Float32Array.from({ length: n }, (_, i) => -i),
    };
    common.writeSoA(buffer, data);
    common.writeSoA(buffer, data);
    expect([...new Float32Array(buffer.arrayBuffer, 0, 8)]).toStrictEqual([
      0, 1, 2, -0, 3, 4, 5, -1,
    ]);
    expect(scatterCompiles(FunctionSpy)).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('copies long arrays of vectors in a loop', ({ root }) => {
    const FunctionSpy = vi.spyOn(globalThis, 'Function');
    const Mesh = d.struct({ points: d.arrayOf(d.vec3f, 30), id: d.u32 });
    const buffer = root.createBuffer(d.arrayOf(Mesh, 2));
    common.writeSoA(buffer, {
      points: Float32Array.from({ length: 180 }, (_, i) => i),
      id: new Uint32Array([7, 8]),
    });
    const compiles = scatterCompiles(FunctionSpy);
    expect(compiles).toHaveLength(1);
    expect(compiles[0]?.at(-1)).toContain('for (let r = 0');
    const words = new Float32Array(buffer.arrayBuffer);
    expect([...words.subarray(4 * 29, 4 * 29 + 4)]).toStrictEqual([87, 88, 89, 0]);
    expect([...words.subarray(124, 128)]).toStrictEqual([90, 91, 92, 0]);
    expect(new Uint32Array(buffer.arrayBuffer)[120]).toBe(7);
  });

  it('rejects struct fields before writing anything', ({ root }) => {
    for (const s of [d.struct({ x: d.f32, y: d.f32 }), d.struct({ x: d.f16, y: d.f16 })]) {
      const buffer = root.createBuffer(d.arrayOf(d.struct({ a: d.f32, s }), 2));
      const columns = { a: new Float32Array([1, 2]), s: new Float32Array([3, 4, 5, 6]) };
      const before = new Uint8Array(buffer.arrayBuffer).slice();
      expect(() => common.writeSoA(buffer, columns as never)).toThrow(
        "writeSoA cannot write field 's', it is not made of 16-bit or 32-bit scalars",
      );
      expect(new Uint8Array(buffer.arrayBuffer)).toStrictEqual(before);
    }
  });

  it('never compiles when eval is not allowed', async () => {
    vi.resetModules();
    const FunctionSpy = vi.spyOn(globalThis, 'Function').mockImplementation(function () {
      throw new EvalError('Refused to evaluate a string as JavaScript');
    } as never);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const typegpu = await import('typegpu');
    const n = 40;
    const S = typegpu.d.struct({ a: typegpu.d.vec3f, b: typegpu.d.f32 });
    const arrayBuffer = new ArrayBuffer(typegpu.d.sizeOf(typegpu.d.arrayOf(S, n)));
    const fake = {
      dataType: typegpu.d.arrayOf(S, n),
      arrayBuffer,
      buffer: { mapState: 'mapped' },
      write: () => {},
    };
    for (let k = 0; k < 3; k++) {
      typegpu.common.writeSoA(fake as never, {
        a: Float32Array.from({ length: n * 3 }, (_, i) => i),
        b: Float32Array.from({ length: n }, (_, i) => -i),
      });
    }
    expect(FunctionSpy.mock.calls.map((call) => call[0])).toStrictEqual(['return true']);
    expect([...new Float32Array(arrayBuffer, 0, 4)]).toStrictEqual([0, 1, 2, -0]);
  });
});
