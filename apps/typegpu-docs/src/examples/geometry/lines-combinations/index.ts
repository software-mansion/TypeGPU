import { lines } from '@typegpu/geometry';
import { tgpu, common, type ColorAttachment } from 'typegpu';
import { builtin, f32, interpolate, struct, u32, vec2f, vec3f, vec4f } from 'typegpu/data';
import { clamp, cos, fwidth, intdiv, min, mix, select, sin, smoothstep } from 'typegpu/std';
import { type TestCase, testCases } from './testCases.ts';
import { defineControls } from '../../common/defineControls.ts';

const root = await tgpu.init({
  adapter: { powerPreference: 'high-performance' },
  device: { requiredFeatures: ['timestamp-query'] },
});
const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const context = root.configureContext({ canvas, alphaMode: 'premultiplied' });
const presentationFormat = navigator.gpu.getPreferredCanvasFormat();

const createMsaaTexture = () => {
  return root
    .createTexture({
      size: [canvas.width, canvas.height],
      format: presentationFormat,
      sampleCount: 4,
    })
    .$usage('render');
};

let msaaTexture = createMsaaTexture();

const Uniforms = struct({
  time: f32,
  fillType: u32,
});

const uniforms = root.createUniform(Uniforms, { time: 0, fillType: 1 });

const varyings = {
  instanceIndex: interpolate('flat', u32),
  vertexIndex: interpolate('flat', u32),
  xy: vec2f,
  across: f32,
};

const mainFragment = tgpu.fragmentFn({
  in: {
    ...varyings,
    frontFacing: builtin.frontFacing,
    screenPosition: builtin.position,
  },
  out: vec4f,
})(({ instanceIndex, vertexIndex, frontFacing, screenPosition, xy, across }) => {
  'use gpu';
  const fillType = uniforms.$.fillType;
  let color = vec3f();
  const colors = [
    vec3f(1, 0, 0), // 0
    vec3f(0, 1, 0), // 1
    vec3f(0, 0, 1), // 2
    vec3f(1, 0, 1), // 3
    vec3f(1, 1, 0), // 4
    vec3f(0, 1, 1), // 5
    vec3f(0.75, 0.25, 0.25), // 6
    vec3f(0.25, 0.75, 0.25), // 7
    vec3f(0.25, 0.25, 0.75), // 8
  ];
  if (fillType === 1) {
    // typegpu gradient
    color = mix(vec3f(0.77, 0.39, 1), vec3f(0.11, 0.44, 0.94), xy.x * 0.5 + 0.5);
  }
  if (fillType === 2) {
    let t = cos(across * 10);
    t = clamp(t / fwidth(t), 0, 1);
    color = mix(vec3f(0.77, 0.39, 1), vec3f(0.11, 0.44, 0.94), t);
  }
  if (fillType === 3) {
    color = vec3f(colors[vertexIndex % colors.length]);
  }
  if (fillType === 4) {
    color = vec3f(colors[instanceIndex % colors.length]);
  }
  color = color * (0.8 + 0.2 * smoothstep(1, 0.5, across));
  if (frontFacing) {
    return vec4f(color, 0.5);
  }
  return vec4f(
    color,
    select(f32(0), f32(1), (u32(screenPosition.x) >>> 3) % 2 !== (u32(screenPosition.y) >>> 3) % 2),
  );
});

const outlineFragment = tgpu.fragmentFn({
  in: {
    _unused: builtin.frontFacing,
  },
  out: vec4f,
})(() => {
  'use gpu';
  return vec4f(0, 0, 0, 0.2);
});

const alphaBlend: GPUBlendState = {
  color: {
    operation: 'add',
    srcFactor: 'src-alpha',
    dstFactor: 'one-minus-src-alpha',
  },
  alpha: { operation: 'add', srcFactor: 'one', dstFactor: 'one' },
};

const CIRCLE_SEGMENT_COUNT = 256;
const CIRCLE_MIN_STEP = (2 * Math.PI) / CIRCLE_SEGMENT_COUNT;
const CIRCLE_MAX_STEP = Math.PI / 8;
const CIRCLE_DASH_LEN = 0.0025 * Math.PI;

