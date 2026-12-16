import { afterEach, describe, expect, vi } from 'vitest';
import { common, d, setGlobalJITPreference } from 'typegpu';
import { it } from 'typegpu-testing-utility';
import { writeSoACases } from './writeSoACases.ts';

writeSoACases('compiled');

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
    const scatters = FunctionSpy.mock.calls.filter((call) => call[0] === 'sources');
    expect(scatters).toHaveLength(1);
    expect(scatters[0]?.at(-1)).toMatchInlineSnapshot(`
      "const s0 = sources[0];
      const s1 = sources[1];
      const s2 = sources[2];
      for (let i = 0, a0 = 0, a1 = 0, a2 = 0, e32 = base / 4; i < count; i++, a0 += 3, a1 += 3, a2 += 1, e32 += 8) {
      d32[e32 + 0] = s0[a0 + 0];
      d32[e32 + 1] = s0[a0 + 1];
      d32[e32 + 2] = s0[a0 + 2];
      d32[e32 + 4] = s1[a1 + 0];
      d32[e32 + 5] = s1[a1 + 1];
      d32[e32 + 6] = s1[a1 + 2];
      d32[e32 + 7] = s2[a2 + 0];
      }
      "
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
    expect(FunctionSpy.mock.calls.filter((call) => call[0] === 'sources')).toHaveLength(0);
    expect(new Float32Array(buffer.arrayBuffer)).toStrictEqual(
      Float32Array.from({ length: n * 70 * 4 }, (_, w) => {
        const [e, i, k] = [Math.floor(w / 280), Math.floor(w / 4) % 70, w % 4];
        return i * 1000 + e * 4 + k;
      }),
    );
  });

  it('writes small arrays with loops instead of compiling', ({ root }) => {
    const FunctionSpy = vi.spyOn(globalThis, 'Function');
    const Small = d.struct({ position: d.vec3f, velocity: d.vec3f, mass: d.f32 });
    common.writeSoA(root.createBuffer(d.arrayOf(Small, 31)), columns(31));
    expect(FunctionSpy.mock.calls.filter((call) => call[0] === 'sources')).toHaveLength(0);
    common.writeSoA(root.createBuffer(d.arrayOf(Small, 32)), columns(32));
    expect(FunctionSpy.mock.calls.filter((call) => call[0] === 'sources')).toHaveLength(1);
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
    expect(FunctionSpy.mock.calls.filter((call) => call[0] === 'sources')).toHaveLength(1);
  });

  it('keeps a failed compile and does not try again on every write', ({ root }) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const RealFunction = globalThis.Function;
    const FunctionSpy = vi.spyOn(globalThis, 'Function').mockImplementation(function (
      ...args: string[]
    ) {
      if (args[0] === 'sources') {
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
    expect(FunctionSpy.mock.calls.filter((call) => call[0] === 'sources')).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('redoes the fields of a scatter that throws halfway', ({ root }) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const RealFunction = globalThis.Function;
    vi.spyOn(globalThis, 'Function').mockImplementation(function (...args: string[]) {
      if (args[0] === 'sources') {
        return (_sources: unknown, d32: Uint32Array) => {
          d32.fill(0xdeadbeef, 0, d32.length >> 1);
          throw new Error('halfway');
        };
      }
      return new RealFunction(...args);
    } as never);
    const n = 40;
    const S = d.struct({ a: d.vec3f, b: d.f32 });
    const buffer = root.createBuffer(d.arrayOf(S, n));
    const b = Float32Array.from({ length: n }, (_, i) => 100 + i);
    const a = Float32Array.from({ length: n * 3 }, (_, i) => i);
    common.writeSoA(buffer, { a, b });
    const words = new Float32Array(buffer.arrayBuffer);
    for (let e = 0; e < n; e++) {
      expect([...words.subarray(4 * e, 4 * e + 4)]).toStrictEqual([
        3 * e,
        3 * e + 1,
        3 * e + 2,
        100 + e,
      ]);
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
