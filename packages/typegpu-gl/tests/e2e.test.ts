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

