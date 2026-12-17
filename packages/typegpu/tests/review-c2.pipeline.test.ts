import { expect, vi } from 'vitest';
import { d, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';

function pipelineInputs(device: GPUDevice) {
  const code = vi.mocked(device.createShaderModule).mock.calls.at(-1)?.[0].code;
  const buffers = vi.mocked(device.createRenderPipeline).mock.calls.at(-1)?.[0].vertex.buffers;
  const attributes = [...(buffers ?? [])][0]?.attributes;
  if (!code || !attributes) throw new Error('Missing vertex pipeline');
  return { code, attributes: [...attributes] };
}

it('R05 (pre-existing) vertex buffer locations agree with the shader when one input pins a location', ({
  root,
  device,
}) => {
  const layout = tgpu.vertexLayout(d.arrayOf(d.struct({ a: d.location(5, d.vec3f), b: d.u32 })));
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

  const { code, attributes } = pipelineInputs(device);
  const shaderLocationOfB = Number(/@location\((\d+)\) b: u32/.exec(code)?.[1]);
  const descriptorLocationOfB = attributes.find((a) => a.format === 'uint32')?.shaderLocation;
  expect(shaderLocationOfB).toBe(0);
  expect(descriptorLocationOfB).toBe(shaderLocationOfB);
});

it('R05 reserves later pins before assigning raw vertex input locations', ({ root, device }) => {
  const layout = tgpu.vertexLayout(d.arrayOf(d.struct({ a: d.f32, b: d.f32 })));
  const vertex = tgpu.vertexFn({
    in: { a: d.f32, b: d.location(0, d.f32) },
    out: { pos: d.builtin.position },
  })('{ return Out(vec4f(in.a, in.b, 0, 1)); }');
  root.createRenderPipeline({ attribs: layout.attrib, vertex }).initSync();

  const { code, attributes } = pipelineInputs(device);
  expect(code).toContain('@location(1) a: f32, @location(0) b: f32');
  expect(attributes.map((a) => a.shaderLocation)).toEqual([1, 0]);
});
