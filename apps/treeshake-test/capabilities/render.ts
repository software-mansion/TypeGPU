// A render pipeline written in TypeScript, drawing to a canvas.
import { tgpu, common, d, std } from 'typegpu/$built$';

const purple = d.vec4f(0.769, 0.392, 1, 1);
const blue = d.vec4f(0.114, 0.447, 0.941, 1);

function getGradientColor(ratio: number) {
  'use gpu';
  return std.mix(purple, blue, ratio);
}

const root = await tgpu.init();
const time = root.createUniform(d.f32);

const pipeline = root.createRenderPipeline({
  vertex: common.fullScreenTriangle,
  fragment: ({ uv }) => {
    'use gpu';
    return getGradientColor((uv.x + uv.y + std.sin(time.$)) / 2);
  },
});

const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const context = root.configureContext({ canvas, alphaMode: 'premultiplied' });

function frame(timestamp: number) {
  time.write(timestamp / 1000);
  pipeline.withColorAttachment({ view: context }).draw(3);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
