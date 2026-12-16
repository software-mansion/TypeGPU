import { describe, expect, it } from 'vitest';
import { d, std, tgpu, unstable_compileToJs as compileToJs } from 'typegpu';

/**
 * Compares a result of the compiled function with a result of calling the TypeGPU function
 * directly. Floats are compared with a relative tolerance, because the direct call computes in
 * doubles, while the compiled function rounds every f32 operation like the GPU does.
 */
function expectClose(actual: unknown, expected: unknown, path = 'result'): void {
  if (typeof expected === 'number') {
    expect(typeof actual, path).toBe('number');
    const tolerance = 1e-5 * Math.max(1, Math.abs(expected));
    expect(Math.abs((actual as number) - expected), path).toBeLessThanOrEqual(tolerance);
    return;
  }
  if (Array.isArray(expected) || (typeof expected === 'object' && expected !== null)) {
    // Vectors and matrices have to come back as the same TypeGPU class
    expect((actual as object)?.constructor, path).toBe(expected.constructor);
    const lanes = 'columns' in expected ? (expected.columns as unknown[]) : expected;
    const actualLanes =
      'columns' in (actual as object) ? (actual as { columns: unknown[] }).columns : actual;
    for (const key of Object.keys(lanes)) {
      expectClose(
        (actualLanes as Record<string, unknown>)[key],
        (lanes as Record<string, unknown>)[key],
        `${path}.${key}`,
      );
    }
    expect(Object.keys(actualLanes as object), path).toStrictEqual(Object.keys(lanes));
    return;
  }
  expect(actual, path).toBe(expected);
}

// oxlint-disable-next-line typescript/no-explicit-any -- any TypeGPU function
function expectSameAsDirect(fn: any, ...argSets: unknown[][]) {
  const compiled = compileToJs(fn) as (...args: unknown[]) => unknown;
  for (const args of argSets) {
    expectClose(compiled(...args), fn(...args), `${fn}(${args.join(', ')})`);
  }
}

