import { expect, it } from 'vitest';
import { d, std, tgpu, type TgpuFn } from 'typegpu';

/**
 * Compares a result of the compiled function with a result of calling the TypeGPU function
 * directly. Floats are compared with a relative tolerance, because the direct call computes in
 * doubles, while the compiled function rounds every f32 operation like the GPU does.
 */
export function expectClose(actual: unknown, expected: unknown, path = 'result'): void {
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

export function cpuCases(compile: (fn: TgpuFn) => (...args: unknown[]) => unknown) {
  function expectSameAsDirect(fn: TgpuFn, ...argSets: unknown[][]) {
    const compiled = compile(fn);
    for (const args of argSets) {
      expectClose(compiled(...args), fn(...args), `${fn}(${args.join(', ')})`);
    }
  }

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
    const compiled = compile(outer.with(scale, 3));
    expect(compiled(d.vec2f(1, 2))).toBe(15.25);
    expect(compile(outer)(d.vec2f(1, 2))).toBe(10.25);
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
}
