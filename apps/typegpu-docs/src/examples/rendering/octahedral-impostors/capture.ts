import { d, type TgpuRoot } from 'typegpu';
import { mat4 } from 'wgpu-matrix';
import { modelVertexLayout, type Model } from './load-model.ts';
import {
  captureDistance,
  captureRadius,
  frameBasis,
  modelRadius,
  octDecode,
  viewsPerAxis,
  frameResolution,
} from './impostor.ts';

export function captureAtlas(root: TgpuRoot, model: Model) {
  const frameCount = viewsPerAxis ** 2;

  const size = [frameResolution, frameResolution, frameCount] as const;
  const mipLevelCount = Math.log2(frameResolution) + 1;
  const normal = root
    .createTexture({ size, format: 'rgba8unorm', mipLevelCount })
    .$usage('render', 'sampled');
  const height = root
    .createTexture({ size, format: 'r16float', mipLevelCount })
    .$usage('render', 'sampled');
  const depthBuffer = root
    .createTexture({ size: [frameResolution, frameResolution], format: 'depth24plus' })
    .$usage('render');

  const captureMatrix = root.createUniform(d.mat4x4f);
  const renderCapture = root
    .createRenderPipeline({
      attribs: modelVertexLayout.attrib,
      targets: { normal: { format: 'rgba8unorm' }, height: { format: 'r16float' } },
      primitive: { cullMode: 'back' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      vertex: ({ position, normal }) => {
        'use gpu';
        return { $position: captureMatrix.$ * d.vec4f(position, 1), normal };
      },
      fragment: ({ normal, $position }) => {
        'use gpu';
        return {
          normal: d.vec4f((normal + 1) * 0.5, 1),
          height: d.vec4f(captureDistance * (1 - 2 * $position.z), 0, 0, 0),
        };
      },
    })
    .with(modelVertexLayout, model.vertexBuffer)
    .withDepthStencilAttachment({ view: depthBuffer });

  const projection = mat4.ortho(
    -captureRadius,
    captureRadius,
    -captureRadius,
    captureRadius,
    0,
    2 * captureDistance,
    d.mat4x4f(),
  );

  for (let layer = 0; layer < frameCount; layer++) {
    const coordinates = d.vec2f(layer % viewsPerAxis, Math.floor(layer / viewsPerAxis));
    const direction = octDecode(coordinates.div(viewsPerAxis - 1));
    const { up } = frameBasis(direction);
    const view = mat4.lookAt(direction.mul(captureDistance), [0, 0, 0], up, d.mat4x4f());
    captureMatrix.write(mat4.mul(projection, view, d.mat4x4f()));

    const frameView = { baseArrayLayer: layer, arrayLayerCount: 1, mipLevelCount: 1 };
    renderCapture
      .withColorAttachment({
        normal: { view: normal.createView('render', frameView) },
        height: {
          view: height.createView('render', frameView),
          clearValue: [-modelRadius, 0, 0, 0],
        },
      })
      .draw(model.vertexCount);
  }

  normal.generateMipmaps();
  height.generateMipmaps();
  depthBuffer.destroy();
  captureMatrix.buffer.destroy();
  return {
    normal: normal.createView(d.texture2dArray()),
    height: height.createView(d.texture2dArray()),
    destroy() {
      normal.destroy();
      height.destroy();
    },
  };
}
