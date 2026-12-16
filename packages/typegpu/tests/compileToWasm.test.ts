import { describe, expect, it } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import {
  unstable_compileToJs as compileToJs,
  unstable_compileToWasm as compileToWasm,
} from 'typegpu/cpu';
import { cpuCases, expectClose } from './utils/cpuCases.ts';

describe.each([false, true])(
  'compileToWasm (simd=%s) compared with JS and direct calls',
  (simd) => {
    cpuCases((fn) => {
      const js = compileToJs(fn);
      const wasm = compileToWasm(fn, { simd });
      return (...args) => {
        const actual = wasm(...args);
        expectClose(actual, js(...args));
        return actual;
      };
    });

    it('rounds f32 and wraps integers at intermediate operations', () => {
      const cancel = tgpu.fn([d.f32], d.f32)((x) => x + 1e-8 - x);
      const product = tgpu.fn([d.i32, d.i32], d.i32)((a, b) => std.div(a * b, 2));
      const shifted = tgpu.fn([d.u32, d.u32], d.u32)((a, b) => (a - b) >> 1);
      expect(cancel(1)).toBeCloseTo(1e-8, 12);
      expect(product(65536, 65536)).toBe(-2147483648);
      expect(shifted(1, 2)).toBe(4294967295);
      const wasm = [
        compileToWasm(cancel, { simd })(1),
        compileToWasm(product, { simd })(65536, 65536),
        compileToWasm(shifted, { simd })(1, 2),
      ];
      expect(wasm).toEqual([
        compileToJs(cancel)(1),
        compileToJs(product)(65536, 65536),
        compileToJs(shifted)(1, 2),
      ]);
      expect(wasm).toEqual([0, 0, 2147483647]);
    });

    it('keeps state per compilation and handles void calls', () => {
      const count = tgpu.privateVar(d.u32, 3);
      const bump = tgpu.fn(
        [],
        d.u32,
      )(() => {
        count.$++;
        return count.$;
      });
      const run = compileToWasm(bump, { simd });
      const js = compileToJs(bump);
      expect(() => bump()).toThrow();
      expect([run(), run(), run()]).toEqual([js(), js(), js()]);
      expect(compileToWasm(bump)()).toBe(4);
      const reset = tgpu.fn([])(() => {
        count.$ = 0;
      });
      expect(compileToWasm(reset)()).toBeUndefined();
    });

    it('runs raw WGSL roots, struct callees and builtins without direct CPU implementations', () => {
      const P = d.struct({ v: d.vec4f, bits: d.u32 });
      const raw = tgpu.fn([P], d.vec4f)`(p: P) -> vec4f {
        return p.v.wzyx + vec4f(f32(countOneBits(p.bits)));
      }`.$uses({ P });
      const outer = tgpu.fn(
        [d.f32],
        d.vec4f,
      )((x) =>
        raw(
          P({
            v: d.vec4f(
              std.trunc(-x * 3) + std.ldexp(x, 3),
              std.modf(x * 3.5).fract + std.frexp(x * 9).fract,
              std.quantizeToF16(x),
              std.determinant(d.mat3x3f(x, 2, 3, 4, 5, 6, 7, 8, 10)),
            ),
            bits: 7,
          }),
        ),
      );
      const input = P({ v: d.vec4f(1, 2, 3, 4), bits: 0xffffffff });
      expect(compileToWasm(raw, { simd })(input)).toStrictEqual(compileToJs(raw)(input));
      expectClose(compileToWasm(outer, { simd })(0.7), compileToJs(outer)(0.7));
    });
  },
);

it('casts widened half results back to TypeGPU half vector components', () => {
  const scale = tgpu.fn([d.vec2h], d.vec2h)((v) => v.mul(3));
  const input = d.vec2h(1.3, -0.7);
  const output = compileToWasm(scale)(input);
  expect(output).toStrictEqual(compileToJs(scale)(input));
  expect(output).toStrictEqual(scale(input));
});

it('matches JS for bit operations without direct CPU implementations', () => {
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
  expect(() => bits(700)).toThrow(/not implemented/);
  expect(compileToWasm(bits)(700)).toBe(compileToJs(bits)(700));
});

it('round trips padded matrices, boolean vectors and high unsigned lanes inside arrays', () => {
  const Item = d.struct({ m: d.mat3x3f, b: d.vec2b, u: d.vec2u });
  const List = d.arrayOf(Item, 1);
  const identity = tgpu.fn([List], List)((xs) => [Item(xs[0])]);
  const input = [
    Item({
      m: d.mat3x3f(1, 2, 3, 4, 5, 6, 7, 8, 9),
      b: d.vec2b(true, false),
      u: d.vec2u(0xffffffff, 0x80000000),
    }),
  ];
  const result = compileToWasm(identity)(input);
  expectClose(result, compileToJs(identity)(input));
  expect(result).toStrictEqual(input);
  expect(result[0]!.m).not.toBe(input[0]!.m);
  expect(result[0]!.m.columns[2].z).toBe(9);
});

it('accepts flat unpadded arrays and typed arrays in arrays mode', () => {
  const transpose = tgpu.fn([d.mat3x3f], d.mat3x3f)((m) => std.transpose(m));
  const m = new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const result = compileToWasm(transpose, { vectors: 'arrays' })(m);
  expect(result).toStrictEqual(compileToJs(transpose, { vectors: 'arrays' })(m));
  expect(result).toStrictEqual([1, 4, 7, 2, 5, 8, 3, 6, 9]);
});

it('reports GPU-only uses together with the functions that contain them', () => {
  const layout = tgpu.bindGroupLayout({
    tex: { texture: d.texture2d(d.f32) },
    samp: { sampler: 'filtering' },
    gain: { uniform: d.f32 },
  });
  const sample = tgpu.fn(
    [d.vec2f],
    d.vec4f,
  )((uv) => std.textureSample(layout.$.tex, layout.$.samp, uv));
  const outer = tgpu.fn([d.f32], d.f32)((x) => sample(d.vec2f(x)).x + std.dpdx(x) + layout.$.gain);
  expect(() => compileToWasm(outer)).toThrow(
    /textureSample.*sample.*tex.*samp.*dpdx.*outer.*uniform buffer 'gain'.*compileToWasm/,
  );
});

it('rejects root pointers and functions without a shell', () => {
  const increment = tgpu.fn([d.ptrFn(d.f32)])((p) => {
    p.$ += 1;
  });
  expect(() => compileToWasm(increment)).toThrow(/takes a pointer/);
  const generic = tgpu.fn((x: number) => {
    'use gpu';
    return x;
  });
  // @ts-expect-error a generic function has no concrete argument types
  expect(() => compileToWasm(generic)).toThrow(/compileToWasm needs the argument and return types/);
});

it('matches direct and JS calls for unrolled loops and bitcasts', () => {
  const bits = tgpu.fn(
    [d.f32],
    d.u32,
  )((x) => {
    let v = x;
    for (const factor of tgpu.unroll([2, 3, 4])) {
      v *= factor;
    }
    return std.bitcast(d.f32, d.u32)(v);
  });
  const result = compileToWasm(bits)(-0.25);
  expect(result).toBe(compileToJs(bits)(-0.25));
  expect(result).toBe(bits(-0.25));
});
