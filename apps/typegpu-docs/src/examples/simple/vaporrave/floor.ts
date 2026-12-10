import { tgpu, d, std } from 'typegpu';

import * as c from './constants.ts';

export const floorAngleAccess = tgpu.accessor(d.f32);
export const floorRotationAccess = tgpu.accessor(d.mat2x2f);

/**
 * Returns a transformation matrix that represents an `angle` rotation
 * in the XY plane (around the imaginary Z axis)
 */
export function rotateXY(angle: number) {
  return d.mat2x2f(
    /* right */ d.vec2f(Math.cos(angle), Math.sin(angle)),
    /* up    */ d.vec2f(-Math.sin(angle), Math.cos(angle)),
  );
}

export const grid = tgpu.fn(
  [d.vec2f],
  d.vec3f,
)((uv) => {
  'use gpu';
  // the floor angle is used as time, but we are fine as long as it keeps increasing
  const uvNormalized = std.fract(d.vec2f(uv.x, uv.y + floorAngleAccess.$).div(c.GRID_SEP));

  // x^4 + y^4 = 0.5^4
  // pow with a negative base is undefined in WGSL
  const diff = d.vec2f(0.5) - uvNormalized;
  const diff2 = diff * diff;
  const diff4 = diff2 * diff2;
  const sdf = std.pow(diff4.x + diff4.y, 0.25) - 0.5; // -radius

  return std.mix(
    c.gridInnerColor,
    c.gridColor,
    std.exp(c.GRID_TIGHTNESS * sdf), // fading color
  );
});

export const circles = tgpu.fn(
  [d.vec2f],
  d.vec3f,
)((uv) => {
  'use gpu';
  const uvRotated = floorRotationAccess.$ * d.vec2f(uv.x, uv.y - c.sphereCenter.z);

  const uvNormalized = std.fract(d.vec2f(uvRotated.x, uvRotated.y) / c.GRID_SEP);

  // working with circle centered at (0.5, 0.5)
  const distO = std.length(d.vec2f(0.5) - uvNormalized);

  return std.mix(
    c.gridInnerColor,
    c.gridColor,
    std.exp(-c.CIRCLE_FLOOR_MASS * distO), // fading color
  );
});
