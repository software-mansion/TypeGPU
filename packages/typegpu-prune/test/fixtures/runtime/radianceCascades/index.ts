// `create` of `@typegpu/radiance-cascades`, with a size known at build time
import { d, std, tgpu } from 'typegpu';
import { init, precompile } from '@typegpu/prune';
import * as rc from '@typegpu/radiance-cascades';

const app = precompile((root) => {
  const sceneLayout = tgpu.bindGroupLayout({ light: { uniform: d.vec4f } });
  const cascades = rc.create({
    root,
    size: { width: 160, height: 90 },
    sdfResolution: { width: 320, height: 180 },
    sdf: (uv) => {
      'use gpu';
      return std.distance(uv, sceneLayout.$.light.xy) - 0.1;
    },
    emission: () => {
      'use gpu';
      return d.vec3f(sceneLayout.$.light.z);
    },
  });
  return { sceneLayout, cascades, light: root.createUniform(d.vec4f, d.vec4f(0.5, 0.5, 1, 0)) };
});

const root = await init();
const { sceneLayout, cascades, light } = app(root);

const lit = cascades.with(root.createBindGroup(sceneLayout, { light: light.buffer }));
await lit.initAsync();
lit.run();

// Together with other work of the app
const encoder = root.createCommandEncoder();
lit.run(encoder);
encoder.submit();

(globalThis as { result?: unknown }).result = {
  size: cascades.output.props.size,
  sameOutput: lit.output === cascades.output,
};
lit.destroy();
