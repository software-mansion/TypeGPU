import { LineControlPoint, lines } from '@typegpu/geometry';
import { tgpu, common } from 'typegpu';
import { arrayOf, builtin, f32, struct, u32, vec2f, vec4f } from 'typegpu/data';
import { clamp, mix, normalize } from 'typegpu/std';
import { defineControls } from '../../common/defineControls.ts';

const root = await tgpu.init({
  adapter: {
    powerPreference: 'high-performance',
  },
});
const device = root.device;

const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const context = root.configureContext({ canvas, alphaMode: 'premultiplied' });

const presentationFormat = navigator.gpu.getPreferredCanvasFormat();

const Uniforms = struct({
  stepSize: f32,
  frameCount: u32,
});

const uniformsBuffer = root
  .createBuffer(Uniforms, {
    stepSize: 0.008,
    frameCount: 0,
  })
  .$usage('uniform');

const PARTICLE_COUNT = 1000;
const TRAIL_LENGTH = 20;

const ParticleTrail = struct({
  positions: arrayOf(vec2f, TRAIL_LENGTH),
});

const particleTrailsBuffer = root
  .createBuffer(
    arrayOf(ParticleTrail, PARTICLE_COUNT),
    Array.from({ length: PARTICLE_COUNT }).map(() => {
      const x = 0.8 * (2 * Math.random() - 1);
      const y = 0.8 * (2 * Math.random() - 1);
      return {
        positions: Array.from({ length: TRAIL_LENGTH }).map(() => vec2f(x, y)),
      };
    }),
  )
  .$usage('storage');

const bindGroupLayout = tgpu.bindGroupLayout({
  uniforms: {
    uniform: Uniforms,
  },
  particles: {
    storage: (n: number) => arrayOf(ParticleTrail, n),
  },
});

const bindGroupLayoutWritable = tgpu.bindGroupLayout({
  uniforms: {
    uniform: Uniforms,
  },
  particles: {
    storage: (n: number) => arrayOf(ParticleTrail, n),
    access: 'mutable',
  },
});

const bindGroup = root.createBindGroup(bindGroupLayout, {
  uniforms: uniformsBuffer,
  particles: particleTrailsBuffer,
});

const bindGroupWritable = root.createBindGroup(bindGroupLayoutWritable, {
  uniforms: uniformsBuffer,
  particles: particleTrailsBuffer,
});

const vectorField = tgpu.fn(
  [vec2f],
  vec2f,
)((pos) => {
  'use gpu';
  return normalize(vec2f(-pos.y, pos.x));
});

const WORKGROUP_SIZE = 64;
const advectCompute = tgpu.computeFn({
  in: { globalInvocationId: builtin.globalInvocationId },
  workgroupSize: [WORKGROUP_SIZE],
})(({ globalInvocationId }) => {
  'use gpu';
  const stepSize = bindGroupLayoutWritable.$.uniforms.stepSize;
  const frameCount = bindGroupLayoutWritable.$.uniforms.frameCount;
  const particleIndex = globalInvocationId.x;
  const particle = bindGroupLayoutWritable.$.particles[particleIndex];
  const currentPosIndex = frameCount % TRAIL_LENGTH;
  const prevPosIndex = (TRAIL_LENGTH + frameCount - 1) % TRAIL_LENGTH;
  const pos = particle.positions[prevPosIndex];
  const v0 = vectorField(pos);
  const v1 = vectorField(pos + v0 * (0.5 * stepSize));
  const newPos = pos + v1 * stepSize;
  particle.positions[currentPosIndex] = vec2f(newPos);
  bindGroupLayoutWritable.$.particles[particleIndex] = ParticleTrail(particle);
});

const source = lines.polyline({
  pathCount: PARTICLE_COUNT,
  pointCount: TRAIL_LENGTH,
  startCap: lines.arrowCap(),
  endCap: lines.buttCap(),
  subdivisions: 3,
  pointAt: (particle, i) => {
    'use gpu';
    const head = bindGroupLayout.$.uniforms.frameCount % TRAIL_LENGTH;
    const index = (head + TRAIL_LENGTH - i) % TRAIL_LENGTH;
    return LineControlPoint({
      position: bindGroupLayout.$.particles[particle].positions[index],
      radius: 0.004 * (1 - f32(i) / TRAIL_LENGTH),
    });
  },
});

const trails = lines.bakeIndices(root, source);

const mainVertex = tgpu.vertexFn({
  in: {
    instanceIndex: builtin.instanceIndex,
    vertexIndex: builtin.vertexIndex,
  },
  out: {
    outPos: builtin.position,
    position: vec2f,
    trailPosition: f32,
  },
})(({ vertexIndex, instanceIndex }) => {
  'use gpu';
  const p = trails.vertexAt(vertexIndex, instanceIndex);
  return {
    outPos: vec4f(p.vertexPosition, 0, 1),
    position: p.vertexPosition,
    trailPosition: f32(p.segmentIndex) / (TRAIL_LENGTH - 1),
  };
});

const mainFragment = tgpu.fragmentFn({
  in: {
    position: vec2f,
    trailPosition: f32,
  },
  out: vec4f,
})(({ position, trailPosition }) => {
  'use gpu';
  const opacity = clamp(f32(3) * (1 - trailPosition), 0, 1);
  return mix(
    vec4f(0.77, 0.39, 1, opacity),
    vec4f(0.11, 0.44, 0.94, opacity),
    position.x * 0.5 + 0.5,
  );
});

const alphaBlend: GPUBlendState = {
  color: {
    operation: 'add',
    srcFactor: 'src-alpha',
    dstFactor: 'one-minus-src-alpha',
  },
  alpha: { operation: 'add', srcFactor: 'one', dstFactor: 'one' },
};

const advect = root.createComputePipeline({ compute: advectCompute });
const fill = root
  .createRenderPipeline({
    vertex: mainVertex,
    fragment: mainFragment,
    targets: { format: presentationFormat, blend: alphaBlend },
  })
  .pipe(trails.inject());

const draw = () => {
  uniformsBuffer.patch({ frameCount });
  advect.with(bindGroupWritable).dispatchWorkgroups(Math.ceil(PARTICLE_COUNT / WORKGROUP_SIZE));
  fill
    .with(bindGroup)
    .withColorAttachment({
      view: context,
      clearValue: [1, 1, 1, 1],
    })
    .drawIndexed(trails.indexCount, trails.instanceCount);
};

let frameId = -1;
let frameCount = 0;
let play = true;
const framesInFlight = new Set<number>();

const runAnimationFrame = () => {
  const frameIdLocal = frameId;
  if (play && framesInFlight.size < 3) {
    draw();
    frameCount++;
    framesInFlight.add(frameIdLocal);
    void device.queue.onSubmittedWorkDone().then(() => {
      framesInFlight.delete(frameIdLocal);
    });
  }
  frameId = requestAnimationFrame(runAnimationFrame);
};
runAnimationFrame();

const autoResizer = common.attachAutoResizer({
  root,
  canvas,
  onResize() {
    // Keeping the aspect ratio 1:1
    const size = Math.min(canvas.width, canvas.height);
    canvas.width = size;
    canvas.height = size;
    draw();
  },
});

// #region Example controls & Cleanup

export const controls = defineControls({
  Play: {
    initial: true,
    onToggleChange: (value) => {
      play = value;
    },
  },
});

export function onCleanup() {
  autoResizer.detach();
  trails.destroy();
  root.destroy();
  cancelAnimationFrame(frameId);
}

// #endregion
