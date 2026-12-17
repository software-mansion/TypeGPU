/**
 * Review C2 of the generator on the IR: pipelines. Every test here fails on purpose: each one
 * states a defect found by the review (see the v2 review-c2 report).
 */
import { expect } from 'vitest';
import { d, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';

it('R05 (pre-existing) vertex buffer locations agree with the shader when one input pins a location', ({
  root,
  device,
}) => {
  const layout = tgpu.vertexLayout(
    d.arrayOf(d.struct({ a: d.location(5, d.vec3f), b: d.u32 })),
  );
  const vertex = tgpu.vertexFn({
    in: { a: d.location(5, d.vec3f), b: d.u32 },
    out: { pos: d.builtin.position },
  })((input) => {
    'use gpu';
    return { pos: d.vec4f(input.a, d.f32(input.b)) };
  });
  const fragment = tgpu.fragmentFn({ out: d.vec4f })(() => {
    'use gpu';
    return d.vec4f(1);
  });
  root
    .createRenderPipeline({
      attribs: layout.attrib,
      vertex,
      fragment,
      targets: { format: 'rgba8unorm' },
    })
    .withColorAttachment({ view: {} as unknown as GPUTextureView })
    .with(layout, root.createBuffer(layout.schemaForCount(1)).$usage('vertex'))
    .draw(1);

  const code = device.mock.createShaderModule.mock.calls.at(-1)?.[0]?.code as string;
  const shaderLocationOfB = Number(/@location\((\d+)\) b: u32/.exec(code)?.[1]);
  const attributes = device.mock.createRenderPipeline.mock.calls.at(-1)?.[0]?.vertex?.buffers?.[0]
    ?.attributes as GPUVertexAttribute[];
  const descriptorLocationOfB = attributes.find((a) => a.format === 'uint32')?.shaderLocation;
  // Shader: `@location(0) b: u32`. Descriptor: uint32 at shaderLocation 6. WebGPU rejects the
  // pipeline (no attribute for location 0). Same on base.
  expect(descriptorLocationOfB).toBe(shaderLocationOfB);
});