let testCase: TestCase = testCases.arms;
let join = lines.roundJoin();
let startCap = lines.roundCap();
let endCap = lines.roundCap();

function createPipelines() {
  const { pointCount, pathCount = 1, closed = false, pointAt: sample } = testCase;
  const pointAt = (path: number, i: number) => {
    'use gpu';
    return sample(i, uniforms.$.time, path);
  };
  const options = {
    pointCount,
    pathCount,
    closed,
    pointAt,
    join,
    startCap,
    endCap,
  };
  const stroke = lines.bakeIndices(
    root,
    lines.polyline({ ...options, mode: oneSided ? 'left' : 'fill' }),
  );
  const edges = lines.bakeIndices(root, lines.polyline({ ...options, mode: 'wireframe' }));

  const state = {
    targets: { format: presentationFormat, blend: alphaBlend },
    multisample: { count: multisample ? 4 : 1 },
  };
  const fill = root
    .createRenderPipeline({
      ...state,
      vertex: tgpu.vertexFn({
        in: { vertexIndex: builtin.vertexIndex, instanceIndex: builtin.instanceIndex },
        out: { position: builtin.position, ...varyings },
      })(({ vertexIndex, instanceIndex }) => {
        'use gpu';
        const p = stroke.vertexAt(vertexIndex, instanceIndex);
        return {
          position: p.clipPosition,
          xy: p.vertexPosition,
          across: p.across,
          instanceIndex,
          vertexIndex,
        };
      }),
      fragment: mainFragment,
    })
    .pipe(stroke.inject());
  const outline = root
    .createRenderPipeline({
      ...state,
      vertex: edges.vertex,
      primitive: { topology: edges.topology },
      fragment: outlineFragment,
    })
    .pipe(edges.inject());
  const centerline = root.createRenderPipeline({
    ...state,
    vertex: ({ $vertexIndex, $instanceIndex }) => {
      'use gpu';
      const point = pointAt($instanceIndex, $vertexIndex % pointCount);
      return { $position: vec4f(point.position, 0, 1) };
    },
    fragment: outlineFragment,
    primitive: { topology: 'line-strip' },
  });
  const circles = root.createRenderPipeline({
    ...state,
    vertex: ({ $vertexIndex, $instanceIndex }) => {
      'use gpu';
      const point = pointAt(intdiv($instanceIndex, pointCount), $instanceIndex % pointCount);
      const step = clamp(CIRCLE_DASH_LEN / point.radius, CIRCLE_MIN_STEP, CIRCLE_MAX_STEP);
      const angle = min(2 * Math.PI, step * f32($vertexIndex));
      const unit = vec2f(cos(angle), sin(angle));
      return { $position: vec4f(point.position + unit * point.radius, 0, 1) };
    },
    fragment: outlineFragment,
    primitive: { topology: 'line-list' },
  });

  return {
    draw(attachment: ColorAttachment) {
      const background = { ...attachment, loadOp: 'clear' } as const;
      if (fillType === 0) {
        const encoder = root.createCommandEncoder();
        encoder.beginRenderPass({ colorAttachments: background }).end();
        encoder.submit();
      } else {
        fill
          .withColorAttachment(background)
          .withPerformanceCallback((start, end) => {
            if (frameId % 20 === 0) {
              console.log(`${(Number(end - start) * 1e-6).toFixed(2)} ms`);
            }
          })
          .drawIndexed(stroke.indexCount, stroke.instanceCount);
      }
      if (wireframe) {
        outline.withColorAttachment(attachment).drawIndexed(edges.indexCount, edges.instanceCount);
      }
      if (showRadii) {
        circles
          .withColorAttachment(attachment)
          .draw(CIRCLE_SEGMENT_COUNT + 1, pathCount * pointCount);
        centerline
          .withColorAttachment(attachment)
          .draw(closed ? pointCount + 1 : pointCount, pathCount);
      }
    },
    destroy() {
      stroke.destroy();
      edges.destroy();
    },
  };
}

