import { expect, it } from 'vitest';
import { d, tgpu } from 'typegpu';
import { fill, sdDisk, stroke } from '../src/index.ts';

it('draws a filled and outlined shape in a fragment shader', () => {
  const disk = tgpu.fragmentFn({ in: { uv: d.vec2f }, out: d.vec4f })(({ uv }) => {
    'use gpu';
    const dist = sdDisk(uv - 0.5, 0.25);
    return d.vec4f(d.vec3f(stroke(dist, 0.02)), 1) * fill(dist);
  });

  expect(tgpu.resolve([disk])).toMatchInlineSnapshot(`
    "fn sdDisk(point: vec2f, radius: f32) -> f32 {
      return (length(point) - radius);
    }

    fn perPixel(dist: f32) -> f32 {
      return max(length(vec2f(dpdx(dist), dpdy(dist))), 1e-6f);
    }

    fn stroke(dist: f32, width: f32) -> f32 {
      let pixel = perPixel(dist);
      return (saturate((0.5f - (dist / pixel))) - saturate((0.5f - ((dist + width) / pixel))));
    }

    fn fill(dist: f32) -> f32 {
      return saturate((0.5f - (dist / perPixel(dist))));
    }

    struct disk_Input {
      @location(0) uv: vec2f,
    }

    @fragment fn disk(_arg_0: disk_Input) -> @location(0) vec4f {
      let dist = sdDisk((_arg_0.uv - 0.5f), 0.25f);
      return (vec4f(vec3f(stroke(dist, 0.02f)), 1f) * fill(dist));
    }"
  `);
});
