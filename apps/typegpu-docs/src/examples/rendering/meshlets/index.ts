import { tgpu, d, std, type TgpuRenderPass } from 'typegpu';
import { hsvToRgb, linearToSrgb } from '@typegpu/color';
import { randf } from '@typegpu/noise';
import { defineControls } from '../../common/defineControls.ts';
import { setupFirstPersonCamera } from '../../common/setup-first-person-camera.ts';
import { setupOrbitCamera } from '../../common/setup-orbit-camera.ts';
import { type CullingTest, isCovered, isFacingAway, isOffScreen } from './culling.ts';
import { createPyramid, depthPyramid } from './pyramid.ts';
import { loadScene, repeat, TRIANGLES_PER_MESHLET } from './scene.ts';
import { createView, project } from './view.ts';

const ROOMS_PER_SIDE = 5;
const ROOM_SIZE = d.vec3f(10.3, 0, 8.6);

const WORKGROUP_SIZE = 64;

const root = await tgpu.init();
const [mainCanvas, overviewCanvas] = document.querySelectorAll('canvas');

const roomOffset = (index: number) => {
  'use gpu';
  const cell = d.vec3f(index % ROOMS_PER_SIDE, 0, std.intdiv(index, d.u32(ROOMS_PER_SIDE)));
  return (cell - (ROOMS_PER_SIDE - 1) / 2) * ROOM_SIZE;
};

const room = await loadScene(root, '/TypeGPU/assets/meshlets/classroom.meshlets');
const school = repeat(room, ROOMS_PER_SIDE ** 2, roomOffset);

const overview = createView(root, overviewCanvas);
const overviewCamera = setupOrbitCamera(
  overviewCanvas,
  { initPos: [-14, 25, 24, 1], target: [0, 0, 0, 1] },
  ({ view, projection }) => overview.camera.patch({ view, projection }),
);

function moveOverview({ x, z }: d.v4f) {
  const { position, targetPos } = overviewCamera.camera;
  const dx = x - targetPos[0];
  const dz = z - targetPos[2];
  overviewCamera.targetCamera([position[0] + dx, position[1], position[2] + dz, 1], [x, 0, z, 1]);
}

const main = createView(root, mainCanvas);
const mainCamera = setupFirstPersonCamera(
  mainCanvas,
  {
    initPos: d.vec3f(0.9, 1.6, 3.8),
    target: d.vec3f(0.9, 1.3, 0.5),
    speed: d.vec3f(0.002, 0.04, 0.2),
  },
  (state) => {
    main.camera.write(state);
    moveOverview(state.pos);
  },
);

const idLayout = tgpu.vertexLayout(d.arrayOf(d.u32), 'instance');
const showMeshlets = root.createUniform(d.u32);
const sunDirection = std.normalize(d.vec3f(0.35, 1, 0.2));

const meshletPipeline = root.createRenderPipeline({
  attribs: { id: idLayout.attrib },
  primitive: { cullMode: 'back' },
  depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
  vertex: ({ id, $vertexIndex }) => {
    'use gpu';
    const meshlet = school.meshletAt(id);
    // Pads smaller meshlets with empty triangles
    const corner = std.min($vertexIndex, meshlet.indexCount - 1);
    const vertex = school.vertexAt(meshlet.firstIndex + corner);

    randf.seed(d.f32(id));
    const meshletColor = hsvToRgb(d.vec3f(randf.sample(), 0.6, 0.85));
    const roomColor = std.unpack4x8unorm(meshlet.color).xyz;

    return {
      $position: project(vertex.position),
      normal: std.unpack4x8snorm(vertex.normal).xyz,
      color: std.select(roomColor, meshletColor, showMeshlets.$ === 1),
    };
  },
  fragment: ({ normal, color }) => {
    'use gpu';
    const facing = std.normalize(normal);
    const light = 0.8 * std.saturate(std.dot(facing, sunDirection)) + 0.125 * facing.y + 0.2;
    return d.vec4f(linearToSrgb(color * light), 1);
  },
});

const DrawArgs = d.struct({
  vertexCount: d.u32,
  meshletCount: d.atomic(d.u32),
  firstVertex: d.u32,
  firstInstance: d.u32,
});