let multisample = true;
let showRadii = false;
let wireframe = false;
let oneSided = false;
let fillType = 1;
let animationSpeed = 1;
let reverse = false;

let pipelines = createPipelines();

function rebuild() {
  pipelines.destroy();
  pipelines = createPipelines();
}

const draw = (timeMs: number) => {
  uniforms.patch({ time: timeMs * 1e-3 });
  pipelines.draw({
    view: multisample ? msaaTexture : context,
    resolveTarget: multisample ? context : undefined,
    clearValue: [1, 1, 1, 1],
    loadOp: 'load',
  });
};

let time = 0;
let lastFrameTime = 0;
let frameId = -1;
const runAnimationFrame = (timeMs: number) => {
  const deltaTime = timeMs - lastFrameTime;
  draw(time);
  frameId = requestAnimationFrame(runAnimationFrame);
  time += deltaTime * animationSpeed * (reverse ? -1 : 1);
  lastFrameTime = timeMs;
};
runAnimationFrame(0);

const autoResizer = common.attachAutoResizer({
  root,
  canvas,
  onResize() {
    // Keeping the aspect ratio 1:1
    const size = Math.min(canvas.width, canvas.height);
    canvas.width = size;
    canvas.height = size;

    msaaTexture.destroy();
    msaaTexture = createMsaaTexture();
    draw(time);
  },
});

const joinOptions = {
  bevel: lines.bevelJoin(),
  miter: lines.miterJoin(),
  round: lines.roundJoin(),
};

const capOptions = {
  arrow: lines.arrowCap({ width: 1.75, slant: -0.8 }),
  butt: lines.buttCap(),
  round: lines.roundCap(),
  square: lines.squareCap(),
  triangle: lines.triangleCap(),
  wedge: lines.wedgeCap(),
};

const fillOptions = {
  none: 0,
  solid: 1,
  distanceToSegment: 2,
  triangle: 3,
  instance: 4,
};

// #region Example controls & Cleanup

export const controls = defineControls({
  'MSAA x4': {
    initial: multisample,
    onToggleChange: (value: boolean) => {
      multisample = value;
      rebuild();
    },
  },
  'Test Case': {
    initial: 'arms',
    options: Object.keys(testCases),
    onSelectChange: async (selected) => {
      testCase = testCases[selected as keyof typeof testCases];
      rebuild();
    },
  },
  'Start Cap': {
    initial: 'round',
    options: Object.keys(capOptions),
    onSelectChange: async (selected) => {
      startCap = capOptions[selected as keyof typeof capOptions];
      rebuild();
    },
  },
  'End Cap': {
    initial: 'round',
    options: Object.keys(capOptions),
    onSelectChange: async (selected) => {
      endCap = capOptions[selected as keyof typeof capOptions];
      rebuild();
    },
  },
  Join: {
    initial: 'round',
    options: Object.keys(joinOptions),
    onSelectChange: async (selected) => {
      join = joinOptions[selected as keyof typeof joinOptions];
      rebuild();
    },
  },
  Fill: {
    initial: 'solid',
    options: Object.keys(fillOptions),
    onSelectChange: async (selected) => {
      fillType = fillOptions[selected as keyof typeof fillOptions];
      uniforms.patch({ fillType });
    },
  },
  Wireframe: {
    initial: wireframe,
    onToggleChange: (value: boolean) => {
      wireframe = value;
    },
  },
  'One sided': {
    initial: oneSided,
    onToggleChange: (value: boolean) => {
      oneSided = value;
      rebuild();
    },
  },
  'Radius and centerline': {
    initial: showRadii,
    onToggleChange: (value: boolean) => {
      showRadii = value;
    },
  },
  'Animation speed': {
    initial: animationSpeed,
    min: 0,
    step: 0.001,
    max: 5,
    onSliderChange: (value) => {
      animationSpeed = value;
    },
  },
  Reverse: {
    initial: reverse,
    onToggleChange: (value: boolean) => {
      reverse = value;
    },
  },
});

export function onCleanup() {
  autoResizer.detach();
  pipelines.destroy();
  root.destroy();
  cancelAnimationFrame(frameId);
}

// #endregion
