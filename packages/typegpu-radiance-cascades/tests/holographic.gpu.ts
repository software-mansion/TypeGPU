import { d, std, tgpu, type TgpuRoot } from 'typegpu';
import { gpuIt } from 'typegpu-testing-utility/gpu';
import { describe, expect } from 'vitest';
import * as hrc from '../src/holographic/index.ts';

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

const medium = (pixel: d.v2u) => {
  'use gpu';
  const cell = pixel % 32;
  if (std.all(std.lt(cell, d.vec2u(4)))) return { emission: d.vec3f(), extinction: d.f32(16) };
  const glow = std.select(0, 0.1, std.all(std.gt(cell, d.vec2u(27))));
  return { emission: d.vec3f(glow), extinction: d.f32(0.01) };
};

describe.each([
  { width: 97, height: 63, tracedLevels: 4 },
  { width: 300, height: 260, tracedLevels: 1 },
] as const)('partial solves at $width x $height', ({ width, height, tracedLevels }) => {
  const options = { size: { width, height }, medium, tracedLevels };

  gpuIt('match a whole one sector by sector', async ({ root }) => {
    const whole = hrc.create({ root, ...options });
    whole.run();

    const parts = hrc.create({ root, ...options });
    const encoder = root.createCommandEncoder();
    for (const sector of [0, 1, 2, 3] as const) parts.run({ encoder, sectors: [sector] });
    encoder.submit();

    expect(await readSectors(root, parts)).toEqual(await readSectors(root, whole));
  });

  gpuIt('match a whole one inside the region and touch nothing outside', async ({ root }) => {
    const whole = hrc.create({ root, ...options });
    whole.run();

    const parts = hrc.create({ root, ...options });
    parts.run({ region: { x: 21.5, y: 13, width: 39.2, height: 30 } });

    const expected = (await readSectors(root, whole)).map((light, i) => {
      const x = i % width;
      const y = Math.floor(i / width);
      return x >= 21 && x < 61 && y >= 13 && y < 43 ? light : [0, 0, 0, 0];
    });
    expect(await readSectors(root, parts)).toEqual(expected);
  });
});
