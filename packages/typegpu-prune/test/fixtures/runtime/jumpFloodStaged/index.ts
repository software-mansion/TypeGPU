// `createJumpFlood` of `@typegpu/sdf` as it is, staged: it takes the size along with everything else,
// and what doesn't depend on it is still done at build time
import { d, std, tgpu } from 'typegpu';
import { init, precompile, runtime } from '@typegpu/prune';
import { createJumpFlood } from '@typegpu/sdf';

const app = precompile((root) => {
  const maskLayout = tgpu.bindGroupLayout({ mask: { texture: d.texture2d() } });
  type Size = { width: number; height: number };
  const forSize = runtime.staged((size: Size) =>
    createJumpFlood({
      root,
      size,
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
    }),
  );
  // The same function also works at build time, for a size known then
  return { maskLayout, forSize, thumbnail: forSize({ width: 16, height: 16 }) };
});

const root = await init();
const { maskLayout, forSize, thumbnail } = app(root);
const mask = (width: number, height: number) =>
  root.createBindGroup(maskLayout, {
    mask: root.createTexture({ size: [width, height], format: 'rgba8unorm' }).$usage('sampled'),
  });

const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const sizes: number[][] = [];
let current = forSize(canvas).with(mask(canvas.width, canvas.height));

function frame() {
  current.run();
  sizes.push([...current.sdfOutput.props.size]);
}
function resize(width: number, height: number) {
  current.destroy();
  current = forSize({ width, height }).with(mask(width, height));
}

frame();
resize(1, 1);
frame();
resize(1023, 77);
await current.initAsync();
frame();
thumbnail.with(mask(16, 16)).run();

(globalThis as { result?: unknown }).result = { sizes, thumb: thumbnail.sdfOutput.props.size };
