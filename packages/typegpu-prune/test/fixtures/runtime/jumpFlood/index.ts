// `createJumpFlood` of `@typegpu/sdf`, with a size known at build time
import { d, std, tgpu } from 'typegpu';
import { init, precompile } from '@typegpu/prune';
import { createJumpFlood } from '@typegpu/sdf';

const app = precompile((root) => {
  const maskLayout = tgpu.bindGroupLayout({ mask: { texture: d.texture2d() } });
  const jumpFlood = createJumpFlood({
    root,
    size: { width: 100, height: 60 },
    classify: (coord) => {
      'use gpu';
      return std.textureLoad(maskLayout.$.mask, d.vec2i(coord), 0).w > 0.5;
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
  // Without anything to bind, all of it is put together at build time
  const circle = createJumpFlood({
    root,
    size: { width: 32, height: 32 },
    classify: (coord) => {
      'use gpu';
      return std.distance(d.vec2f(coord), d.vec2f(16)) < 8;
    },
    getSdf: (_coord, _size, signedDist) => {
      'use gpu';
      return signedDist;
    },
    getColor: () => {
      'use gpu';
      return d.vec4f();
    },
  });
  return { maskLayout, jumpFlood, circle, texture2d: d.texture2d() };
});

const root = await init();
const { maskLayout, jumpFlood, circle, texture2d } = app(root);
const mask = () =>
  root.createBindGroup(maskLayout, {
    mask: root.createTexture({ size: [100, 60], format: 'rgba8unorm' }).$usage('sampled'),
  });

const first = jumpFlood.with(mask());
await first.initAsync();
first.run();
first.run();
// Executors share their textures and pipelines, and differ in their bind groups
const second = jumpFlood.with(mask());
second.initSync();
second.run();
circle.run();
root.unwrap(first.sdfOutput.createView(texture2d));

(globalThis as { result?: unknown }).result = {
  size: jumpFlood.sdfOutput.props.size,
  sameOutput: first.sdfOutput === second.sdfOutput,
  formats: [first.sdfOutput.props.format, first.colorOutput.props.format],
};
second.destroy();
circle.destroy();
