import { common, d, std, tgpu } from 'typegpu';
import { mat4 } from 'wgpu-matrix';
import { defineControls } from '../../common/defineControls.ts';
import { FaceCamera } from './camera.ts';
import {
  cameraLayout,
  createSpines,
  fragment,
  params,
  Params,
  spineTable,
  useCamera,
} from './shader.ts';

const root = await tgpu.init();
const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const context = root.configureContext({ canvas });
const resizer = common.attachAutoResizer({ root, canvas });
const camera = new FaceCamera(document.querySelector('video') as HTMLVideoElement);
const sampler = root.createSampler({ minFilter: 'linear', magFilter: 'linear' });
const uniforms = root.createUniform(Params);
const renderer = root.with(params, uniforms).with(spineTable, createSpines(root));
const pipeline = renderer.createRenderPipeline({ vertex: common.fullScreenTriangle, fragment });
const facePipeline = renderer.with(useCamera, true).createRenderPipeline({
  vertex: common.fullScreenTriangle,
  fragment,
});

let pointer: d.v2f | undefined;
let pressed = false;
function lookAtPointer(event: PointerEvent) {
  const bounds = canvas.getBoundingClientRect();
  // Pointer capture keeps sending events even outside the canvas.
  pointer = d.vec2f(
    std.saturate((event.clientX - bounds.left) / bounds.width) - 0.5,
    std.saturate((event.clientY - bounds.top) / bounds.height) - 0.5,
  );
}
canvas.onpointermove = lookAtPointer;
canvas.onpointerdown = (event) => {
  canvas.setPointerCapture(event.pointerId);
  lookAtPointer(event);
  pressed = true;
};
canvas.onlostpointercapture = () => {
  pressed = false;
};
canvas.onpointerleave = () => {
  pointer = undefined;
};

let debug = false;
let puff = 0;
let puffFrom = 0;
let puffTarget = 0;
let puffElapsed = 0;
let yaw = 0;
let pitch = 0;
const gaze = d.vec2f();
const glance = d.vec2f();
let lastTime = performance.now();
let nextGlance = lastTime / 1000 + 0.55;
let glanceStart = -1;
let nextBlink = lastTime / 1000 + 2;
let frame = requestAnimationFrame(draw);

function eyeDirection(time: number, dt: number) {
  const dx = (pointer?.x ?? 0) - gaze.x;
  const dy = (pointer?.y ?? 0) - gaze.y;
  const follow = 1 - Math.exp(-19 * dt);
  gaze.x += dx * follow;
  gaze.y += dy * follow;

  // Both eyes dart just off target, hold briefly, then settle back.
  if (time >= nextGlance) {
    const angle = Math.random() * 2 * Math.PI;
    const distance = 0.042 + Math.random() * 0.046;
    glance.x = Math.cos(angle) * distance;
    glance.y = Math.sin(angle) * distance * 0.7;
    glanceStart = time;
    nextGlance = time + 0.45 + Math.random() * 0.95;
  }
  const t = time - glanceStart;
  const dart = std.smoothstep(0, 0.04, t) - std.smoothstep(0.14, 0.21, t);
  const settled = 1 - std.smoothstep(0.01, 0.09, Math.hypot(dx, dy));
  const offset = dart * settled;
  return std.normalize(d.vec3f(gaze.x + glance.x * offset, gaze.y + glance.y * offset, -1.15));
}

function eyelids(time: number) {
  if (time > nextBlink + 0.28) {
    nextBlink = time + 2.5 + Math.random() * 4;
  }
  // The upper lid closes quickly, pauses briefly, then opens more slowly.
  const t = time - nextBlink;
  const blink = std.smoothstep(0, 0.1, t) - std.smoothstep(0.13, 0.28, t);
  const upper = std.mix(1.05, -0.22, blink);
  const lower = std.mix(1.1, 0.22, blink);
  return d.vec4f(Math.cos(upper), -Math.sin(upper), -Math.cos(lower), -Math.sin(lower));
}

// Underdamped spring starting from rest. Evaluate it directly so the
// rebound has the same timing even when a frame is skipped.
function inflationSpring(elapsed: number) {
  const stiffness = 360;
  const dampingRatio = 0.28;
  const decay = dampingRatio * Math.sqrt(stiffness);
  const frequency = Math.sqrt(stiffness - decay * decay);
  const envelope = Math.exp(-decay * elapsed);
  if (envelope < 0.001) {
    return 1;
  }
  const phase = frequency * elapsed;
  return 1 - envelope * (Math.cos(phase) + (decay / frequency) * Math.sin(phase));
}

function draw(timestamp: number) {
  const dt = Math.max(0, Math.min((timestamp - lastTime) / 1000, 0.1));
  lastTime = timestamp;
  const time = timestamp / 1000;
  const face = camera.face;
  const target = pressed || face?.puff ? 1 : 0;
  if (target !== puffTarget) {
    // A quick tap or a second press can reverse the motion midway.
    puffFrom = puff;
    puffTarget = target;
    puffElapsed = 0;
  }
  puffElapsed += dt;
  const progress =
    target === 1 ? inflationSpring(puffElapsed) : std.smoothstep(0, 0.8, puffElapsed);
  puff = std.mix(puffFrom, target, progress);

  const follow = 1 - Math.exp(-7 * dt);
  const targetYaw = face?.yaw ?? (pointer ? pointer.x * 0.3 : Math.sin(time * 0.83) * 0.15);
  const targetPitch = face?.pitch ?? (pointer ? pointer.y * 0.24 : Math.cos(time * 1.1) * 0.09);
  yaw += (Math.max(-0.55, Math.min(0.55, targetYaw)) - yaw) * follow;
  pitch += (Math.max(-0.42, Math.min(0.42, targetPitch)) - pitch) * follow;

  const rotation = mat4.rotationY(yaw, d.mat4x4f());
  mat4.rotateX(rotation, -pitch, rotation);
  if (!face) {
    const roll = 0.082 * Math.sin(time * 1.9 + 1.1) * (1 - 0.58 * puff);
    mat4.rotateZ(rotation, roll, rotation);
  }
  uniforms.write({
    rotation,
    resolution: d.vec2f(canvas.width, canvas.height),
    faceOval: face?.oval ?? d.vec4f(),
    gaze: eyeDirection(time, dt),
    lids: eyelids(time),
    time,
    puff,
    debug: Number(debug),
  });
  if (face && camera.video.readyState >= 2) {
    const group = root.createBindGroup(cameraLayout, {
      video: root.device.importExternalTexture({ source: camera.video }),
      sampler,
    });
    facePipeline.with(group).withColorAttachment({ view: context }).draw(3);
  } else {
    pipeline.withColorAttachment({ view: context }).draw(3);
  }
  frame = requestAnimationFrame(draw);
}

export const controls = defineControls({
  'Use camera': {
    initial: false,
    onToggleChange(enabled) {
      if (enabled) {
        void camera.start();
      } else {
        camera.stop();
      }
    },
  },
  Visualization: {
    initial: 'Full-color',
    options: ['Full-color', 'Distance'],
    onSelectChange(value) {
      debug = value === 'Distance';
    },
  },
});

export function onCleanup() {
  cancelAnimationFrame(frame);
  camera.stop();
  resizer.detach();
  canvas.onpointermove = null;
  canvas.onpointerdown = null;
  canvas.onlostpointercapture = null;
  canvas.onpointerleave = null;
  root.destroy();
}
