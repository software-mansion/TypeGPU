// What `@typegpu/sdf` and `@typegpu/radiance-cascades` draw, for sizes known at build time and staged,
// to read back on a real GPU
import { d, std, tgpu } from 'typegpu';
import { init, precompile, runtime } from '@typegpu/prune';
import * as rc from '@typegpu/radiance-cascades';
import { createJumpFlood } from '@typegpu/sdf';

const app = precompile((root) => {
  const maskLayout = tgpu.bindGroupLayout({ mask: { texture: d.texture2d() } });
  const flood = (size: { width: number; height: number }) =>
    createJumpFlood({
      root,
      size,
      classify: (coord) => {
        'use gpu';
        return std.textureLoad(maskLayout.$.mask, d.vec2i(coord), 0).x > 0.5;
      },
      getSdf: (_coord, size, signedDist) => {
        'use gpu';
        return signedDist / d.f32(std.min(size.x, size.y));
      },
      getColor: (_coord, _size, signedDist) => {
        'use gpu';
        return d.vec4f(d.vec3f(signedDist), 1);
      },
    });
  const light = root.createUniform(d.vec4f, d.vec4f(0.5, 0.5, 1, 0));
  const cascades = (size: { width: number; height: number }) =>
    rc.create({
      root,
      size,
      sdfResolution: { width: 128, height: 128 },
      sdf: (uv) => {
        'use gpu';
        return std.distance(uv, light.$.xy) - 0.1;
      },
      emission: () => {
        'use gpu';
        return d.vec3f(light.$.z);
      },
    });
  return {
    maskLayout,
    light,
    flood: { constant: flood({ width: 96, height: 64 }), staged: runtime.staged(flood) },
    cascades: {
      constant: cascades({ width: 64, height: 64 }),
      staged: runtime.staged(cascades),
    },
  };
});

const root = await init();
const { maskLayout, light, flood, cascades } = app(root);

/** A disc at the center */
function mask(width: number, height: number) {
  const texture = root
    .createTexture({ size: [width, height], format: 'rgba8unorm' })
    .$usage('sampled');
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      data[(y * width + x) * 4] = Math.hypot(x - width / 2, y - height / 2) < 16 ? 255 : 0;
    }
  }
  root.device.queue.writeTexture(
    { texture: root.unwrap(texture) },
    data,
    { bytesPerRow: width * 4 },
    [width, height],
  );
  return root.createBindGroup(maskLayout, { mask: texture });
}

/** The bits of an `rgba16float` texture. Widths are multiples of 32, for rows to need no padding */
function pixels(output: unknown, width: number, height: number) {
  return {
    async read() {
      const buffer = root.device.createBuffer({ size: width * height * 8, usage: 1 | 8 });
      const encoder = root.device.createCommandEncoder();
      encoder.copyTextureToBuffer(
        { texture: root.unwrap(output as never) as unknown as GPUTexture },
        { buffer, bytesPerRow: width * 8 },
        [width, height],
      );
      root.device.queue.submit([encoder.finish()]);
      await buffer.mapAsync(1);
      return Array.from(new Uint16Array(buffer.getMappedRange()));
    },
  };
}

const buffers: Record<string, unknown> = {};
const constantFlood = flood.constant.with(mask(96, 64));
constantFlood.run();
buffers['flood/constant'] = pixels(constantFlood.sdfOutput, 96, 64);
cascades.constant.run();
buffers['cascades/constant'] = pixels(cascades.constant.output, 64, 64);

// The first is the same as the constant one
for (const [width, height] of [
  [96, 64],
  [64, 160],
] as const) {
  const sized = flood.staged({ width, height }).with(mask(width, height));
  sized.run();
  buffers[`flood/${width}x${height}`] = pixels(sized.sdfOutput, width, height);
}
for (const [width, height] of [
  [64, 64],
  [128, 96],
] as const) {
  const sized = cascades.staged({ width, height });
  sized.run();
  buffers[`cascades/${width}x${height}`] = pixels(sized.output, width, height);
}
light.write(d.vec4f(0.25, 0.25, 0.5, 0));
const moved = cascades.staged({ width: 64, height: 64 });
moved.run();
buffers['cascades/moved'] = pixels(moved.output, 64, 64);

(globalThis as { buffers?: unknown }).buffers = buffers;