describe('compileToJs, compared with calling the function directly', () => {
  it('runs scalar f32 arithmetic', () => {
    const poly = tgpu.fn([d.f32, d.f32], d.f32)((x, y) => x * x * 3 - y / 2 + 1);
    expectSameAsDirect(poly, [1, 2], [0.5, -3], [1e10, 1e-10]);
  });

  it('runs i32 and u32 arithmetic that stays in range', () => {
    const ints = tgpu.fn([d.i32, d.i32], d.i32)((a, b) => (a * b + a - b) % 7);
    const uints = tgpu.fn([d.u32, d.u32], d.u32)((a, b) => (a * 3 + b) % 5);
    expectSameAsDirect(ints, [3, 4], [-13, 5], [100, -7]);
    expectSameAsDirect(uints, [3, 4], [1000, 999]);
  });

  it('divides integers like WGSL, including the operators TypeGPU maps to float division', () => {
    // TypeGPU emits `i32(f32(a) / f32(b))` for `/` between integers
    const slash = tgpu.fn([d.i32, d.i32], d.i32)((a, b) => d.i32(a / b));
    const truncating = tgpu.fn([d.i32, d.i32], d.i32)((a, b) => std.div(a, b));
    const remainder = tgpu.fn([d.i32, d.i32], d.i32)((a, b) => std.mod(a, b));
    const uRemainder = tgpu.fn([d.u32, d.u32], d.u32)((a, b) => a % b);
    expectSameAsDirect(slash, [7, 2], [-7, 2], [1, 3]);
    expectSameAsDirect(truncating, [7, 2], [-7, 2], [7, -2]);
    expectSameAsDirect(remainder, [7, 3], [-7, 3], [7, -3]);
    expectSameAsDirect(uRemainder, [7, 3], [4000000000, 7]);
  });

  it('runs bit operations', () => {
    const bits = tgpu.fn([d.u32, d.u32], d.u32)((a, b) => ((a & b) | (a ^ 7)) << 2);
    const shifts = tgpu.fn([d.i32], d.i32)((a) => (a >> 1) + (a << 3));
    expectSameAsDirect(bits, [12, 10], [255, 1]);
    expectSameAsDirect(shifts, [12], [-12]);
  });

  it('runs vector arithmetic and swizzles', () => {
    const shade = tgpu.fn(
      [d.vec3f, d.vec3f],
      d.vec4f,
    )((n, l) => {
      const diffuse = std.max(std.dot(std.normalize(n), std.normalize(l)), 0);
      const color = d.vec3f(1, 0.5, 0.25).mul(diffuse).add(l.zyx.mul(0.1));
      return d.vec4f(color.bgr, 1);
    });
    expectSameAsDirect(
      shade,
      [d.vec3f(0, 1, 0), d.vec3f(1, 1, 0)],
      [d.vec3f(0.3, -0.2, 0.9), d.vec3f(0, 0, 1)],
    );
  });

  it('assigns to swizzles and components', () => {
    const shuffle = tgpu.fn(
      [d.vec4f],
      d.vec4f,
    )((v) => {
      const r = d.vec4f(v);
      r.xy = r.yx;
      r.z += r.w;
      r.w = r.x * 2;
      return r;
    });
    expectSameAsDirect(shuffle, [d.vec4f(1, 2, 3, 4)]);
  });

  it('runs integer and boolean vectors', () => {
    const ints = tgpu.fn([d.vec3i, d.vec3u], d.vec3i)((a, b) => a.mul(2).add(d.vec3i(b)));
    const bools = tgpu.fn(
      [d.vec3f],
      d.vec2b,
    )((v) => d.vec2b(std.all(std.lt(v, d.vec3f(5))), std.any(std.eq(v, d.vec3f(1)))));
    expectSameAsDirect(ints, [d.vec3i(1, -2, 3), d.vec3u(4, 5, 6)]);
    expectSameAsDirect(bools, [d.vec3f(1, 2, 3)], [d.vec3f(6, 2, 3)]);
  });

  it('runs matrices', () => {
    const transform = tgpu.fn([d.mat4x4f, d.vec4f], d.vec4f)((m, v) => m.mul(v));
    const mat3 = tgpu.fn(
      [d.mat3x3f, d.vec3f],
      d.vec3f,
    )((m, v) => std.transpose(m).mul(v).add(m.columns[1]));
    const compose = tgpu.fn([d.mat2x2f, d.mat2x2f], d.mat2x2f)((a, b) => a.mul(b));
    const mat3Out = tgpu.fn([d.mat3x3f], d.mat3x3f)((m) => std.transpose(m));
    const m4 = d.mat4x4f(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16);
    const m3 = d.mat3x3f(1, 2, 3, 4, 5, 6, 7, 8, 9);
    expectSameAsDirect(transform, [m4, d.vec4f(1, 0, -1, 2)]);
    expectSameAsDirect(mat3, [m3, d.vec3f(1, 0, 0)], [m3, d.vec3f(0.5, 2, -1)]);
    expectSameAsDirect(compose, [d.mat2x2f(1, 2, 3, 4), d.mat2x2f(0, 1, 1, 0)]);
    expectSameAsDirect(mat3Out, [m3]);
  });

  it('runs if/else, ternaries and switch', () => {
    const classify = tgpu.fn(
      [d.f32],
      d.i32,
    )((x) => {
      if (x < 0) {
        return -1;
      } else if (x === 0) {
        return 0;
      }
      return x > 10 ? 2 : 1;
    });
    const pick = tgpu.fn(
      [d.i32],
      d.f32,
    )((x) => {
      let r = d.f32(0);
      switch (x) {
        case 1: {
          r = 10;
          break;
        }
        case 2:
        case 3: {
          r = 20;
          break;
        }
        default: {
          r = -1;
        }
      }
      return r;
    });
    expectSameAsDirect(classify, [-3], [0], [5], [50]);
    expectSameAsDirect(pick, [1], [2], [3], [4]);
  });

  it('runs loops with break and continue', () => {
    const oddSum = tgpu.fn(
      [d.u32],
      d.u32,
    )((n) => {
      let acc = d.u32(0);
      for (let i = d.u32(0); i < n; i++) {
        if (i % 2 === 0) {
          continue;
        }
        acc += i;
      }
      return acc;
    });
    const collatz = tgpu.fn(
      [d.u32],
      d.u32,
    )((start) => {
      let n = start;
      let steps = d.u32(0);
      while (n !== 1) {
        n = n % 2 === 0 ? n / 2 : 3 * n + 1;
        steps++;
        if (steps > 1000) {
          break;
        }
      }
      return steps;
    });
    expectSameAsDirect(oddSum, [0], [10], [101]);
    expectSameAsDirect(collatz, [1], [6], [27]);
  });

  it('passes structs in and out, including nested structs and array members', () => {
    const Inner = d.struct({ v: d.vec2f, flag: d.bool });
    const Outer = d.struct({ inner: Inner, weights: d.arrayOf(d.f32, 3), id: d.u32 });
    const step = tgpu.fn(
      [Outer, d.f32],
      Outer,
    )((o, dt) =>
      Outer({
        inner: Inner({ v: o.inner.v.mul(dt), flag: !o.inner.flag }),
        weights: [o.weights[2]!, o.weights[1]!, o.weights[0]!],
        id: o.id + 1,
      }),
    );
    expectSameAsDirect(step, [
      Outer({ inner: Inner({ v: d.vec2f(1, 2), flag: true }), weights: [1, 2, 3], id: 7 }),
      0.5,
    ]);
  });

  it('runs local arrays, dynamic indexing and for...of', () => {
    const sum = tgpu.fn(
      [d.i32],
      d.f32,
    )((k) => {
      const values = [d.f32(1), 2, 3, 4];
      let s = d.f32(0);
      for (const x of values) {
        s += x;
      }
      return s * values[k]!;
    });
    const fill = tgpu.fn(
      [d.f32],
      d.arrayOf(d.vec2f, 3),
    )((x) => {
      const out = [d.vec2f(), d.vec2f(), d.vec2f()];
      for (let i = 0; i < 3; i++) {
        out[i] = d.vec2f(x * i, -x);
      }
      return out;
    });
    expectSameAsDirect(sum, [0], [3]);
    expectSameAsDirect(fill, [2]);
  });

  it('runs nested calls of tgpu.fn and shell-less functions, with constants and slots', () => {
    const scale = tgpu.slot(2);
    const offset = tgpu.const(d.f32, 0.25);
    const square = (x: number) => {
      'use gpu';
      return x * x;
    };
    const lengthSq = tgpu.fn([d.vec2f], d.f32)((v) => square(v.x) + square(v.y));
    const outer = tgpu.fn([d.vec2f], d.f32)((v) => lengthSq(v) * scale.$ + offset.$);
    const compiled = compileToJs(outer.with(scale, 3));
    expect(compiled(d.vec2f(1, 2))).toBe(15.25);
    expect(compileToJs(outer)(d.vec2f(1, 2))).toBe(10.25);
  });

  it('runs functions that take pointers, called from the compiled function', () => {
    const bump = (v: d.ref<d.v3f>) => {
      'use gpu';
      v.$.x += 1;
      v.$.z *= 2;
    };
    const twice = tgpu.fn(
      [d.vec3f],
      d.vec3f,
    )((a) => {
      const v = d.ref(d.vec3f(a));
      bump(v);
      bump(v);
      return v.$;
    });
    expectSameAsDirect(twice, [d.vec3f(1, 2, 3)]);
  });

  it('runs std math', () => {
    const math = tgpu.fn(
      [d.f32],
      d.f32,
    )(
      (x) =>
        std.clamp(std.sin(x) * std.exp(x), 0, 1) +
        std.fract(x * 3.7) +
        std.mix(1, 2, std.smoothstep(0, 1, x)) +
        std.pow(std.abs(x), 1.5) +
        std.atan2(x, 2) +
        std.sqrt(std.abs(x) + 1) +
        std.floor(x * 4) +
        std.sign(x) +
        std.step(0.5, x) +
        std.min(x, 0.2) +
        std.max(x, 0.3),
    );
    const vectorMath = tgpu.fn(
      [d.vec3f, d.vec3f],
      d.vec3f,
    )((a, b) =>
      std.reflect(std.normalize(a), std.normalize(b)).add(std.cross(a, b)).mul(std.distance(a, b)),
    );
    expectSameAsDirect(math, [0.3], [-1.7], [0.9]);
    expectSameAsDirect(vectorMath, [d.vec3f(1, 2, 3), d.vec3f(0, 1, 0)]);
  });

  it('runs half-precision vectors', () => {
    const half = tgpu.fn([d.vec2h], d.vec2h)((v) => v.mul(3));
    expectSameAsDirect(half, [d.vec2h(1.1, 2)]);
  });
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
