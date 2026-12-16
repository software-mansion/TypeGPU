import { describe, expect, it } from 'vitest';
import { d, std, tgpu, type TgpuRoot } from 'typegpu';
import { initWithGL } from '@typegpu/gl';
import { canReplay, createReplay, type Replay } from './utils/webglReplay.ts';

// Pixel checks: the WebGL root renders for real (see utils/webglReplay.ts), and what it rendered
// is compared with what the same TypeGPU functions compute on the CPU, where they can run there.

if (!canReplay) {
  // Not through console.warn, which vitest doesn't show for a file whose tests are all skipped
  process.stderr.write(
    'WARNING: No headless Chromium found (see tests/utils/glslCompiler.ts), the pixel checks in e2e.test.ts are skipped.\n',
  );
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
      throw new Error(`case ${i}: ${(error as Error).message}`, { cause: error });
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
    for (const [x, y] of [
      [0, 0],
      [3, 0],
      [0, 1],
      [2, 1],
    ] as const) {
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
    pipeline.withColorAttachment({ view: context, clearValue: [0, 0, 1, 1] }).draw(3);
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

  test('draws to a canvas and a texture at once, with a gap between locations and a depth test', () => {
    const { replay, root } = setup();
    const canvas = replay.createCanvas(2, 2);
    const context = root.configureContext({ canvas });
    const mask = root.createTexture({ size: [2, 2], format: 'r8unorm' }).$usage('render');
    const depth = root.createTexture({ size: [2, 2], format: 'depth32float' }).$usage('render');
    const fragment = tgpu.fragmentFn({
      in: { position: d.builtin.position },
      out: { color: d.vec4f, mask: d.location(2, d.vec4f) },
    })(({ position }) => {
      'use gpu';
      return {
        color: d.vec4f(position.x / 2, position.y / 2, position.z, 1),
        mask: d.vec4f(0.5, 0, 0, 0),
      };
    });
    // Two triangles: the near one (z = 0.25) covers the top, the far one (z = 0.75), drawn after
    // it, everything
    const pipeline = root.createRenderPipeline({
      vertex: ({ $vertexIndex: v }) => {
        'use gpu';
        const pos = [
          d.vec3f(-1, 0, 0.25),
          d.vec3f(3, 0, 0.25),
          d.vec3f(-1, 2, 0.25),
          d.vec3f(-1, -1, 0.75),
          d.vec3f(3, -1, 0.75),
          d.vec3f(-1, 3, 0.75),
        ];
        return { $position: d.vec4f(pos[v] as d.v3f, 1) };
      },
      fragment,
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
    });
    pipeline
      .withColorAttachment({ color: { view: context }, mask: { view: mask } })
      .withDepthStencilAttachment({
        view: depth,
        depthClearValue: 1,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      })
      .draw(6);
    const pixels = [replay.read(canvas), replay.read(mask)];
    expectRun(replay);
    expect(pixels[0]?.at(0, 0)).toEqual([64, 64, 64, 255]);
    expect(pixels[0]?.at(1, 1)).toEqual([191, 191, 191, 255]);
    expect(pixels[1]?.at(1, 0)).toEqual([128, 0, 0, 255]);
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
      .withDepthStencilAttachment({
        view: depth,
        depthClearValue: 1,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      })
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
const countOneBits = (x: number) =>
  u32(x)
    .toString(2)
    .split('')
    .filter((b) => b === '1').length;
const reverseBits = (x: number) =>
  u32(Number.parseInt(u32(x).toString(2).padStart(32, '0').split('').toReversed().join(''), 2));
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
const halves = (x: number) => [u32(x) >>> 16, u32(x) & 0xffff];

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
    const normalize = tgpu.fn(
      [Weights],
      Weights,
    )((weights) => {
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
    const transposeSum = tgpu.fn(
      [Grid],
      d.arrayOf(d.f32, 3),
    )((grid) => {
      'use gpu';
      const sums = d.arrayOf(d.f32, 3)();
      for (let row = 0; row < 2; row++) {
        for (let col = 0; col < 3; col++) {
          sums[col] =
            (sums[col] as number) + ((grid[row] as number[])[col] as number) * d.f32(row + 1);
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
      return d.vec4f(
        (w[0] as number) + (w[3] as number),
        sums[0] as number,
        sums[1] as number,
        sums[2] as number,
      );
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
      const flags =
        d.f32(std.any(eq)) + 2 * d.f32(std.all(ge)) + 4 * d.f32(std.allEq(a, d.vec4i(0, 1, 2, 3)));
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
        d.u32(0),
        d.u32(1),
        d.u32(0x80000000),
        d.u32(0xdeadbeef),
        d.u32(0x00f0f0f0),
        d.u32(12345678),
        d.u32(0xffffffff),
        d.u32(0x7fffffff),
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
      return [...halves(a), ...halves(b)];
    };
    expectCases(gpuCases(compute, 32), expected, 0);
  });

  test('extractBits and insertBits', () => {
    const inputs = bitInputs;
    const fields = [
      [0, 8],
      [4, 8],
      [28, 4],
      [31, 1],
      [0, 32],
      [16, 20],
      [32, 0],
      [8, 0],
    ] as const;
    const compute = (i: number) => {
      'use gpu';
      const values = [
        d.u32(0),
        d.u32(1),
        d.u32(0x80000000),
        d.u32(0xdeadbeef),
        d.u32(0x00f0f0f0),
        d.u32(12345678),
        d.u32(0xffffffff),
        d.u32(0x7fffffff),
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
        d.vec4f(0, 0.25, 0.5, 1),
        d.vec4f(-1, -0.5, 0.5, 1),
        d.vec4f(2, -2, 0.1, 0.8),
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
        unpacked = d.vec4f(
          std.unpack2x16unorm(packed),
          std.unpack2x16snorm(std.pack2x16snorm(v.zw)),
        );
      } else {
        packed = std.pack4xI8(d.vec4i(v * 100));
        unpacked =
          d.vec4f(std.unpack4xI8(packed)) +
          d.vec4f(std.unpack4xU8(std.pack4xU8Clamp(d.vec4u(std.abs(v) * 200))));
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
      return d.vec4f(
        parts.fract,
        parts.whole,
        exp.fract,
        d.f32(exp.exp) + d.f32(vec.exp.y - vec.exp.x) * 1000,
      );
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

describe('WGSL semantics GLSL leaves undefined or spells differently', () => {
  test('integer remainder, division and shifts', () => {
    // WGSL defines what GLSL ES 3.00 leaves undefined: negative remainders truncate, division by
    // zero gives the dividend (remainder 0), and shift amounts are taken modulo 32
    const intOps = tgpu.fn([d.i32, d.i32, d.u32], d.vec4f)`(a: i32, b: i32, s: u32) -> vec4f {
      let q = a / b;
      let r = a % b;
      let left = u32(a) << s;
      let right = a >> s;
      return vec4f(f32(q), f32(r), f32(left & 0xffffu), f32(right));
    }`;
    const cases = [
      [7, 2, 1],
      [-7, 2, 3],
      [7, -2, 31],
      [-7, -2, 32],
      [5, 0, 33],
      [-5, 0, 36],
      [-2147483648, -1, 0],
      [123456, 7, 40],
    ] as const;
    const compute = (i: number) => {
      'use gpu';
      const as = [d.i32(7), -7, 7, -7, 5, -5, -2147483648, 123456];
      const bs = [d.i32(2), 2, -2, -2, 0, 0, -1, 7];
      const ss = [d.u32(1), 3, 31, 32, 33, 36, 0, 40];
      return intOps(as[i] as number, bs[i] as number, ss[i] as number);
    };
    const expected = (i: number) => {
      const [a, b, s] = cases[i] as readonly [number, number, number];
      const overflow = a === -2147483648 && b === -1;
      const q = b === 0 ? a : overflow ? a : Math.trunc(a / b);
      const r = b === 0 || overflow ? 0 : a % b;
      return [q, r, u32(a << (s % 32)) & 0xffff, a >> (s % 32)];
    };
    expectCases(gpuCases(compute, cases.length), expected, 0);
  });

  test('float remainder truncates, like WGSL', () => {
    const compute = (i: number) => {
      'use gpu';
      const xs = [d.f32(7.5), -7.5, 7.5, -7.5, 0.35];
      const ys = [d.f32(2), 2, -2, -2, 0.1];
      const x = xs[i] as number;
      const y = ys[i] as number;
      const v = d.vec2f(x, -x) % d.vec2f(y);
      return d.vec4f(x % y, v.x, v.y, std.fract(-x));
    };
    differential(compute, 5, 1e-5);
  });

  test('matrices: products, indexing, transpose and determinant', () => {
    const compute = (i: number) => {
      'use gpu';
      const t = d.f32(i);
      const m = d.mat3x3f(1, 2, 3, 4, 5 + t, 6, 7, 8, 10);
      const v = d.vec3f(1, -1, 2);
      const mv = m.mul(v);
      const vm = v.mul(m);
      const column = m.columns[1];
      const product = d.mat2x2f(1, 2, 3, 4).mul(d.vec2f(t, 1));
      return d.vec4f(mv.x + mv.y * 10, vm.z, column.y, product.y + std.transpose(m).columns[0].y);
    };
    differential(compute, 3, 1e-5);

    // determinant has no CPU implementation yet
    const determinant = (i: number) => {
      'use gpu';
      const t = d.f32(i);
      return d.vec4f(
        std.determinant(d.mat2x2f(1, t, 3, 4)),
        std.determinant(d.mat3x3f(2, 0, 0, t, 3, 0, 1, 1, 4)),
        std.determinant(d.mat4x4f(1, 0, 0, 0, 0, 2, 0, 0, 0, 0, 3, 0, t, 0, 0, 4)),
        0,
      );
    };
    expectCases(gpuCases(determinant, 3), (i) => [4 - 3 * i, 24, 24, 0]);
  });

  test('switch, loops with continue and break, early returns', () => {
    const classify = (n: number) => {
      'use gpu';
      let acc = d.i32(0);
      for (let k = d.i32(0); k < 10; k++) {
        if (k === n) {
          continue;
        }
        if (k > 6) {
          break;
        }
        switch (k % 3) {
          case 0:
            acc += 1;
            break;
          case 1:
          case 2:
            acc += 10;
            break;
          default:
            acc += 1000;
        }
      }
      let w = d.i32(0);
      while (w * w < n * 7) {
        w += 1;
      }
      if (n === 3) {
        return d.vec4f(d.f32(acc), d.f32(w), -1, -1);
      }
      return d.vec4f(d.f32(acc), d.f32(w), 0, 1);
    };
    const compute = (i: number) => {
      'use gpu';
      return classify(d.i32(i));
    };
    differential(compute, 6);
  });

  test('names that GLSL reserves or predefines', () => {
    const texture = (input: number) => {
      'use gpu';
      const sample = input * 2;
      const mix = sample + 1;
      const output = d.vec2f(mix, sample);
      const active = output.x - output.y;
      return active;
    };
    const compute = (i: number) => {
      'use gpu';
      const filter = d.f32(i);
      const common = texture(filter);
      return d.vec4f(common, filter, texture(common), 1);
    };
    differential(compute, 3);
  });
});

describe('more of the language', () => {
  test('compound assignments of lowered operators', () => {
    const counter = tgpu.privateVar(d.i32, 0);
    const next = () => {
      'use gpu';
      counter.$ += 1;
      return counter.$ - 1;
    };
    const compute = (i: number) => {
      'use gpu';
      let x = d.f32(i) - 7.5;
      x %= 2;
      let n = d.i32(i) - 5;
      n %= 3;
      let s = d.u32(0xf0000000);
      s >>= d.u32(i) + 30;
      const values = [d.i32(-9), -9, -9];
      // The target has a side effect, so it's evaluated once
      values[next()]! %= 4;
      values[next()]! %= 4;
      return d.vec4f(
        x,
        d.f32(n),
        d.f32(s),
        d.f32(values[0]! + values[1]! * 10 + values[2]! * 100) + d.f32(counter.$) * 1000,
      );
    };
    const expected = (i: number) => {
      const x = (i - 7.5) % 2;
      const n = (i - 5) % 3;
      const s = 0xf0000000 >>> ((i + 30) % 32);
      return [x, n, s, -1 + -10 + -900 + 2000];
    };
    expectCases(gpuCases(compute, 4), expected, 0);
  });

  test('uniforms holding structs, arrays and matrices, uploaded leaf by leaf', () => {
    const Light = d.struct({
      color: d.vec3f,
      intensity: d.f32,
      offsets: d.arrayOf(d.vec2i, 2),
      id: d.u32,
    });
    const Scene = d.struct({
      lights: d.arrayOf(Light, 2),
      transform: d.mat3x3f,
      small: d.mat2x2f,
      grid: d.arrayOf(d.arrayOf(d.f32, 3), 2),
      scale: d.vec3f,
      time: d.f32,
      flags: d.vec4u,
    });
    const data = (k: number) =>
      Scene({
        lights: [
          Light({
            color: d.vec3f(0.1, 0.2, 0.3),
            intensity: 2 * k,
            offsets: [d.vec2i(-1, 2), d.vec2i(3, -4)],
            id: 7,
          }),
          Light({
            color: d.vec3f(0.4, 0.5, 0.6),
            intensity: 3,
            offsets: [d.vec2i(5, 6), d.vec2i(-7, 8 * k)],
            id: 9,
          }),
        ],
        transform: d.mat3x3f(1, 2, 3, 4, 5, 6, 7, 8, 9 * k),
        small: d.mat2x2f(10, 20, 30, 40 * k),
        grid: [
          [1, 2, 3],
          [4, 5, 6 * k],
        ],
        scale: d.vec3f(7, 8, 9),
        time: 11 * k,
        flags: d.vec4u(1, 2, 3, 0xffff * k),
      });

    const read = (scene: d.Infer<typeof Scene>, i: number) => {
      'use gpu';
      const light = scene.lights[i % 2] as d.Infer<typeof Light>;
      if (i < 2) {
        return d.vec4f(light.color, light.intensity);
      }
      if (i < 4) {
        const offset = light.offsets[1] as d.v2i;
        return d.vec4f(
          d.f32(offset.x),
          d.f32(offset.y),
          d.f32(light.id),
          d.f32(light.offsets[0]!.x),
        );
      }
      if (i === 4) {
        return d.vec4f(scene.transform.columns[0], scene.transform.columns[2].z);
      }
      if (i === 5) {
        return d.vec4f(
          scene.transform.columns[1],
          scene.small.columns[1].y + scene.small.columns[0].y,
        );
      }
      if (i === 6) {
        const row = scene.grid[1] as number[];
        return d.vec4f(scene.grid[0]![2]!, row[0]!, row[2]!, scene.time);
      }
      if (i === 7) {
        return d.vec4f(scene.scale, scene.time);
      }
      return d.vec4f(scene.flags);
    };

    const { replay, root } = setup();
    const scene = root.createUniform(Scene, data(1));
    const count = 9;
    const target = root.createTexture({ size: [count, 1], format: 'rgba32float' }).$usage('render');
    const second = root.createTexture({ size: [count, 1], format: 'rgba32float' }).$usage('render');
    const pipeline = root.createRenderPipeline({
      vertex: fullscreen,
      fragment: ({ $position }) => {
        'use gpu';
        return read(scene.$, d.u32($position.x));
      },
    });
    pipeline.withColorAttachment({ view: target }).draw(3);
    scene.write(data(2));
    pipeline.withColorAttachment({ view: second }).draw(3);
    const pixels = [replay.read(target), replay.read(second)];
    expectRun(replay);
    pixels.forEach((image, k) => {
      expectCases(
        Array.from({ length: count }, (_, i) => image.at(i, 0)),
        (i) => [...read(data(k + 1), i)],
      );
    });
  });

  test('functions implemented in WGSL, called from TypeScript ones', () => {
    const triple = tgpu.fn([d.i32], d.i32)`(x: i32) -> i32 { return x * 3; }`;
    const shade = tgpu.fn([d.vec2f, d.f32], d.vec4f)`(uv: vec2f, t: f32) -> vec4f {
      var acc = vec4f(uv, t, 1.0);
      for (var i = 0u; i < 3u; i++) {
        if (i == 1u) {
          continue;
        }
        acc.x += f32(i) * 0.5;
      }
      let m = select(1.0, 2.0, t > 0.5);
      let arr = array<f32, 3>(1.0, 2.0, 3.0);
      var v: vec3<f32> = vec3<f32>(arr[1], clamp(t, 0.0, 1.0), 0.0);
      v.z = dot(v.xy, vec2f(1.0, 2.0));
      let bits = vec2u(7u, 1u) << vec2u(1u, 4u);
      return vec4f(acc.x * m, v.y + f32(bits.y), v.z, acc.w + f32(triple(i32(t * 2.0))));
    }`.$uses({ triple });

    const compute = (i: number) => {
      'use gpu';
      const t = d.f32(i) * 0.4;
      return shade(d.vec2f(t, 1), t) + d.vec4f(0, 0, 0, d.f32(triple(d.i32(i))));
    };
    // The same in plain JS
    const expected = (i: number) => {
      const t = Math.fround(i * 0.4);
      const accX = t + 1; // i = 0 and i = 2 add 0 and 1
      const m = t > 0.5 ? 2 : 1;
      const y = Math.min(Math.max(t, 0), 1);
      return [accX * m, y + 16, 2 + y * 2, 1 + Math.trunc(t * 2) * 3 + i * 3];
    };
    expectCases(gpuCases(compute, 4), expected);
  });

  test('dot on float and integer vectors', () => {
    const compute = (i: number) => {
      'use gpu';
      const t = d.f32(i);
      return d.vec4f(
        std.dot(d.vec3f(t, 2, 3), d.vec3f(4, 5, t)),
        d.f32(std.dot(d.vec2i(d.i32(i), -3), d.vec2i(7, d.i32(i)))),
        d.f32(std.dot(d.vec4u(d.u32(i), 1, 2, 3), d.vec4u(5))),
        std.length(d.vec2f(3, t)),
      );
    };
    differential(compute, 4);
  });

  test('module-scope constants and private variables', () => {
    const weights = tgpu.const(d.arrayOf(d.f32, 4), [0.5, 1.5, 2.5, 3.5]);
    const Pair = d.struct({ a: d.f32, b: d.vec2f });
    const pairs = tgpu.const(d.arrayOf(Pair, 2), [
      Pair({ a: 1, b: d.vec2f(2, 3) }),
      Pair({ a: 4, b: d.vec2f(5, 6) }),
    ]);
    const total = tgpu.privateVar(d.f32, 100);
    const compute = (i: number) => {
      'use gpu';
      total.$ += weights.$[i % 4]!;
      const pair = pairs.$[i % 2] as d.Infer<typeof Pair>;
      return d.vec4f(weights.$[i % 4]!, total.$, pair.a, pair.b.y);
    };
    const expected = (i: number) => [0.5 + (i % 4), 100.5 + (i % 4), i % 2 ? 4 : 1, i % 2 ? 6 : 3];
    expectCases(gpuCases(compute, 4), expected);
  });
});

describe('the root', () => {
  test('samples uploaded and rendered textures the same way up as WebGPU', () => {
    const { replay, root } = setup();
    // Top row red and green, bottom row blue and white
    const uploaded = root.createTexture({ size: [2, 2], format: 'rgba8unorm' }).$usage('sampled');
    uploaded.write(
      new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]),
    );
    // Rendered: red on top, blue at the bottom
    const rendered = root
      .createTexture({ size: [2, 2], format: 'rgba8unorm' })
      .$usage('sampled', 'render');
    root
      .createRenderPipeline({
        vertex: fullscreen,
        fragment: ({ $position }) => {
          'use gpu';
          return std.select(d.vec4f(0, 0, 1, 1), d.vec4f(1, 0, 0, 1), $position.y < 1);
        },
      })
      .withColorAttachment({ view: rendered })
      .draw(3);

    const nearest = root.createSampler({ magFilter: 'nearest', minFilter: 'nearest' });
    const linear = root.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    const uploadedView = uploaded.createView();
    const renderedView = rendered.createView();
    const target = root.createTexture({ size: [6, 1], format: 'rgba8unorm' }).$usage('render');
    root
      .createRenderPipeline({
        vertex: fullscreen,
        fragment: ({ $position }) => {
          'use gpu';
          const i = d.u32($position.x);
          if (i === 0) {
            return std.textureSample(uploadedView.$, nearest.$, d.vec2f(0.75, 0.25));
          }
          if (i === 1) {
            return std.textureLoad(uploadedView.$, d.vec2u(0, 1), 0);
          }
          if (i === 2) {
            return std.textureSample(renderedView.$, nearest.$, d.vec2f(0.25, 0.25));
          }
          if (i === 3) {
            return std.textureLoad(renderedView.$, d.vec2i(1, 1), 0);
          }
          if (i === 4) {
            return d.vec4f(d.vec2f(std.textureDimensions(renderedView.$)) / 4, 0, 1);
          }
          return std.textureSample(renderedView.$, linear.$, d.vec2f(0.5));
        },
      })
      .withColorAttachment({ view: target })
      .draw(3);
    const pixels = replay.read(target);
    const image = replay.read(rendered);
    expectRun(replay);
    expect(image.at(0, 0)).toEqual([255, 0, 0, 255]);
    expect(image.at(1, 1)).toEqual([0, 0, 255, 255]);
    expect([0, 1, 2, 3, 4, 5].map((x) => pixels.at(x, 0))).toEqual([
      [0, 255, 0, 255],
      [0, 0, 255, 255],
      [255, 0, 0, 255],
      [0, 0, 255, 255],
      [128, 128, 0, 255],
      [128, 0, 128, 255],
    ]);
  });

  test('draws instances, with flat integer varyings', () => {
    const { replay, root } = setup();
    const target = root.createTexture({ size: [4, 1], format: 'rgba8unorm' }).$usage('render');
    const pipeline = root.createRenderPipeline({
      vertex: ({ $vertexIndex: v, $instanceIndex: instance }) => {
        'use gpu';
        // A quad (two triangles) per column
        const corners = [
          d.vec2f(0, -1),
          d.vec2f(1, -1),
          d.vec2f(0, 1),
          d.vec2f(0, 1),
          d.vec2f(1, -1),
          d.vec2f(1, 1),
        ];
        const corner = corners[v] as d.v2f;
        const x = (d.f32(instance) + corner.x) / 2 - 1;
        return { $position: d.vec4f(x, corner.y, 0, 1), id: instance, tint: d.f32(instance) / 4 };
      },
      fragment: ({ id, tint }) => {
        'use gpu';
        return d.vec4f(d.f32(id) / 4, tint, d.f32(id % 2), 1);
      },
    });
    pipeline.withColorAttachment({ view: target }).draw(6, 4);
    const pixels = replay.read(target);
    expectRun(replay);
    expect([0, 1, 2, 3].map((x) => pixels.at(x, 0))).toEqual([
      [0, 0, 0, 255],
      [64, 64, 255, 255],
      [128, 128, 0, 255],
      [191, 191, 255, 255],
    ]);
  });

  test('blends', () => {
    const { replay, root } = setup();
    const target = root.createTexture({ size: [1, 1], format: 'rgba8unorm' }).$usage('render');
    const pipeline = root.createRenderPipeline({
      vertex: fullscreen,
      fragment: () => {
        'use gpu';
        return d.vec4f(1, 0, 0, 0.25);
      },
      targets: {
        blend: {
          color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
          alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
        },
      },
    });
    pipeline.withColorAttachment({ view: target, clearValue: [0, 0, 1, 1] }).draw(3);
    const pixels = replay.read(target);
    expectRun(replay);
    expectClose(pixels.normalized(0, 0), [0.25, 0, 0.75, 1], 2 / 255);
  });
});

describe('numeric builtins and fragment-stage details', () => {
  test('numeric builtins against their CPU implementations', () => {
    const compute = (i: number) => {
      'use gpu';
      const xs = [d.f32(2.5), -0.5, 3.5, -1.25, 0.75, 7];
      const x = xs[i] as number;
      const n = d.i32(x * 2);
      const u = d.u32(i);
      return d.vec4f(
        std.round(x) + std.sign(x) * 10 + d.f32(std.abs(n)) * 100,
        std.clamp(x, -1, 1) +
          std.saturate(x) * 2 +
          std.step(0.5, x) * 4 +
          std.smoothstep(0, 4, x) * 8,
        std.fma(x, 2, 1) + std.fract(x) + std.atan2(x, 2),
        d.f32(std.sign(u)) +
          d.f32(std.abs(u)) * 2 +
          d.f32(std.sign(n)) * 10 +
          std.exp2(std.log2(std.abs(x) + 1)),
      );
    };
    differential(compute, 6, 1e-5);
  });

  test('numeric builtins without a CPU implementation', () => {
    const compute = (i: number) => {
      'use gpu';
      const xs = [d.f32(2.5), -0.5, 65519, 1e-8, 0.1, -3.75];
      const x = xs[i] as number;
      const a = d.u32(0x01020304 * (i + 1));
      const b = d.u32(0xfffefdfc);
      return d.vec4f(
        std.trunc(x) + std.ldexp(x, d.i32(i) - 2) * 1000,
        std.quantizeToF16(x),
        d.f32(std.dot4U8Packed(a, b)),
        d.f32(std.dot4I8Packed(a, b)),
      );
    };
    const bytes = (x: number, signed: boolean) =>
      [0, 8, 16, 24].map((shift) => {
        const byte = (u32(x) >>> shift) & 0xff;
        return signed && byte >= 128 ? byte - 256 : byte;
      });
    const dot4 = (a: number, b: number, signed: boolean) =>
      bytes(a, signed).reduce((sum, v, k) => sum + v * (bytes(b, signed)[k] as number), 0);
    const inputs = [2.5, -0.5, 65519, 1e-8, 0.1, -3.75];
    const expected = (i: number) => {
      const x = Math.fround(inputs[i] as number);
      const a = u32(0x01020304 * (i + 1));
      return [
        Math.trunc(x) + Math.fround(x * 2 ** (i - 2)) * 1000,
        Math.f16round(x),
        dot4(a, 0xfffefdfc, false),
        dot4(a, 0xfffefdfc, true),
      ];
    };
    expectCases(gpuCases(compute, inputs.length), expected, 1e-7);
  });

  test('texel offsets on rendered textures go the same way as on uploaded ones', () => {
    const { replay, root } = setup();
    // Both textures have a red top row and a blue bottom row
    const uploaded = root.createTexture({ size: [2, 2], format: 'rgba8unorm' }).$usage('sampled');
    uploaded.write(
      new Uint8Array([255, 0, 0, 255, 255, 0, 0, 255, 0, 0, 255, 255, 0, 0, 255, 255]),
    );
    const rendered = root
      .createTexture({ size: [2, 2], format: 'rgba8unorm' })
      .$usage('sampled', 'render');
    root
      .createRenderPipeline({
        vertex: fullscreen,
        fragment: ({ $position }) => {
          'use gpu';
          return std.select(d.vec4f(0, 0, 1, 1), d.vec4f(1, 0, 0, 1), $position.y < 1);
        },
      })
      .withColorAttachment({ view: rendered })
      .draw(3);
    const sampler = root.createSampler({ magFilter: 'nearest', minFilter: 'nearest' });
    const uploadedView = uploaded.createView();
    const renderedView = rendered.createView();
    const target = root.createTexture({ size: [4, 1], format: 'rgba8unorm' }).$usage('render');
    root
      .createRenderPipeline({
        vertex: fullscreen,
        fragment: ({ $position }) => {
          'use gpu';
          const i = d.u32($position.x);
          // From the top-left texel, one texel down
          const uv = d.vec2f(0.25, 0.25);
          if (i === 0) {
            return std.textureSample(uploadedView.$, sampler.$, uv, d.vec2i(0, 1));
          }
          if (i === 1) {
            return std.textureSample(renderedView.$, sampler.$, uv, d.vec2i(0, 1));
          }
          if (i === 2) {
            return std.textureSampleLevel(renderedView.$, sampler.$, uv, 0, d.vec2i(0, 1));
          }
          return std.textureSample(renderedView.$, sampler.$, uv);
        },
      })
      .withColorAttachment({ view: target })
      .draw(3);
    const pixels = replay.read(target);
    expectRun(replay);
    expect([0, 1, 2, 3].map((x) => pixels.at(x, 0))).toEqual([
      [0, 0, 255, 255],
      [0, 0, 255, 255],
      [0, 0, 255, 255],
      [255, 0, 0, 255],
    ]);
  });

  test('front faces, culling and discard', () => {
    const { replay, root } = setup();
    const target = root.createTexture({ size: [2, 1], format: 'rgba8unorm' }).$usage('render');
    const vertex = ({ $vertexIndex: v }: { $vertexIndex: number }) => {
      'use gpu';
      // Counter-clockwise in the left half, clockwise in the right half
      const pos = [
        d.vec2f(-1, -1),
        d.vec2f(0, -1),
        d.vec2f(-1, 3),
        d.vec2f(0, -1),
        d.vec2f(0, 3),
        d.vec2f(2, -1),
      ];
      return { $position: d.vec4f(pos[v] as d.v2f, 0, 1) };
    };
    const facing = root.createRenderPipeline({
      vertex,
      fragment: ({ $frontFacing }) => {
        'use gpu';
        return std.select(d.vec4f(1, 0, 0, 1), d.vec4f(0, 1, 0, 1), $frontFacing);
      },
    });
    const culled = root.createRenderPipeline({
      vertex,
      fragment: ({ $position }) => {
        'use gpu';
        if ($position.y > 100) {
          std.discard();
        }
        return d.vec4f(1, 1, 1, 1);
      },
      primitive: { cullMode: 'back' },
    });
    const discarding = root.createRenderPipeline({
      vertex: fullscreen,
      fragment: ({ $position }) => {
        'use gpu';
        if ($position.x < 1) {
          std.discard();
        }
        return d.vec4f(0, 0, 1, 1);
      },
    });
    const second = root.createTexture({ size: [2, 1], format: 'rgba8unorm' }).$usage('render');
    const third = root.createTexture({ size: [2, 1], format: 'rgba8unorm' }).$usage('render');
    facing.withColorAttachment({ view: target }).draw(6);
    culled.withColorAttachment({ view: second }).draw(6);
    discarding.withColorAttachment({ view: third }).draw(3);
    const pixels = [replay.read(target), replay.read(second), replay.read(third)];
    expectRun(replay);
    // WebGPU: counter-clockwise is the front face
    expect([pixels[0]?.at(0, 0), pixels[0]?.at(1, 0)]).toEqual([
      [0, 255, 0, 255],
      [255, 0, 0, 255],
    ]);
    expect([pixels[1]?.at(0, 0), pixels[1]?.at(1, 0)]).toEqual([
      [255, 255, 255, 255],
      [0, 0, 0, 0],
    ]);
    expect([pixels[2]?.at(0, 0), pixels[2]?.at(1, 0)]).toEqual([
      [0, 0, 0, 0],
      [0, 0, 255, 255],
    ]);
  });
});

describe('vertex and index buffers', () => {
  test('reads per-vertex and per-instance attributes, from the first instance', () => {
    const { replay, root } = setup();
    const target = root.createTexture({ size: [4, 1], format: 'rgba32float' }).$usage('render');
    const Corner = d.unstruct({ corner: d.float32x2 });
    const Instance = d.unstruct({ column: d.float32, values: d.sint16x2, shade: d.unorm8x4 });
    const corners = tgpu.vertexLayout((n) => d.disarrayOf(Corner, n));
    const instances = tgpu.vertexLayout((n) => d.disarrayOf(Instance, n), 'instance');

    const cornerBuffer = root
      .createBuffer(d.disarrayOf(Corner, 4), [
        { corner: d.vec2f(0, -1) },
        { corner: d.vec2f(1, -1) },
        { corner: d.vec2f(0, 1) },
        { corner: d.vec2f(1, 1) },
      ])
      .$usage('vertex');
    const instanceBuffer = root
      .createBuffer(
        d.disarrayOf(Instance, 4),
        Array.from({ length: 4 }, (_, k) => ({
          column: k,
          values: d.vec2i(-3 * k, 1000 + k),
          shade: d.vec4f((k * 50) / 255, 0, 0, 1),
        })),
      )
      .$usage('vertex');

    const vertex = tgpu.vertexFn({
      in: {
        corner: d.vec2f,
        column: d.f32,
        values: d.vec2i,
        shade: d.vec4f,
        instance: d.builtin.instanceIndex,
      },
      out: {
        position: d.builtin.position,
        values: d.interpolate('flat', d.vec2i),
        shade: d.f32,
        instance: d.interpolate('flat', d.u32),
      },
    })(({ corner, column, values, shade, instance }) => {
      'use gpu';
      const x = -1 + (column + corner.x) * 0.5;
      return { position: d.vec4f(x, corner.y, 0, 1), values, shade: shade.x, instance };
    });
    const fragment = tgpu.fragmentFn({
      in: {
        values: d.interpolate('flat', d.vec2i),
        shade: d.f32,
        instance: d.interpolate('flat', d.u32),
      },
      out: d.vec4f,
    })(({ values, shade, instance }) => {
      'use gpu';
      return d.vec4f(shade, d.f32(values.x), d.f32(values.y), d.f32(instance));
    });

    root
      .createRenderPipeline({
        vertex,
        fragment,
        attribs: { corner: corners.attrib.corner, ...instances.attrib },
        primitive: { topology: 'triangle-strip' },
      })
      .with(corners, cornerBuffer)
      .with(instances, instanceBuffer)
      .withColorAttachment({ view: target.createView('render'), clearValue: [9, 9, 9, 9] })
      .draw(4, 3, 0, 1);
    const pixels = replay.read(target);
    expectRun(replay);

    expect(pixels.at(0, 0)).toEqual([9, 9, 9, 9]);
    for (const k of [1, 2, 3]) {
      expectClose(pixels.at(k, 0), [(k * 50) / 255, -3 * k, 1000 + k, k]);
    }
  });

  test('reads normalized, packed, half-float and 8-bit integer formats', () => {
    const { replay, root } = setup();
    const target = root.createTexture({ size: [4, 1], format: 'rgba32float' }).$usage('render');
    const Vertex = d.unstruct({
      corner: d.float32x2,
      signedPair: d.snorm16x2,
      packed: d.unorm10_10_10_2,
      half: d.float16x4,
      bytes: d.uint8x4,
    });
    const layout = tgpu.vertexLayout((n) => d.disarrayOf(Vertex, n));
    const value = {
      signedPair: d.vec2f(-0.5, 1),
      packed: d.vec4f(1, 0.5, 0, 1),
      half: d.vec4f(1.5, -2, 0.25, 65504),
      bytes: d.vec4u(1, 2, 250, 255),
    };
    const buffer = root
      .createBuffer(
        d.disarrayOf(Vertex, 3),
        [d.vec2f(-1, -1), d.vec2f(3, -1), d.vec2f(-1, 3)].map((corner) => ({ corner, ...value })),
      )
      .$usage('vertex');

    const vertex = tgpu.vertexFn({
      in: { corner: d.vec2f, signedPair: d.vec2f, packed: d.vec4f, half: d.vec4f, bytes: d.vec4u },
      out: {
        position: d.builtin.position,
        signedPair: d.vec2f,
        packed: d.vec4f,
        half: d.vec4f,
        bytes: d.interpolate('flat', d.vec4u),
      },
    })(({ corner, signedPair, packed, half, bytes }) => {
      'use gpu';
      return { position: d.vec4f(corner, 0, 1), signedPair, packed, half, bytes };
    });
    const fragment = tgpu.fragmentFn({
      in: {
        position: d.builtin.position,
        signedPair: d.vec2f,
        packed: d.vec4f,
        half: d.vec4f,
        bytes: d.interpolate('flat', d.vec4u),
      },
      out: d.vec4f,
    })(({ position, signedPair, packed, half, bytes }) => {
      'use gpu';
      const column = d.u32(position.x);
      if (column === 0) {
        return d.vec4f(signedPair, 0, 0);
      }
      if (column === 1) {
        return packed;
      }
      if (column === 2) {
        return half;
      }
      return d.vec4f(bytes);
    });

    root
      .createRenderPipeline({ vertex, fragment, attribs: layout.attrib })
      .with(layout, buffer)
      .withColorAttachment({ view: target.createView('render') })
      .draw(3);
    const pixels = replay.read(target);
    expectRun(replay);

    expectClose(pixels.at(0, 0), [-0.5, 1, 0, 0], 1e-4);
    expectClose(pixels.at(1, 0), [1, 0.5, 0, 1], 1e-3);
    expect(pixels.at(2, 0)).toEqual([1.5, -2, 0.25, 65504]);
    expect(pixels.at(3, 0)).toEqual([1, 2, 250, 255]);
  });

  test('draws indexed, with an index offset, a base vertex and both index formats', () => {
    const { replay, root } = setup();
    const Vertex = d.unstruct({ corner: d.float32x2, id: d.float32 });
    const layout = tgpu.vertexLayout((n) => d.disarrayOf(Vertex, n));
    // Two vertices that must not be drawn, then a quad that covers the target
    const corners = [
      d.vec2f(9, 9),
      d.vec2f(9, 9),
      d.vec2f(-1, -1),
      d.vec2f(1, -1),
      d.vec2f(-1, 1),
      d.vec2f(1, 1),
    ];
    const buffer = root
      .createBuffer(
        d.disarrayOf(Vertex, 6),
        corners.map((corner, id) => ({ corner, id })),
      )
      .$usage('vertex');
    const u16 = root.createBuffer(d.arrayOf(d.u16, 7), [9999, 0, 1, 2, 2, 1, 3]).$usage('index');
    const u32 = root.createBuffer(d.arrayOf(d.u32, 8), [7, 7, 2, 3, 4, 4, 3, 5]).$usage('index');

    const vertex = tgpu.vertexFn({
      in: { corner: d.vec2f, id: d.f32, index: d.builtin.vertexIndex },
      out: { position: d.builtin.position, matches: d.f32 },
    })(({ corner, id, index }) => {
      'use gpu';
      // vertex_index is the index read plus the base vertex, the id is where the vertex is stored
      return { position: d.vec4f(corner, 0, 1), matches: std.select(0, 1, d.f32(index) === id) };
    });
    const fragment = tgpu.fragmentFn({ in: { matches: d.f32 }, out: d.vec4f })(({ matches }) => {
      'use gpu';
      return d.vec4f(matches, 1, 0, 1);
    });
    const pipeline = root
      .createRenderPipeline({ vertex, fragment, attribs: layout.attrib })
      .with(layout, buffer);

    const targets = [0, 1].map(() =>
      root.createTexture({ size: [2, 2], format: 'rgba32float' }).$usage('render'),
    );
    pipeline
      .withIndexBuffer(u16, 1)
      .withColorAttachment({ view: targets[0]!.createView('render') })
      .drawIndexed(6, 1, 0, 2);
    pipeline
      .withIndexBuffer(u32)
      .withColorAttachment({ view: targets[1]!.createView('render') })
      .drawIndexed(6, 1, 2);
    const pixels = targets.map((target) => replay.read(target));
    expectRun(replay);

    for (const image of pixels) {
      for (const [x, y] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ] as const) {
        expect(image.at(x, y)).toEqual([1, 1, 0, 1]);
      }
    }
  });

  test('uploads a vertex buffer again after it was written', () => {
    const { replay, root } = setup();
    const layout = tgpu.vertexLayout((n) => d.arrayOf(d.vec4f, n));
    const buffer = root.createBuffer(d.arrayOf(d.vec4f, 3)).$usage('vertex');
    const pipeline = root.createRenderPipeline({
      vertex: tgpu.vertexFn({
        in: { color: d.vec4f, index: d.builtin.vertexIndex },
        out: { position: d.builtin.position, color: d.vec4f },
      })(({ color, index }) => {
        'use gpu';
        const pos = [d.vec2f(-1, -1), d.vec2f(3, -1), d.vec2f(-1, 3)];
        return { position: d.vec4f(pos[index] as d.v2f, 0, 1), color };
      }),
      fragment: tgpu.fragmentFn({ in: { color: d.vec4f }, out: d.vec4f })(({ color }) => {
        'use gpu';
        return color;
      }),
      attribs: { color: layout.attrib },
    });
    const targets = [0, 1].map(() =>
      root.createTexture({ size: [1, 1], format: 'rgba32float' }).$usage('render'),
    );

    buffer.write(Array.from({ length: 3 }, () => d.vec4f(1, 2, 3, 4)));
    pipeline
      .with(layout, buffer)
      .withColorAttachment({ view: targets[0]!.createView('render') })
      .draw(3);
    buffer.write(Array.from({ length: 3 }, () => d.vec4f(5, 6, 7, 8)));
    pipeline.withColorAttachment({ view: targets[1]!.createView('render') }).draw(3);
    const pixels = targets.map((target) => replay.read(target));
    expectRun(replay);

    expect(pixels[0]?.at(0, 0)).toEqual([1, 2, 3, 4]);
    expect(pixels[1]?.at(0, 0)).toEqual([5, 6, 7, 8]);
  });
});

describe('read-only storage buffers', () => {
  const Particle = d.struct({
    pos: d.vec3f,
    vel: d.vec2f,
    id: d.u32,
    charge: d.i32,
    frame: d.mat2x2f,
  });
  const particleAt = (i: number) => ({
    pos: d.vec3f(i, -i, i / 4),
    vel: d.vec2f(i * 2, 0.5 - i),
    id: 4_000_000_000 - i,
    charge: -i * 3,
    frame: d.mat2x2f(i, 1, 2, -i),
  });

  test('reads structs from a buffer that spans several rows of its data texture', () => {
    const { replay, root } = setup();
    const count = 3000; // 80 bytes each, 15000 texels, 15 rows of 1024
    const particles = root.createReadonly(
      d.arrayOf(Particle, count),
      Array.from({ length: count }, (_, i) => particleAt(i)),
    );
    const start = root.createUniform(d.u32);
    const pipeline = root.createRenderPipeline({
      vertex: fullscreen,
      fragment: ({ $position }) => {
        'use gpu';
        const p = particles.$[start.$ + d.u32($position.x)] as d.Infer<typeof Particle>;
        // Read through an implicit pointer, a whole matrix, and members of an indexed element
        return d.vec4f(
          p.pos.z + p.vel.y,
          d.f32(p.id - 3_999_990_000),
          d.f32(p.charge),
          p.frame.columns[1].y,
        );
      },
    });
    const targets = [200, 2992].map((first) => {
      const target = root.createTexture({ size: [8, 1], format: 'rgba32float' }).$usage('render');
      start.write(first);
      pipeline.withColorAttachment({ view: target.createView('render') }).draw(3);
      return { first, pixels: replay.read(target) };
    });
    expectRun(replay);

    for (const { first, pixels } of targets) {
      for (let x = 0; x < 8; x++) {
        const i = first + x;
        expectClose(pixels.at(x, 0), [i / 4 + 0.5 - i, 10_000 - i, -i * 3, -i]);
      }
    }
  });

  test('loads whole structs with arrays inside, and fixed array lengths', () => {
    const { replay, root } = setup();
    const Item = d.struct({
      m: d.mat3x3f,
      values: d.arrayOf(d.f32, 5),
      flag: d.i32,
      tail: d.vec3u,
    });
    const items = root.createReadonly(d.arrayOf(Item, 2), [
      {
        m: d.mat3x3f(1, 2, 3, 4, 5, 6, 7, 8, 9),
        values: [10, 20, 30, 40, 50],
        flag: -7,
        tail: d.vec3u(1, 2, 3),
      },
      { m: d.mat3x3f(), values: [0.5, 1.5, 2.5, 3.5, 4.5], flag: 7, tail: d.vec3u(4, 5, 6) },
    ]);
    const sum = tgpu.fn(
      [d.u32],
      d.vec4f,
    )((i) => {
      'use gpu';
      const item = Item(items.$[i]);
      let total = d.f32(0);
      for (const value of item.values) {
        total += value;
      }
      return d.vec4f(
        total,
        item.m.columns[2].y + d.f32(item.tail.z),
        d.f32(item.flag),
        d.f32(std.arrayLength(items.$)),
      );
    });
    const target = root.createTexture({ size: [2, 1], format: 'rgba32float' }).$usage('render');
    root
      .createRenderPipeline({
        vertex: fullscreen,
        fragment: ({ $position }) => {
          'use gpu';
          return sum(d.u32($position.x));
        },
      })
      .withColorAttachment({ view: target.createView('render') })
      .draw(3);
    const pixels = replay.read(target);
    expectRun(replay);

    expect(pixels.at(0, 0)).toEqual([150, 8 + 3, -7, 2]);
    expect(pixels.at(1, 0)).toEqual([12.5, 0 + 6, 7, 2]);
  });

  test('uploads the data texture again after a write', () => {
    const { replay, root } = setup();
    const values = root.createReadonly(d.arrayOf(d.vec4i, 2), [
      d.vec4i(1, 2, 3, 4),
      d.vec4i(-1, -2, -3, -4),
    ]);
    const pipeline = root.createRenderPipeline({
      vertex: fullscreen,
      fragment: ({ $position }) => {
        'use gpu';
        return d.vec4f(values.$[d.u32($position.x)] as d.v4i);
      },
    });
    const targets = [0, 1].map(() =>
      root.createTexture({ size: [2, 1], format: 'rgba32float' }).$usage('render'),
    );
    pipeline.withColorAttachment({ view: targets[0]!.createView('render') }).draw(3);
    values.write([d.vec4i(5, 6, 7, 8), d.vec4i(-2_000_000_000, 0, 9, 10)]);
    pipeline.withColorAttachment({ view: targets[1]!.createView('render') }).draw(3);
    const pixels = targets.map((target) => replay.read(target));
    expectRun(replay);

    expect([pixels[0]?.at(0, 0), pixels[0]?.at(1, 0)]).toEqual([
      [1, 2, 3, 4],
      [-1, -2, -3, -4],
    ]);
    expect([pixels[1]?.at(0, 0), pixels[1]?.at(1, 0)]).toEqual([
      [5, 6, 7, 8],
      [-2_000_000_000, 0, 9, 10],
    ]);
  });
});

describe('map-style compute', () => {
  /** Element values computed from the index, the same function on the GPU and the CPU */
  const values = {
    f32: tgpu.fn(
      [d.u32],
      d.f32,
    )((i) => {
      'use gpu';
      return d.f32(i) * 0.75 - 100;
    }),
    vec2f: tgpu.fn(
      [d.u32],
      d.vec2f,
    )((i) => {
      'use gpu';
      return d.vec2f(d.f32(i) / 4, -d.f32(i % 7));
    }),
    vec3f: tgpu.fn(
      [d.u32],
      d.vec3f,
    )((i) => {
      'use gpu';
      return d.vec3f(d.f32(i), 0.5, -d.f32(i) * 2);
    }),
    vec4f: tgpu.fn(
      [d.u32],
      d.vec4f,
    )((i) => {
      'use gpu';
      return d.vec4f(d.f32(i % 3), d.f32(i), 1.25, d.f32(i) - 2000);
    }),
    u32: tgpu.fn(
      [d.u32],
      d.u32,
    )((i) => {
      'use gpu';
      return i * 3 + 4_000_000_000;
    }),
    i32: tgpu.fn(
      [d.u32],
      d.i32,
    )((i) => {
      'use gpu';
      return 5 - d.i32(i) * 3;
    }),
    vec4u: tgpu.fn(
      [d.u32],
      d.vec4u,
    )((i) => {
      'use gpu';
      return d.vec4u(i, i + 1, i * 2, 7);
    }),
  } as const;
  const schemas = {
    f32: d.f32,
    vec2f: d.vec2f,
    vec3f: d.vec3f,
    vec4f: d.vec4f,
    u32: d.u32,
    i32: d.i32,
    vec4u: d.vec4u,
  } as const;

  const plain = (value: unknown): unknown =>
    typeof value === 'number' ? value : [...(value as Iterable<number>)];

  test('computes every element like the CPU does, for scalar and vector elements across rows', () => {
    const { replay, root } = setup();
    // 2500 elements are 1-10 KiB of texels per buffer, several rows of 1024 texels for most
    const count = 2500;
    const reads = (Object.keys(values) as (keyof typeof values)[]).map((key) => {
      const out = root.createMutable(d.arrayOf(schemas[key] as d.AnyWgslData, count));
      const value = values[key] as unknown as (i: number) => never;
      const main = tgpu.computeFn({
        in: { gid: d.builtin.globalInvocationId },
        workgroupSize: [64],
      })(({ gid }) => {
        'use gpu';
        out.$[gid.x] = value(gid.x);
      });
      root.createComputePipeline({ compute: main }).dispatchWorkgroups(Math.ceil(count / 64));
      return { key, value, contents: replay.readBuffer(out) };
    });
    expectRun(replay);

    for (const { key, value, contents } of reads) {
      const actual = contents.value.map(plain);
      const expected = Array.from({ length: count }, (_, i) => plain(value(i)));
      expect(actual, key).toEqual(expected);
    }
  });

  test('keeps the elements a dispatch does not reach, and reads its own element back', () => {
    const { replay, root } = setup();
    const count = 100;
    const out = root.createMutable(
      d.arrayOf(d.f32, count),
      Array.from({ length: count }, (_, i) => i),
    );
    const offset = root.createUniform(d.f32, 1);
    const scale = root.createReadonly(
      d.arrayOf(d.f32, count),
      Array.from({ length: count }, (_, i) => i % 4),
    );
    const step = tgpu.fn([d.u32])((i) => {
      'use gpu';
      // Through a pointer to the invocation's own element, read before it's written
      const element = out.$[i] as number;
      out.$[i] = element * (scale.$[i] as number) + offset.$;
    });
    const main = tgpu.computeFn({ in: { gid: d.builtin.globalInvocationId }, workgroupSize: [16] })(
      ({ gid }) => {
        'use gpu';
        const index = gid.x;
        step(index);
      },
    );
    const pipeline = root.createComputePipeline({ compute: main });
    pipeline.dispatchWorkgroups(4); // 64 of the 100
    const once = replay.readBuffer(out);
    offset.write(2);
    pipeline.dispatchWorkgroups(2); // 32, ping-ponged on the GPU
    const twice = replay.readBuffer(out);
    expectRun(replay);

    const stepOf = (x: number, i: number, add: number) => x * (i % 4) + add;
    expect(once.value).toEqual(
      Array.from({ length: count }, (_, i) => (i < 64 ? stepOf(i, i, 1) : i)),
    );
    expect(twice.value).toEqual(
      Array.from({ length: count }, (_, i) => {
        const first = i < 64 ? stepOf(i, i, 1) : i;
        return i < 32 ? stepOf(first, i, 2) : first;
      }),
    );
  });

  test('runs guarded pipelines, and render pipelines read what they wrote', () => {
    const { replay, root } = setup();
    const count = 1500; // vec2f: 2 per texel, 750 texels
    const out = root.createMutable(d.arrayOf(d.vec2f, count));
    root
      .createGuardedComputePipeline((x) => {
        'use gpu';
        out.$[x] = values.vec2f(x) + d.vec2f(1000, 0);
      })
      .dispatchThreads(count);

    const target = root.createTexture({ size: [8, 1], format: 'rgba32float' }).$usage('render');
    root
      .createRenderPipeline({
        vertex: fullscreen,
        fragment: ({ $position }) => {
          'use gpu';
          const i = d.u32($position.x) * 211;
          return d.vec4f(out.$[i] as d.v2f, d.f32(i), 1);
        },
      })
      .withColorAttachment({ view: target.createView('render') })
      .draw(3);
    const contents = replay.readBuffer(out);
    const pixels = replay.read(target);
    expectRun(replay);

    const expected = (i: number) => [...values.vec2f(i).add(d.vec2f(1000, 0))];
    expect(contents.value.map(plain)).toEqual(Array.from({ length: count }, (_, i) => expected(i)));
    for (let x = 0; x < 8; x++) {
      expectClose(pixels.at(x, 0), [...expected(x * 211), x * 211, 1]);
    }
  });
});
