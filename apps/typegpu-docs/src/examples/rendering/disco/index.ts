import { tgpu, common, d, unstable_link } from 'typegpu';
import { resolutionAccess, timeAccess } from './consts.ts';
import {
  mainFragment1,
  mainFragment2,
  mainFragment3,
  mainFragment4,
  mainFragment5,
  mainFragment6,
  mainFragment7,
} from './shaders/fragment.ts';
import { mainVertex } from './shaders/vertex.ts';
import { defineControls } from '../../common/defineControls.ts';

const root = await tgpu.init();
const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const context = root.configureContext({ canvas, alphaMode: 'premultiplied' });

// Uniforms
const time = root.createUniform(d.f32, 0);
const resolutionUniform = root.createUniform(d.vec2f, d.vec2f(canvas.width, canvas.height));

const fragmentShaders = [
  mainFragment1,
  mainFragment2,
  mainFragment3,
  mainFragment4,
  mainFragment5,
  mainFragment6,
  mainFragment7,
];

const pipelines = fragmentShaders.map((fragment) =>
  root.with(timeAccess, time).with(resolutionAccess, resolutionUniform).createRenderPipeline({
    vertex: mainVertex,
    fragment: fragment,
  }),
);

let currentPipeline = pipelines[0];

let startTime: null | number = null;
let frameId: number;

function render() {
  resolutionUniform.write(d.vec2f(canvas.width, canvas.height));

  currentPipeline
    .withColorAttachment({
      view: context,
      clearValue: [0, 0, 0, 1],
    })
    .draw(6);
}

function frame(timestamp: number) {
  if (startTime === null) {
    startTime = timestamp;
  }
  time.write((timestamp - startTime) / 1000);

  render();

  frameId = requestAnimationFrame(frame);
}

frameId = requestAnimationFrame(frame);

const autoResizer = common.attachAutoResizer({
  root,
  canvas,
  onResize() {
    render();
  },
});

export function onCleanup() {
  cancelAnimationFrame(frameId);
  autoResizer.detach();
  root.destroy();
}

export const controls = defineControls({
  Pattern: {
    initial: 'pattern1',
    options: ['pattern1', 'pattern2', 'pattern3', 'pattern4', 'pattern5', 'pattern6', 'pattern7'],
    onSelectChange(value) {
      const patternIndex = {
        pattern1: 0,
        pattern2: 1,
        pattern3: 2,
        pattern4: 3,
        pattern5: 4,
        pattern6: 5,
        pattern7: 6,
      }[value];
      if (patternIndex !== undefined) {
        currentPipeline = pipelines[patternIndex];
      }
    },
  },
  'Test Resolution': import.meta.env.DEV && {
    onButtonClick() {
      // One naming and numbering pass, then a complete module per pipeline
      const variants = pipelines.slice(1);
      const linked = unstable_link(variants);
      for (const pipeline of variants) {
        root.device.createShaderModule({ code: linked.output([pipeline]).code });
      }
    },
  },
});
