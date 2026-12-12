import { tgpu, d, std, common } from 'typegpu';
import { setupOrbitCamera } from '../../common/setup-orbit-camera.ts';
import { defineControls } from '../../common/defineControls.ts';
import { captureAtlas } from './capture.ts';
import { loadModel, modelVertexLayout } from './load-model.ts';
import {
  techniques,
  techniqueSlot,
  impostorVertex,
  impostorFragment,
  atlasFragment,
  type Technique,
} from './shaders.ts';
import { Camera, Instance, impostorLayout, instanceLayout, rotateY, shade } from './impostor.ts';

const root = await tgpu.init();
const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const context = root.configureContext({ canvas });
const [Teapot, Suzanne] = await Promise.all([
  loadModel(root, '/TypeGPU/assets/phong/teapot.obj'),
  loadModel(root, '/TypeGPU/assets/triplanar-mapping/suzanne.obj'),
]);
const models = { Teapot, Suzanne };
let model = Teapot;
let display: 'LOD' | 'Impostors' | 'Meshes' | 'Atlas' = 'LOD';
let technique: Technique = 'Parallax';
let instanceCount = 4096;
let lodDistance = 80;

const gridSide = 128;
const spacing = 4;
const placements = Array.from({ length: gridSide ** 2 }, (_, i) => [
  ((i % gridSide) - gridSide / 2 + Math.random() * 0.3) * spacing,
  0,
  (Math.floor(i / gridSide) - gridSide / 2 + Math.random() * 0.3) * spacing,
  Math.random() * 2 * Math.PI,
]).toSorted((a, b) => Math.hypot(a[0], a[2]) - Math.hypot(b[0], b[2]));
const staged = new Float32Array(placements.length * 4);
const instances = root.createBuffer(d.arrayOf(Instance, placements.length)).$usage('vertex');
let eye: ArrayLike<number> = [0, 0, 0];
let meshCount = 0;

function assignLods() {
  const range = display === 'Meshes' ? Infinity : display === 'Impostors' ? 0 : lodDistance;
  let impostorStart = instanceCount;
  meshCount = 0;
  for (let i = 0; i < instanceCount; i++) {
    const placement = placements[i];
    const distance = Math.hypot(placement[0] - eye[0], eye[1], placement[2] - eye[2]);
    staged.set(placement, (distance < range ? meshCount++ : --impostorStart) * 4);
  }
  instances.write(staged.buffer);
}

const camera = root.createUniform(Camera);
const light = root.createUniform(d.vec3f);
const sampler = root.createSampler({
  magFilter: 'linear',
  minFilter: 'linear',
  mipmapFilter: 'linear',
});
let atlas = captureAtlas(root, model);
const makeBindGroup = () =>
  root.createBindGroup(impostorLayout, {
    camera,
    light,
    sampler,
    normalAtlas: atlas.normal,
    heightAtlas: atlas.height,
  });
let bindGroup = makeBindGroup();
const depthStencil = {
  format: 'depth24plus',
  depthWriteEnabled: true,
  depthCompare: 'less',
} as const;
const meshPipeline = root.createRenderPipeline({
  attribs: { ...modelVertexLayout.attrib, ...instanceLayout.attrib },
  primitive: { cullMode: 'back' },
  depthStencil,
  multisample: { count: 4 },
  vertex: ({ position, normal, center, yaw }) => {
    'use gpu';
    const camera = impostorLayout.$.camera;
    return {
      $position: camera.viewProjection * d.vec4f(center + rotateY(position, yaw), 1),
      normal,
      yaw,
    };
  },
  fragment: ({ normal, yaw }) => {
    'use gpu';
    return d.vec4f(shade(std.normalize(normal), yaw), 1);
  },
});

const createImpostor = (technique: (typeof techniques)[Technique]) =>
  root.with(techniqueSlot, technique).createRenderPipeline({
    attribs: instanceLayout.attrib,
    primitive: { topology: 'triangle-strip' },
    depthStencil,
    multisample: { count: 4, alphaToCoverageEnabled: true },
    vertex: impostorVertex,
    fragment: impostorFragment,
  });
const impostors = {
  Nearest: createImpostor(techniques.Nearest),
  Blended: createImpostor(techniques.Blended),
  Parallax: createImpostor(techniques.Parallax),
};
const atlasPipeline = root.createRenderPipeline({
  vertex: common.fullScreenTriangle,
  fragment: atlasFragment,
});

const { cleanupCamera } = setupOrbitCamera(
  canvas,
  { initPos: d.vec4f(0, 25, 70, 1), minZoom: 5, maxZoom: 300 },
  (state) => {
    camera.write(state);
    eye = state.position;
  },
);

function createTargets() {
  const size = [canvas.width, canvas.height] as const;
  return {
    color: root
      .createTexture({ size, format: navigator.gpu.getPreferredCanvasFormat(), sampleCount: 4 })
      .$usage('render'),
    depth: root.createTexture({ size, format: 'depth24plus', sampleCount: 4 }).$usage('render'),
  };
}
let targets = createTargets();
const autoResizer = common.attachAutoResizer({
  root,
  canvas,
  onResize() {
    targets.color.destroy();
    targets.depth.destroy();
    targets = createTargets();
  },
});

let frameId = 0;
function frame(time: number) {
  if (display === 'Atlas') {
    atlasPipeline.with(bindGroup).withColorAttachment({ view: context }).draw(3);
  } else {
    const angle = time / 2000;
    light.write(std.normalize(d.vec3f(Math.cos(angle), 0.7, Math.sin(angle))));
    assignLods();

    const encoder = root.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: targets.color, resolveTarget: context }],
      depthStencilAttachment: { view: targets.depth },
    });
    if (meshCount > 0) {
      meshPipeline
        .with(modelVertexLayout, model.vertexBuffer)
        .with(instanceLayout, instances)
        .with(bindGroup)
        .with(pass)
        .draw(model.vertexCount, meshCount);
    }
    if (meshCount < instanceCount) {
      impostors[technique]
        .with(instanceLayout, instances)
        .with(bindGroup)
        .with(pass)
        .draw(4, instanceCount - meshCount, 0, meshCount);
    }
    pass.end();
    encoder.submit();
  }
  frameId = requestAnimationFrame(frame);
}
frameId = requestAnimationFrame(frame);

// #region Example controls and cleanup

export const controls = defineControls({
  Display: {
    initial: display,
    options: ['LOD', 'Impostors', 'Meshes', 'Atlas'],
    onSelectChange(value) {
      display = value;
    },
  },
  Technique: {
    initial: technique,
    options: ['Nearest', 'Blended', 'Parallax'],
    onSelectChange(value) {
      technique = value;
    },
  },
  Model: {
    initial: 'Teapot',
    options: ['Teapot', 'Suzanne'],
    onSelectChange(value) {
      if (model === models[value]) {
        return;
      }
      model = models[value];
      const previous = atlas;
      atlas = captureAtlas(root, model);
      bindGroup = makeBindGroup();
      previous.destroy();
    },
  },
  Instances: {
    initial: instanceCount,
    min: 1,
    max: placements.length,
    step: 1,
    onSliderChange(value) {
      instanceCount = value;
    },
  },
  'LOD distance': {
    initial: lodDistance,
    min: 0,
    max: 200,
    step: 1,
    onSliderChange(value) {
      lodDistance = value;
    },
  },
});

export function onCleanup() {
  cancelAnimationFrame(frameId);
  cleanupCamera();
  autoResizer.detach();
  root.destroy();
}

// #endregion
