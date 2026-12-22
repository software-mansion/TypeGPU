import { tgpu, common, d, std } from 'typegpu';
import { defineControls } from '../../common/defineControls.ts';
import { getSharedValue } from '../../common/getSharedValue.ts';

const root = await tgpu.init();
const presentationFormat = navigator.gpu.getPreferredCanvasFormat();

const spanUniform = root.createUniform(d.vec2f);
const span = getSharedValue(spanUniform, d.vec2f(10));

const fragment = tgpu.fragmentFn({
  in: { uv: d.vec2f },
  out: d.vec4f,
})(({ uv }) => {
  const red = std.floor(uv.x * spanUniform.$.x) / spanUniform.$.x;
  const green = std.floor(uv.y * spanUniform.$.y) / spanUniform.$.y;
  return d.vec4f(red, green, 0.5, 1.0);
});

const pipeline = root.createRenderPipeline({
  vertex: common.fullScreenTriangle,
  fragment,
  targets: { format: presentationFormat },
});

const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const context = root.configureContext({ canvas, alphaMode: 'premultiplied' });

function draw() {
  pipeline.withColorAttachment({ view: context }).draw(3);
}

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

// #region Example controls and cleanup

export const controls = defineControls({
  'x span ↔️': {
    initial: span.value.x,
    min: 0,
    max: 20,
    step: 1,
    onSliderChange: (newValue) => {
      span.value = d.vec2f(newValue, span.value.y);
      draw();
    },
  },

  'y span ↕️': {
    initial: span.value.y,
    min: 0,
    max: 20,
    step: 1,
    onSliderChange: (newValue) => {
      span.value = d.vec2f(span.value.x, newValue);
      draw();
    },
  },
});

export function onCleanup() {
  autoResizer.detach();
  root.destroy();
}

// #endregion
