import { describe, expect, vi } from 'vitest';
import { it } from 'typegpu-testing-utility';
import { createResolvedComputePipeline, createResolvedRenderPipeline } from 'typegpu/~internal';
import { d, tgpu } from 'typegpu';

describe('pipelines from resolved shaders', () => {
  it('uses the given code and layouts of compute pipelines', ({ root, device }) => {
    const layout = tgpu.bindGroupLayout({ value: { storage: d.f32, access: 'mutable' } });
    const code = '@compute @workgroup_size(1) fn main() {}';
    const pipeline = createResolvedComputePipeline(root, { code, bindGroupLayouts: [layout] });

    expect(device.mock.createShaderModule).not.toHaveBeenCalled();
    expect(() => pipeline.dispatchWorkgroups(1)).toThrow(/Missing bind groups/);

    const group = root.createBindGroup(layout, {
      value: root.createBuffer(d.f32).$usage('storage'),
    });
    pipeline.with(group).dispatchWorkgroups(1);
    pipeline.with(group).dispatchWorkgroups(1);

    expect(device.mock.createShaderModule).toHaveBeenCalledOnce();
    expect(device.mock.createShaderModule).toHaveBeenCalledWith(expect.objectContaining({ code }));
    expect(device.mock.createPipelineLayout).toHaveBeenCalledWith(
      expect.objectContaining({ bindGroupLayouts: [root.unwrap(layout)] }),
    );
  });

  it('defaults the format of targets to the preferred one, once created', ({ root, device }) => {
    const preferred = vi.spyOn(navigator.gpu, 'getPreferredCanvasFormat');
    const vertexLayout = tgpu.vertexLayout(d.arrayOf(d.vec2f));
    const vertexBuffers: GPUVertexBufferLayout[] = [
      { arrayStride: 8, attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 0 }] },
    ];
    const resolved = {
      code: '',
      bindGroupLayouts: [],
      vertexLayouts: [vertexLayout],
      vertexBuffers,
    };
    const pipeline = createResolvedRenderPipeline(root, {
      ...resolved,
      targets: [{ key: 'color', target: {} }, null, { key: 'glow', target: { format: 'r8unorm' } }],
      primitive: { topology: 'line-list' },
    });
    expect(preferred).not.toHaveBeenCalled();

    root.unwrap(pipeline);
    expect(device.mock.createRenderPipeline).toHaveBeenCalledWith(
      expect.objectContaining({
        vertex: { module: expect.anything(), buffers: vertexBuffers },
        fragment: {
          module: expect.anything(),
          targets: [{ format: 'bgra8unorm' }, null, { format: 'r8unorm' }],
        },
        primitive: { topology: 'line-list' },
      }),
    );

    // Only a vertex shader
    root.unwrap(createResolvedRenderPipeline(root, resolved));
    expect(device.mock.createRenderPipeline).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ fragment: expect.anything() }),
    );
  });
});
