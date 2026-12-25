// The cache lives across build time and runtime: made in the arrow, resized and bound after it
import { d, tgpu } from 'typegpu';
import { init, precompile, runtime } from '@typegpu/prune';
import { perlin2d, perlin3d } from '@typegpu/noise';

const app = precompile((root) => {
  const config2 = perlin2d.dynamicCacheConfig();
  const config3 = perlin3d.dynamicCacheConfig({ prefix: 'noise_' });
  const layout = tgpu.bindGroupLayout({
    ...config2.layout,
    ...config3.layout,
    samples: { storage: d.arrayOf(d.vec2f), access: 'mutable' },
  });

  const cache2 = config2.instance(root, d.vec2u(8, 4));
  const makeCache3 = config3.instance(root);

  const sample = root
    .pipe(config2.inject(layout.$))
    .pipe(config3.inject(layout.$))
    .createGuardedComputePipeline((x) => {
      'use gpu';
      const pos = d.vec3f(d.f32(x) * 0.173, d.f32(x) * 0.031, d.f32(x) * 0.011) - 2;
      layout.$.samples[x] = d.vec2f(perlin2d.sample(pos.xy), perlin3d.sample(pos));
    });

  return {
    cache2,
    vec2u: d.vec2u,
    createCache: runtime((x: number, y: number, z: number) => makeCache3(d.vec3u(x, y, z))),
    resize: runtime((x: number, y: number) => {
      cache2.size = d.vec2u(x, y);
    }),
    createSamples: runtime(() => root.createBuffer(d.arrayOf(d.vec2f, 1024)).$usage('storage')),
    sample,
    layout,
  };
});

// Pruned shaders are always minified, so full TypeGPU has to do the same to compare them
const root = await init({ unstable_minify: true });
const { cache2, vec2u, createCache, resize, createSamples, sample, layout } = app(root);

const cache3 = createCache(4, 5, 6);
const other = createCache(2, 2, 2);

const run = (samples: ReturnType<typeof createSamples>, cache: typeof cache3) => {
  const group = root.createBindGroup(layout, { ...cache2.bindings, ...cache.bindings, samples });
  sample.with(group).dispatchThreads(1024);
  return samples;
};

const sizes = [Array.from(cache2.size)];
const before = run(createSamples(), cache3);
resize(8, 4);
cache2.size = vec2u(5, 7);
sizes.push(Array.from(cache2.size), Array.from(other.size));
const after = run(createSamples(), cache3);
const small = run(createSamples(), other);
other.destroy();
cache2.destroy();

(globalThis as { result?: unknown }).result = { sizes, keys: Object.keys(cache3.bindings) };
(globalThis as { buffers?: unknown }).buffers = { before, after, small };