function createDrawList() {
  const ids = root.createMutable(idLayout.schemaForCount(school.meshletCount));
  const args = root.createMutable(DrawArgs, (buffer) =>
    buffer.patch({ vertexCount: TRIANGLES_PER_MESHLET * 3 }),
  );
  const pipeline = meshletPipeline.with(idLayout, ids.buffer.$usage('vertex'));
  const indirect = args.buffer.$usage('indirect');

  return {
    count: tgpu.bufferRegion(indirect, d.atomic(d.u32), (value) => value.meshletCount),

    add: (id: number) => {
      'use gpu';
      const slot = std.atomicAdd(args.$.meshletCount, 1);
      ids.$[slot] = id;
    },

    draw(pass: TgpuRenderPass) {
      pipeline.with(pass).drawIndirect(indirect);
    },
  };
}

const visible = createDrawList();
const revealed = createDrawList();
const wasVisible = root.createMutable(d.arrayOf(d.u32, school.meshletCount));

const pyramid = createPyramid(root);
const cullingTests = tgpu.slot<CullingTest[]>();

const cull = tgpu.computeFn({
  in: { gid: d.builtin.globalInvocationId },
  workgroupSize: [WORKGROUP_SIZE],
})(({ gid }) => {
  'use gpu';
  const id = gid.x;
  if (id >= school.meshletCount) {
    return;
  }

  const meshlet = school.meshletAt(id);
  for (const isHidden of tgpu.unroll(cullingTests.$)) {
    if (isHidden(main.camera.$, meshlet)) {
      wasVisible.$[id] = 0;
      return;
    }
  }

  visible.add(id);
  if (wasVisible.$[id] === 0) {
    wasVisible.$[id] = 1;
    revealed.add(id);
  }
});

const allTests = [isOffScreen, isFacingAway, isCovered];
const enabledTests = new Set(allTests);

const createCullPipeline = () =>
  root
    .with(
      cullingTests,
      allTests.filter((test) => enabledTests.has(test)),
    )
    .with(depthPyramid, pyramid.view)
    .createComputePipeline({ compute: cull });

let cullPipeline = createCullPipeline();

const corners = tgpu.const(d.arrayOf(d.vec2f), [
  d.vec2f(-1),
  d.vec2f(1, -1),
  d.vec2f(1),
  d.vec2f(-1, 1),
]);

const frustumPipeline = root.createRenderPipeline({
  primitive: { topology: 'line-strip' },
  depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'always' },
  vertex: ({ $vertexIndex, $instanceIndex }) => {
    'use gpu';
    const camera = main.camera.$;
    const eye = camera.pos.xyz;
    // Each instance draws a corner, the next corner and the camera
    const corner = corners.$[($instanceIndex + $vertexIndex) % 4];
    // Corner of the far plane, back in world space
    const far = camera.viewInverse * (camera.projectionInverse * d.vec4f(corner, 1, 1));
    const reach = std.normalize(far.xyz / far.w - eye) * 12;

    const position = std.select(eye + reach, eye, $vertexIndex === 2);
    return { $position: project(position) };
  },
  fragment: () => {
    'use gpu';
    return d.vec4f(1, 0.8, 0.2, 1);
  },
});

let frameId = requestAnimationFrame(function frame() {
  mainCamera.updatePosition();

  const encoder = root.createCommandEncoder();

  // Still the list from the previous frame, which hides most of the school
  const firstPass = main.beginPass(encoder);
  visible.draw(firstPass);
  firstPass.end();

  pyramid.build(encoder, main.depth);
  visible.count.clear(encoder);
  revealed.count.clear(encoder);
  cullPipeline.with(encoder).dispatchWorkgroups(Math.ceil(school.meshletCount / WORKGROUP_SIZE));

  const secondPass = main.beginPass(encoder, 'load');
  revealed.draw(secondPass);
  secondPass.end();

  const overviewPass = overview.beginPass(encoder);
  visible.draw(overviewPass);
  frustumPipeline.with(overviewPass).draw(3, 4);
  overviewPass.end();

  encoder.submit();

  frameId = requestAnimationFrame(frame);
});

// #region Example controls and cleanup

const toggleTest = (test: CullingTest) => ({
  initial: true,
  onToggleChange(enabled: boolean) {
    if (enabled) {
      enabledTests.add(test);
    } else {
      enabledTests.delete(test);
    }
    cullPipeline = createCullPipeline();
  },
});

export const controls = defineControls({
  'skip off screen': toggleTest(isOffScreen),
  'skip facing away': toggleTest(isFacingAway),
  'skip covered': toggleTest(isCovered),
  'show meshlets': {
    initial: true,
    onToggleChange: (value) => showMeshlets.write(Number(value)),
  },
});

export function onCleanup() {
  cancelAnimationFrame(frameId);
  mainCamera.cleanupCamera();
  overviewCamera.cleanupCamera();
  main.cleanup();
  overview.cleanup();
  root.destroy();
}

// #endregion
