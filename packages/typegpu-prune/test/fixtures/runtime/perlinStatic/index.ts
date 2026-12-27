// The cache is made in the arrow just like the user's own pipelines, and fills itself once attached
import { common, d, tgpu } from 'typegpu';
import { precompile } from '@typegpu/prune';
import { perlin2d, perlin3d } from '@typegpu/noise';

const app = precompile((root) => {
  const cache2 = perlin2d.staticCache({ root, size: d.vec2u(8, 4) });
  const cache3 = perlin3d.staticCache({ root, size: d.vec3u(4, 5, 6) });
  const samples = root.createMutable(d.arrayOf(d.vec2f, 1024));

  const cached = root.pipe(cache2.inject()).pipe(cache3.inject());
  return {
    samples,
    sample: cached.createGuardedComputePipeline((x) => {
      'use gpu';
      // Goes over the size of the caches, where they wrap around
      const pos = d.vec3f(d.f32(x) * 0.173, d.f32(x) * 0.031, d.f32(x) * 0.011) - 2;
      samples.$[x] = d.vec2f(perlin2d.sample(pos.xy), perlin3d.sample(pos));
    }),
    draw: cached.createRenderPipeline({
      vertex: common.fullScreenTriangle,
      fragment: ({ uv }) => {
        'use gpu';
        return d.vec4f(d.vec3f(perlin3d.sample(d.vec3f(uv * 8, 0.5))), 1);
      },
    }),
    size: cache3.size,
    destroy: cache3.destroy,
  };
});

// Pruned shaders are always minified, so full TypeGPU has to do the same to compare them
const root = await tgpu.init({ unstable_minify: true });
const { samples, sample, draw, size, destroy } = app(root);

sample.dispatchThreads(1024);
if (typeof document !== 'undefined') {
  const canvas = document.querySelector('canvas') as HTMLCanvasElement;
  draw.withColorAttachment({ view: root.configureContext({ canvas }) }).draw(3);
}

(globalThis as { result?: unknown }).result = Array.from(size);
(globalThis as { buffers?: unknown }).buffers = { samples };
destroy();
