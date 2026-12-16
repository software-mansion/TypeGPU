import { describe, expect, it } from 'vitest';
import { d, std } from 'typegpu';
import { initWithGL } from '@typegpu/gl';
import { canReplay, createReplay } from './utils/webglReplay.ts';

if (!canReplay) {
  console.warn('No headless Chromium found, the pixel checks in e2e.test.ts are skipped.');
}

const test = it.skipIf(!canReplay);

describe('pixel checks', () => {
  test('renders a solid color to a texture', () => {
    const replay = createReplay();
    const root = initWithGL({ gl: replay.gl });
    const target = root.createTexture({ size: [4, 4], format: 'rgba8unorm' }).$usage('render');
    const pipeline = root.createRenderPipeline({
      vertex: ({ $vertexIndex: i }) => {
        'use gpu';
        const pos = [d.vec2f(-1, -1), d.vec2f(3, -1), d.vec2f(-1, 3)];
        return { $position: d.vec4f(pos[i] as d.v2f, 0, 1) };
      },
      fragment: () => {
        'use gpu';
        return std.mix(d.vec4f(0, 0, 0, 1), d.vec4f(1, 0.5, 0, 1), 0.5);
      },
    });
    pipeline.withColorAttachment({ view: target.createView('render') }).draw(3);
    const pixels = replay.read(target);
    expect(replay.run().errors).toEqual([]);
    expect(pixels.at(0, 0)).toEqual([128, 64, 0, 255]);
  });
});
