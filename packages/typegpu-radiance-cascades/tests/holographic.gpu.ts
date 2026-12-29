import { d, std, tgpu, type TgpuRoot } from 'typegpu';
import { gpuIt } from 'typegpu-testing-utility/gpu';
import { describe, expect } from 'vitest';
import * as hrc from '../src/holographic/index.ts';

// Grids of up to 256² pixels solve the four sectors together, larger ones one by one
const sizes = [
  { width: 96, height: 64 },
  { width: 300, height: 260 },
];

/** Red light of every pixel in the four sectors */
async function readSectors(root: TgpuRoot, runner: Pick<hrc.Executor, 'sectors'>) {
  const [width, height] = runner.sectors.props.size;
  const view = runner.sectors.createView(d.texture2dArray());
  const result = root.createMutable(d.arrayOf(d.vec4f, width * height));
  const read = tgpu.computeFn({
    workgroupSize: [8, 8],
    in: { gid: d.builtin.globalInvocationId },
  })(({ gid }) => {
    'use gpu';
    if (gid.x >= width || gid.y >= height) return;
    const light = d.vec4f();
    for (const sector of tgpu.unroll([0, 1, 2, 3])) {
      light[sector] = std.textureLoad(view.$, gid.xy, sector, 0).r;
    }
    result.$[gid.y * width + gid.x] = d.vec4f(light);
  });
  root
    .createComputePipeline({ compute: read })
    .dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
  return (await result.read()).map(({ x, y, z, w }) => [x, y, z, w] as const);
}

describe.each(sizes)('holographic runner at $width x $height', (size) => {
  const { width, height } = size;

  /** Clear air between glowing walls of radiance 1 */
  const room = (pixel: d.v2u) => {
    'use gpu';
    const last = d.vec2u(width - 1, height - 1);
    const wall = std.any(std.eq(pixel, d.vec2u())) || std.any(std.eq(pixel, last));
    const density = d.f32(std.select(0, 16, wall));
    return { emission: d.vec3f(density), extinction: density };
  };

  const pillars = (pixel: d.v2u) => {
    'use gpu';
    const cell = pixel % 32;
    if (std.all(std.lt(cell, d.vec2u(4)))) return { emission: d.vec3f(), extinction: d.f32(16) };
    const glow = std.select(0, 0.1, std.all(std.gt(cell, d.vec2u(27))));
    return { emission: d.vec3f(glow), extinction: d.f32(0.01) };
  };

  gpuIt.for([1, 2, 3, 4])(
    'sees a uniform surround in every direction, %i traced levels',
    async (tracedLevels, { root }) => {
      const runner = hrc.create({ root, size, medium: room, tracedLevels });
      runner.run();
      const light = await readSectors(root, runner);

      for (const [x, y] of [
        [width / 2, height / 2],
        [5, 7],
        [width - 9, height - 4],
      ] as const) {
        for (const sector of light[y * width + x] ?? []) expect(sector).toBeCloseTo(0.25, 2);
      }
      runner.destroy();
    },
  );

  gpuIt('gives the same light when solved in parts', async ({ root }) => {
    const whole = hrc.create({ root, size, medium: pillars });
    whole.run();
    const expected = await readSectors(root, whole);

    const parts = hrc.create({ root, size, medium: pillars });
    const region = { x: 21, y: 13, width: 40, height: 30 };
    const encoder = root.createCommandEncoder();
    parts.run({ encoder, region, sectors: [0, 3] });
    parts.run({ encoder, region, sectors: [1] });
    parts.run({ encoder, region, sectors: [2] });
    encoder.submit();
    const actual = await readSectors(root, parts);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const inside =
          x >= region.x &&
          x < region.x + region.width &&
          y >= region.y &&
          y < region.y + region.height;
        const at = y * width + x;
        expect(actual[at]).toEqual(inside ? expected[at] : [0, 0, 0, 0]);
      }
    }
    whole.destroy();
    parts.destroy();
  });
});
