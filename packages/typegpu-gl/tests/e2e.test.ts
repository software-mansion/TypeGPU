import { describe, expect, it } from 'vitest';
import { d, std, tgpu, type TgpuRoot } from 'typegpu';
import { initWithGL } from '@typegpu/gl';
import { canReplay, createReplay, type Replay } from './utils/webglReplay.ts';

// Pixel checks: the WebGL root renders for real (see utils/webglReplay.ts), and what it rendered
// is compared with what the same TypeGPU functions compute on the CPU, where they can run there.

if (!canReplay) {
  console.warn('No headless Chromium found, the pixel checks in e2e.test.ts are skipped.');
}

const test = it.skipIf(!canReplay);

function setup(): { replay: Replay; root: TgpuRoot } {
  const replay = createReplay();
  return { replay, root: initWithGL({ gl: replay.gl }) };
}

/** One triangle that covers the whole target */
const fullscreen = ({ $vertexIndex: i }: { $vertexIndex: number }) => {
  'use gpu';
  const pos = [d.vec2f(-1, -1), d.vec2f(3, -1), d.vec2f(-1, 3)];
  return { $position: d.vec4f(pos[i] as d.v2f, 0, 1) };
};

function expectRun(replay: Replay) {
  expect(replay.run().errors).toEqual([]);
}

/** Components of a float target, compared with a tolerance relative to their magnitude */
function expectClose(actual: readonly number[], expected: readonly number[], tolerance = 1e-5) {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((value, i) => {
    const want = expected[i] as number;
    if (Math.abs(value - want) > tolerance * Math.max(1, Math.abs(want))) {
      expect.fail(`component ${i}: got ${actual.join(', ')}, expected ${expected.join(', ')}`);
    }
  });
}

/**
 * Runs `compute(i)` in the fragment stage for i in [0, count), one pixel each, into a float
 * target, and returns the pixels.
 */
function gpuCases(compute: (i: number) => d.v4f, count: number): number[][] {
  const { replay, root } = setup();
  const target = root.createTexture({ size: [count, 1], format: 'rgba32float' }).$usage('render');
  const pipeline = root.createRenderPipeline({
    vertex: fullscreen,
    fragment: ({ $position }) => {
      'use gpu';
      return compute(d.u32($position.x));
    },
  });
  pipeline.withColorAttachment({ view: target.createView('render') }).draw(3);
  const pixels = replay.read(target);
  expectRun(replay);
  return Array.from({ length: count }, (_, i) => pixels.at(i, 0));
}

function expectCases(
  actual: number[][],
  expected: (i: number) => readonly number[],
  tolerance = 1e-5,
) {
  actual.forEach((pixel, i) => {
    try {
      expectClose(pixel, expected(i), tolerance);
    } catch (error) {
      throw new Error(`case ${i}: ${(error as Error).message}`);
    }
  });
}

/** {@link gpuCases}, compared with `compute(i)` run on the CPU */
function differential(compute: (i: number) => d.v4f, count: number, tolerance = 1e-5) {
  expectCases(gpuCases(compute, count), (i) => [...compute(i)], tolerance);
}

