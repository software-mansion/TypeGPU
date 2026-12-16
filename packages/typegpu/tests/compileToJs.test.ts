import { describe, expect, it } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { unstable_compileToJs as compileToJs } from 'typegpu/cpu';
import { cpuCases } from './utils/cpuCases.ts';

describe('compileToJs, compared with calling the function directly', () => {
  cpuCases((fn) => compileToJs(fn));
});

describe('compileToJs, WGSL semantics where the direct call differs', () => {
  it('rounds every f32 operation', () => {
    // The direct call computes in doubles and rounds once, when returning
    const cancel = tgpu.fn([d.f32], d.f32)((x) => x + 1e-8 - x);
    expect(cancel(1)).toBeCloseTo(1e-8, 12);
    expect(compileToJs(cancel)(1)).toBe(0);
    // Opting out of rounding leaves the arithmetic to doubles
    expect(compileToJs(cancel, { exactF32: false })(1)).toBeCloseTo(1e-8, 12);

    // f32(-1.7) * 10 is -17.0000005 in doubles, but rounds to exactly -17 in f32
    const floored = tgpu.fn([d.f32], d.f32)((x) => std.floor(x * 10));
    expect(floored(-1.7)).toBe(-18);
    expect(compileToJs(floored)(-1.7)).toBe(-17);
  });

  it('wraps integer intermediate results', () => {
    const product = tgpu.fn([d.i32, d.i32], d.i32)((a, b) => std.div(a * b, 2));
    // WGSL: 65536 * 65536 wraps to 0. The direct call halves 2^32 and only then wraps.
    expect(product(65536, 65536)).toBe(-2147483648);
    expect(compileToJs(product)(65536, 65536)).toBe(0);

    const shifted = tgpu.fn([d.u32, d.u32], d.u32)((a, b) => (a - b) >> 1);
    // WGSL: 1 - 2 wraps to 0xffffffff, and >> on u32 is a logical shift
    expect(shifted(1, 2)).toBe(4294967295);
    expect(compileToJs(shifted)(1, 2)).toBe(2147483647);
  });

  it('keeps private variables between calls', () => {
    const counter = tgpu.privateVar(d.u32, 5);
    const increment = tgpu.fn(
      [],
      d.u32,
    )(() => {
      counter.$ += 1;
      return counter.$;
    });
    // The direct call has no storage for the variable outside of a simulation
    expect(() => increment()).toThrow();
    const compiled = compileToJs(increment);
    expect([compiled(), compiled(), compiled()]).toStrictEqual([6, 7, 8]);
    // Every compilation starts over
    expect(compileToJs(increment)()).toBe(6);
  });
});

describe('compileToJs, std functions without a CPU implementation', () => {
  it('runs them with WGSL semantics', () => {
    const bits = tgpu.fn(
      [d.u32],
      d.u32,
    )(
      (x) =>
        std.countOneBits(x) +
        std.firstLeadingBit(x) +
        std.firstTrailingBit(d.u32(8)) +
        std.countLeadingZeros(d.u32(1)) +
        std.extractBits(d.u32(0xff00), 8, 4) +
        std.insertBits(d.u32(0), d.u32(7), 4, 3) +
        std.dot4U8Packed(d.u32(0x01020304), d.u32(0x01010101)),
    );
    // 6 + 9 + 3 + 31 + 15 + 112 + 10
    expect(() => bits(700)).toThrow(/not implemented/);
    expect(compileToJs(bits)(700)).toBe(186);

    const floats = tgpu.fn(
      [d.f32],
      d.vec4f,
    )((x) =>
      d.vec4f(
        std.trunc(-x * 3) + std.ldexp(x, 3),
        std.modf(x * 3.5).fract + std.frexp(x * 9).fract,
        std.quantizeToF16(x),
        std.determinant(d.mat3x3f(x, 2, 3, 4, 5, 6, 7, 8, 10)),
      ),
    );
    expect(() => floats(0.7)).toThrow(/not implemented/);
    const [a, b, c, det] = compileToJs(floats)(0.7);
    expect(a).toBeCloseTo(-2 + 5.6, 5);
    expect(b).toBeCloseTo(0.45 + 0.7875, 5);
    expect(c).toBe(0.7001953125);
    expect(det).toBeCloseTo(-3.6, 5);
  });
});

