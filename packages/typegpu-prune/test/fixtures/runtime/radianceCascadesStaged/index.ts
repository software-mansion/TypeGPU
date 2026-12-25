// `create` of `@typegpu/radiance-cascades` as it is, staged, with sizes and outputs from runtime
import { d, std, tgpu } from 'typegpu';
import { init, precompile, runtime } from '@typegpu/prune';
import * as rc from '@typegpu/radiance-cascades';

const app = precompile((root) => {
  const sceneLayout = tgpu.bindGroupLayout({ light: { uniform: d.vec4f } });
  const forSize = runtime.staged(({ output, size, sdfResolution, renderAspect }: rc.SizedOptions) =>
    rc.create({
      root,
      // Listed one by one, as anything could be in an object from runtime
      output: output as rc.SizedOptions['output'] & object,
      size: size as { width: number; height: number },
      sdfResolution,
      renderAspect: renderAspect as number,
      mergeMode: 'bilinear-fix',
      baseStoredRayDim: 2,
      sdf: (uv) => {
        'use gpu';
        return std.distance(uv, sceneLayout.$.light.xy) - 0.1;
      },
      emission: () => {
        'use gpu';
        return d.vec3f(sceneLayout.$.light.z);
      },
    }),
  );
  const light = root.createUniform(d.vec4f, d.vec4f(0.5, 0.5, 1, 0));
  return { sceneLayout, forSize, light, target: d.textureStorage2d('rgba16float') };
});

const root = await init();
const { sceneLayout, forSize, light, target } = app(root);
const scene = root.createBindGroup(sceneLayout, { light: light.buffer });
const sdfResolution = { width: 320, height: 180 };

const sizes: unknown[] = [];
// The count of cascades, and so of passes, depends on the size
for (const [width, height] of [
  [64, 64],
  [1920, 1080],
  [90, 700],
] as const) {
  const cascades = forSize({ size: { width, height }, sdfResolution }).with(scene);
  cascades.run();
  sizes.push((cascades.output as unknown as { props: { size: unknown } }).props.size);
  cascades.destroy();
}

// Into a texture and a view of the app
const output = root
  .createTexture({ size: [256, 128], format: 'rgba16float' })
  .$usage('storage', 'sampled');
forSize({ output, sdfResolution }).with(scene).run();
const view = output.createView(target);
const intoView = forSize({ output: view, sdfResolution, renderAspect: 1 }).with(scene);
intoView.run();
intoView.destroy();

const errors = [
  () => forSize({ sdfResolution } as never),
  () => forSize({ size: { width: 8, height: 8 }, sdfResolution: { width: 0, height: 1 } }),
].map((fn) => {
  try {
    return fn();
  } catch (error) {
    return (error as Error).message;
  }
});

(globalThis as { result?: unknown }).result = {
  sizes,
  errors,
  same: Object.is(intoView.output, view),
};