describe('render targets', () => {
  test('renders a solid color to an 8-bit texture', () => {
    const { replay, root } = setup();
    const target = root.createTexture({ size: [4, 4], format: 'rgba8unorm' }).$usage('render');
    const pipeline = root.createRenderPipeline({
      vertex: fullscreen,
      fragment: () => {
        'use gpu';
        return std.mix(d.vec4f(0, 0, 0, 1), d.vec4f(1, 0.5, 0, 1), 0.5);
      },
    });
    pipeline.withColorAttachment({ view: target.createView('render') }).draw(3);
    const pixels = replay.read(target);
    expectRun(replay);
    expect(pixels.at(0, 0)).toEqual([128, 64, 0, 255]);
    expect(pixels.at(3, 3)).toEqual([128, 64, 0, 255]);
  });

  test('renders to a float texture', () => {
    const { replay, root } = setup();
    const target = root.createTexture({ size: [1, 1], format: 'rgba32float' }).$usage('render');
    const pipeline = root.createRenderPipeline({
      vertex: fullscreen,
      fragment: () => {
        'use gpu';
        return d.vec4f(-1.5, 1e6, 0.125, 3);
      },
    });
    pipeline.withColorAttachment({ view: target.createView('render') }).draw(3);
    const pixels = replay.read(target);
    expectRun(replay);
    expect(pixels.at(0, 0)).toEqual([-1.5, 1e6, 0.125, 3]);
  });

  test("passes the fragment's position top-down, like WebGPU", () => {
    const { replay, root } = setup();
    const target = root.createTexture({ size: [4, 2], format: 'rgba32float' }).$usage('render');
    const pipeline = root.createRenderPipeline({
      vertex: fullscreen,
      fragment: ({ $position }) => {
        'use gpu';
        return d.vec4f($position.xy, 0, 1);
      },
    });
    pipeline.withColorAttachment({ view: target.createView('render') }).draw(3);
    const pixels = replay.read(target);
    expectRun(replay);
    for (const [x, y] of [[0, 0], [3, 0], [0, 1], [2, 1]] as const) {
      expect(pixels.at(x, y)).toEqual([x + 0.5, y + 0.5, 0, 1]);
    }
  });

  test('presents to a canvas the right way up', () => {
    const { replay, root } = setup();
    const canvas = replay.createCanvas(2, 2);
    const context = root.configureContext({ canvas });
    // Only the top half of clip space (y > 0) is covered
    const pipeline = root.createRenderPipeline({
      vertex: ({ $vertexIndex: i }) => {
        'use gpu';
        const pos = [d.vec2f(-1, 0), d.vec2f(3, 0), d.vec2f(-1, 2)];
        return { $position: d.vec4f(pos[i] as d.v2f, 0, 1) };
      },
      fragment: () => {
        'use gpu';
        return d.vec4f(1, 0, 0, 1);
      },
    });
    pipeline
      .withColorAttachment({ view: context, clearValue: [0, 0, 1, 1] })
      .draw(3);
    const pixels = replay.read(canvas);
    expectRun(replay);
    expect(pixels.at(0, 0)).toEqual([255, 0, 0, 255]);
    expect(pixels.at(1, 1)).toEqual([0, 0, 255, 255]);
  });

  test('writes several color targets at once', () => {
    const { replay, root } = setup();
    const albedo = root.createTexture({ size: [2, 2], format: 'rgba8unorm' }).$usage('render');
    const normal = root.createTexture({ size: [2, 2], format: 'rgba32float' }).$usage('render');
    const extra = root.createTexture({ size: [2, 2], format: 'rgba8unorm' }).$usage('render');
    const fragment = tgpu.fragmentFn({
      in: { position: d.builtin.position },
      out: { albedo: d.vec4f, normal: d.location(2, d.vec4f), extra: d.location(1, d.vec4f) },
    })(({ position }) => {
      'use gpu';
      return {
        albedo: d.vec4f(1, 0, 0, 1),
        normal: d.vec4f(position.xy, -1, 0.25),
        extra: d.vec4f(0, 0, 1, 1),
      };
    });
    const pipeline = root.createRenderPipeline({ vertex: fullscreen, fragment });
    pipeline
      .withColorAttachment({
        albedo: { view: albedo.createView('render') },
        normal: { view: normal },
        extra: { view: extra, clearValue: [0, 1, 0, 1] },
      })
      .draw(3);
    const pixels = [replay.read(albedo), replay.read(normal), replay.read(extra)];
    expectRun(replay);
    expect(pixels[0]?.at(1, 0)).toEqual([255, 0, 0, 255]);
    expect(pixels[1]?.at(1, 0)).toEqual([1.5, 0.5, -1, 0.25]);
    expect(pixels[2]?.at(0, 1)).toEqual([0, 0, 255, 255]);
  });

  test('tests and writes depth, including frag_depth', () => {
    const { replay, root } = setup();
    const color = root.createTexture({ size: [4, 1], format: 'rgba8unorm' }).$usage('render');
    const depth = root.createTexture({ size: [4, 1], format: 'depth24plus' }).$usage('render');

    // The depth increases from left to right: 0.125, 0.375, 0.625, 0.875
    const ramp = root.createRenderPipeline({
      vertex: fullscreen,
      fragment: ({ $position }) => {
        'use gpu';
        return { color: d.vec4f(1, 0, 0, 1), $fragDepth: $position.x / 4 };
      },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'always' },
    });
    // A plane at depth 0.5 only shows where the ramp is further away
    const plane = root.createRenderPipeline({
      vertex: ({ $vertexIndex: i }) => {
        'use gpu';
        const pos = [d.vec2f(-1, -1), d.vec2f(3, -1), d.vec2f(-1, 3)];
        return { $position: d.vec4f(pos[i] as d.v2f, 0.5, 1) };
      },
      fragment: () => {
        'use gpu';
        return d.vec4f(0, 1, 0, 1);
      },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less' },
    });

    ramp
      .withColorAttachment({ color: { view: color } })
      .withDepthStencilAttachment({ view: depth, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' })
      .draw(3);
    plane
      .withColorAttachment({ view: color, loadOp: 'load' })
      .withDepthStencilAttachment({ view: depth, depthLoadOp: 'load', depthStoreOp: 'store' })
      .draw(3);
    const pixels = replay.read(color);
    expectRun(replay);
    expect([0, 1, 2, 3].map((x) => pixels.at(x, 0))).toEqual([
      [255, 0, 0, 255],
      [255, 0, 0, 255],
      [0, 255, 0, 255],
      [0, 255, 0, 255],
    ]);
  });
});


// ---------------------------------------------------------------------------------------------
// WGSL semantics, for the builtins TypeGPU can't run on the CPU yet
// ---------------------------------------------------------------------------------------------

const u32 = (x: number) => x >>> 0;
const i32 = (x: number) => x | 0;
const countOneBits = (x: number) => [...u32(x).toString(2)].filter((b) => b === '1').length;
const reverseBits = (x: number) => u32(Number.parseInt([...u32(x).toString(2).padStart(32, '0')].toReversed().join(''), 2));
const countLeadingZeros = (x: number) => Math.clz32(x);
const countTrailingZeros = (x: number) => (u32(x) === 0 ? 32 : 31 - Math.clz32(u32(x) & -u32(x)));
const firstLeadingBitU = (x: number) => (u32(x) === 0 ? -1 : 31 - Math.clz32(x));
const firstLeadingBitI = (x: number) => {
  const v = i32(x) < 0 ? ~i32(x) : i32(x);
  return v === 0 ? -1 : 31 - Math.clz32(v);
};
const firstTrailingBit = (x: number) => (u32(x) === 0 ? -1 : countTrailingZeros(x));
function extractBitsU(e: number, offset: number, count: number) {
  const o = Math.min(offset, 32);
  const c = Math.min(count, 32 - o);
  return c === 0 ? 0 : u32(Number((BigInt(u32(e)) >> BigInt(o)) & ((1n << BigInt(c)) - 1n)));
}
function extractBitsI(e: number, offset: number, count: number) {
  const o = Math.min(offset, 32);
  const c = Math.min(count, 32 - o);
  if (c === 0) return 0;
  const field = extractBitsU(e, o, c);
  return c < 32 && field >= 2 ** (c - 1) ? field - 2 ** c : i32(field);
}
function insertBits(e: number, newbits: number, offset: number, count: number) {
  const o = Math.min(offset, 32);
  const c = Math.min(count, 32 - o);
  const mask = Number(((1n << BigInt(c)) - 1n) << BigInt(o)) >>> 0;
  return u32((u32(e) & ~mask) | ((u32(newbits) << o) & mask));
}
/** A u32 as two exact floats, the high and the low 16 bits */
const halves = (x: number) => [Math.floor(u32(x) / 65536), u32(x) % 65536];

describe('features the old fallback could not do', () => {
  test('d.ref arguments become inout parameters', () => {
    const accumulate = tgpu.fn([d.ptrFn(d.vec4f), d.vec4f])((acc, value) => {
      'use gpu';
      acc.$ = acc.$ * 0.5 + value;
    });
    const Particle = d.struct({ pos: d.vec4f, mass: d.f32 });
    const compute = (i: number) => {
      'use gpu';
      const acc = d.ref(d.vec4f(d.f32(i), 1, 2, 3));
      accumulate(acc, d.vec4f(1, 2, 3, 4));
      accumulate(acc, d.vec4f(d.f32(i)));
      // A reference to a member of a local struct
      const particle = Particle({ pos: d.vec4f(1), mass: 2 });
      accumulate(d.ref(particle.pos), acc.$);
      return particle.pos + d.vec4f(particle.mass);
    };
    differential(compute, 4);
  });

  test('arrays as arguments and return values, and arrays of arrays', () => {
    const Weights = d.arrayOf(d.f32, 4);
    const Grid = d.arrayOf(d.arrayOf(d.f32, 3), 2);
    const normalize = tgpu.fn([Weights], Weights)((weights) => {
      'use gpu';
      const result = Weights();
      let sum = d.f32(0);
      for (const w of weights) {
        sum += w;
      }
      for (let i = 0; i < 4; i++) {
        result[i] = (weights[i] as number) / sum;
      }
      return result;
    });
    const transposeSum = tgpu.fn([Grid], d.arrayOf(d.f32, 3))((grid) => {
      'use gpu';
      const sums = d.arrayOf(d.f32, 3)();
      for (let row = 0; row < 2; row++) {
        for (let col = 0; col < 3; col++) {
          sums[col] = (sums[col] as number) + ((grid[row] as number[])[col] as number) * d.f32(row + 1);
        }
      }
      return sums;
    });
    const compute = (i: number) => {
      'use gpu';
      const w = normalize(Weights([1, 2, 3, d.f32(i) + 1]));
      const grid = Grid([
        [1, 2, d.f32(i)],
        [4, 5, 6],
      ]);
      grid[1] = [d.f32(i), 0, 1];
      const sums = transposeSum(grid);
      return d.vec4f((w[0] as number) + (w[3] as number), sums[0] as number, sums[1] as number, sums[2] as number);
    };
    differential(compute, 4);
  });

  test('boolean vectors and select', () => {
    const compute = (i: number) => {
      'use gpu';
      const a = d.vec4i(d.i32(i), 1, 2, 3);
      const b = d.vec4i(2);
      const lt = std.lt(a, b);
      const eq = std.eq(a, b);
      const ge = std.not(lt);
      const picked = std.select(a, b * 10, std.or(lt, eq));
      const unsigned = std.select(d.vec2u(1, 2), d.vec2u(30, 40), d.vec2b(i > 1, i === 3));
      const floats = std.select(d.vec4f(0.25), d.vec4f(0.75), std.ge(d.vec4f(a), d.vec4f(1.5)));
      const scalar = std.select(d.f32(10), d.f32(20), i > 1);
      const flags = d.f32(std.any(eq)) + 2 * d.f32(std.all(ge)) + 4 * d.f32(std.allEq(a, d.vec4i(0, 1, 2, 3)));
      return d.vec4f(
        d.f32(picked.x + picked.y * 2 + picked.z * 3 + picked.w * 4),
        d.f32(unsigned.x + unsigned.y * 100),
        floats.x + floats.y * 2 + floats.w * 4 + scalar,
        flags,
      );
    };
    differential(compute, 4);
  });

  const bitInputs = [0, 1, 0x80000000, 0xdeadbeef, 0x00f0f0f0, 12345678, 0xffffffff, 0x7fffffff];

  test('bit builtins (countOneBits, reverseBits, leading/trailing bits)', () => {
    const inputs = bitInputs;
    const compute = (i: number) => {
      'use gpu';
      const values = [
        d.u32(0), d.u32(1), d.u32(0x80000000), d.u32(0xdeadbeef),
        d.u32(0x00f0f0f0), d.u32(12345678), d.u32(0xffffffff), d.u32(0x7fffffff),
      ];
      const x = values[i % 8] as number;
      const op = d.u32(i / 8);
      let a = d.u32(0);
      let b = d.u32(0);
      if (op === 0) {
        a = std.countOneBits(x);
        b = std.reverseBits(x);
      } else if (op === 1) {
        a = std.countLeadingZeros(x);
        b = std.countTrailingZeros(x);
      } else if (op === 2) {
        a = std.firstLeadingBit(x);
        b = d.u32(std.firstLeadingBit(d.i32(x)));
      } else {
        a = std.firstTrailingBit(x);
        // Vectors go through the same helpers component-wise
        const v = std.countOneBits(d.vec2u(x, ~x));
        b = v.x * 100 + v.y;
      }
      return d.vec4f(d.f32(a >>> 16), d.f32(a & 0xffff), d.f32(b >>> 16), d.f32(b & 0xffff));
    };
    const expected = (i: number) => {
      const x = inputs[i % 8] as number;
      const op = Math.floor(i / 8);
      const [a, b] =
        op === 0
          ? [countOneBits(x), reverseBits(x)]
          : op === 1
            ? [countLeadingZeros(x), countTrailingZeros(x)]
            : op === 2
              ? [firstLeadingBitU(x), firstLeadingBitI(x)]
              : [firstTrailingBit(x), countOneBits(x) * 100 + countOneBits(~x)];
      return [...halves(a as number), ...halves(b as number)];
    };
    expectCases(gpuCases(compute, 32), expected, 0);
  });

  test('extractBits and insertBits', () => {
    const inputs = bitInputs;
    const fields = [[0, 8], [4, 8], [28, 4], [31, 1], [0, 32], [16, 20], [32, 0], [8, 0]] as const;
    const compute = (i: number) => {
      'use gpu';
      const values = [
        d.u32(0), d.u32(1), d.u32(0x80000000), d.u32(0xdeadbeef),
        d.u32(0x00f0f0f0), d.u32(12345678), d.u32(0xffffffff), d.u32(0x7fffffff),
      ];
      const offsets = [d.u32(0), 4, 28, 31, 0, 16, 32, 8];
      const counts = [d.u32(8), 8, 4, 1, 32, 20, 0, 0];
      const x = values[i % 8] as number;
      const field = d.u32(i / 8) % 8;
      const offset = offsets[field] as number;
      const count = counts[field] as number;
      const unsigned = std.extractBits(x, offset, count);
      const signed = d.u32(std.extractBits(d.i32(x), offset, count));
      const inserted = std.insertBits(x, d.u32(0x5a5a5a5a), offset, count);
      // The first half of the cases checks extractBits, the second insertBits
      const a = std.select(unsigned, inserted, i >= 64);
      const b = std.select(signed, inserted, i >= 64);
      return d.vec4f(d.f32(a >>> 16), d.f32(a & 0xffff), d.f32(b >>> 16), d.f32(b & 0xffff));
    };
    const expected = (i: number) => {
      const x = inputs[i % 8] as number;
      const [offset, count] = fields[Math.floor(i / 8) % 8] as readonly [number, number];
      if (i >= 64) {
        const inserted = insertBits(x, 0x5a5a5a5a, offset, count);
        return [...halves(inserted), ...halves(inserted)];
      }
      return [...halves(extractBitsU(x, offset, count)), ...halves(extractBitsI(x, offset, count))];
    };
    expectCases(gpuCases(compute, 128), expected, 0);
  });

  test('packing and unpacking', () => {
    const compute = (i: number) => {
      'use gpu';
      const values = [
        d.vec4f(0, 0.25, 0.5, 1), d.vec4f(-1, -0.5, 0.5, 1), d.vec4f(2, -2, 0.1, 0.8),
        d.vec4f(0.31, 0.62, 0.01, 0.97),
      ];
      // Away from x.5 after scaling: the CPU rounds in double precision, the GPU in single
      const v = values[i % 4] as d.v4f;
      const op = d.u32(i / 4);
      let packed = d.u32(0);
      let unpacked = d.vec4f();
      if (op === 0) {
        packed = std.pack4x8unorm(v);
        unpacked = std.unpack4x8unorm(packed);
      } else if (op === 1) {
        packed = std.pack4x8snorm(v);
        unpacked = std.unpack4x8snorm(packed);
      } else if (op === 2) {
        packed = std.pack2x16unorm(v.xy);
        unpacked = d.vec4f(std.unpack2x16unorm(packed), std.unpack2x16snorm(std.pack2x16snorm(v.zw)));
      } else {
        packed = std.pack4xI8(d.vec4i(v * 100));
        unpacked = d.vec4f(std.unpack4xI8(packed)) + d.vec4f(std.unpack4xU8(std.pack4xU8Clamp(d.vec4u(std.abs(v) * 200))));
      }
      return d.vec4f(d.f32(packed % 65536), unpacked.x, unpacked.y, unpacked.z + unpacked.w * 1000);
    };
    differential(compute, 16, 1e-6);
  });

  test('modf and frexp', () => {
    const inputs = [0, 1.5, -2.75, 0.001, 1e10, 3, 0.5, -1024.25, 1e-30, 7.0e30];
    const compute = (i: number) => {
      'use gpu';
      const values = [d.f32(0), 1.5, -2.75, 0.001, 1e10, 3, 0.5, -1024.25, 1e-30, 7.0e30];
      const x = values[i] as number;
      const parts = std.modf(x);
      const exp = std.frexp(x);
      const vec = std.frexp(d.vec2f(x, x * 2));
      return d.vec4f(parts.fract, parts.whole, exp.fract, d.f32(exp.exp) + d.f32(vec.exp.y - vec.exp.x) * 1000);
    };
    const expected = (i: number) => {
      const x = Math.fround(inputs[i] as number);
      const whole = Math.trunc(x);
      const e = x === 0 ? 0 : Math.floor(Math.log2(Math.abs(x))) + 1;
      // log2 is the exponent up to rounding, frexp's fraction is in [0.5, 1)
      let exp = e;
      let fract = x / 2 ** exp;
      if (Math.abs(fract) >= 1) [fract, exp] = [fract / 2, exp + 1];
      if (x !== 0 && Math.abs(fract) < 0.5) [fract, exp] = [fract * 2, exp - 1];
      return [x - whole, whole, x === 0 ? 0 : fract, exp + (x === 0 ? 0 : 1) * 1000];
    };
    expectCases(gpuCases(compute, inputs.length), expected, 1e-6);
  });
});
