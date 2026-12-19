import { tgpu, d, common, type TgpuCommandEncoder, type TgpuRoot } from 'typegpu';
import { Camera } from '../../common/setup-first-person-camera.ts';

const cameraLayout = tgpu.bindGroupLayout({ camera: { uniform: Camera } });

export const project = (position: d.v3f) => {
  'use gpu';
  const camera = cameraLayout.$.camera;
  return camera.projection * (camera.view * d.vec4f(position, 1));
};

export function createView(root: TgpuRoot, canvas: HTMLCanvasElement) {
  const context = root.configureContext({ canvas });
  const camera = root.createUniform(Camera);
  const bindGroup = root.createBindGroup(cameraLayout, { camera });

  const createDepth = () =>
    root
      .createTexture({ size: [canvas.width, canvas.height], format: 'depth32float' })
      .$usage('render', 'sampled');
  let depth = createDepth();

  const autoResizer = common.attachAutoResizer({
    root,
    canvas,
    onResize() {
      depth.destroy();
      depth = createDepth();
    },
  });

  return {
    camera,

    get depth() {
      return depth;
    },

    beginPass(encoder: TgpuCommandEncoder, loadOp: GPULoadOp = 'clear') {
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: context, loadOp, clearValue: [0.07, 0.08, 0.1, 1] }],
        depthStencilAttachment: { view: depth, depthLoadOp: loadOp },
      });
      pass.setBindGroup(bindGroup);

      return pass;
    },

    cleanup: autoResizer.detach,
  };
}