describe('compileToJs, functions implemented in WGSL', () => {
  it('runs a WGSL function called from a TypeGPU function', () => {
    const P = d.struct({ a: d.vec3f, n: d.u32 });
    const fromWgsl = tgpu.fn([P], d.f32)`(p: P) -> f32 {
      var s = p.a;
      s.y += 1.0;
      return s.y * f32(p.n);
    }`.$uses({ P });
    const caller = tgpu.fn([d.f32], d.f32)((x) => fromWgsl(P({ a: d.vec3f(x), n: 3 })) + 1);
    expect(compileToJs(caller)(3)).toBe(13);
  });

  it('compiles a function implemented in WGSL directly', () => {
    const smooth = tgpu.fn([d.vec2f, d.f32], d.vec2f)`(v: vec2f, t: f32) -> vec2f {
      return mix(v, v.yx, smoothstep(0.0, 1.0, t));
    }`;
    const result = compileToJs(smooth)(d.vec2f(1, 3), 0.5);
    expect(result).toStrictEqual(d.vec2f(2, 2));
  });
});

describe('compileToJs options and errors', () => {
  it('returns plain arrays with vectors: arrays, and accepts plain arrays', () => {
    const transform = tgpu.fn([d.mat3x3f, d.vec3f], d.vec3f)((m, v) => m.mul(v));
    const compiled = compileToJs(transform, { vectors: 'arrays' });
    // Matrices are flat and column-major, without the padding of mat3x3f
    expect(compiled([1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 0, 0])).toStrictEqual([1, 2, 3]);
    expect(compiled(new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9]), d.vec3f(0, 1, 0))).toStrictEqual(
      [4, 5, 6],
    );
  });

  it('accepts plain arrays for vectors, and still returns TypeGPU vectors', () => {
    const scale = tgpu.fn([d.vec3f, d.f32], d.vec3f)((v, s) => v.mul(s));
    const compiled = compileToJs(scale);
    // oxlint-disable-next-line typescript/no-explicit-any -- not allowed by the types
    expect(compiled([1, 2, 3] as any, 2)).toStrictEqual(d.vec3f(2, 4, 6));
  });

  it('stores f32 values in returned vectors even without exactF32', () => {
    const third = tgpu.fn([d.f32], d.vec2f)((x) => d.vec2f(x / 3, x));
    const result = compileToJs(third, { exactF32: false })(1);
    expect(result.x).toBe(Math.fround(1 / 3));
    expect(result).toStrictEqual(d.vec2f(1 / 3, 1));
  });

  it('names the textures, samplers and derivatives that a function uses', () => {
    const layout = tgpu.bindGroupLayout({
      tex: { texture: d.texture2d(d.f32) },
      samp: { sampler: 'filtering' },
    });
    const sample = tgpu.fn(
      [d.vec2f],
      d.vec4f,
    )((uv) => std.textureSample(layout.$.tex, layout.$.samp, uv));
    const outer = tgpu.fn([d.f32], d.f32)((x) => sample(d.vec2f(x)).x + std.dpdx(x));
    expect(() => compileToJs(outer)).toThrowErrorMatchingInlineSnapshot(
      `[Error: 'outer' can't run on the CPU, because it calls 'textureSample' (in 'sample'), uses the texture or sampler 'tex', uses the texture or sampler 'samp', calls 'dpdx' (in 'outer'). compileToJs only supports functions that don't touch GPU resources.]`,
    );
  });

  it('rejects buffers', () => {
    const layout = tgpu.bindGroupLayout({ params: { uniform: d.f32 } });
    const usesUniform = tgpu.fn([d.f32], d.f32)((x) => x + layout.$.params);
    expect(() => compileToJs(usesUniform)).toThrowErrorMatchingInlineSnapshot(
      `[Error: 'usesUniform' can't run on the CPU, because it uses the uniform buffer 'params'. compileToJs only supports functions that don't touch GPU resources.]`,
    );
  });

  it('rejects functions that take pointers', () => {
    const increment = tgpu.fn([d.ptrFn(d.f32)])((p) => {
      p.$ += 1;
    });
    expect(() => compileToJs(increment)).toThrowErrorMatchingInlineSnapshot(
      `[Error: 'increment' takes a pointer ('p'), which can't be passed from JS. Call it from another function that takes the value instead.]`,
    );
  });

  it('rejects functions without a signature', () => {
    const generic = tgpu.fn((x: number) => {
      'use gpu';
      return x;
    });
    // oxlint-disable-next-line typescript/no-explicit-any -- testing a runtime check
    expect(() => compileToJs(generic as any)).toThrowErrorMatchingInlineSnapshot(
      `[Error: compileToJs needs the argument and return types of the function. Wrap it in a shell, e.g. tgpu.fn([d.f32], d.f32)(myFn)]`,
    );
  });
});
