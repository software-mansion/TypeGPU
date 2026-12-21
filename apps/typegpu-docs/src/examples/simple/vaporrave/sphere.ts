import { perlin3d } from '@typegpu/noise';
import { sdSphere } from '@typegpu/sdf';
import { tgpu, d, std } from 'typegpu';

import * as c from './constants.ts';
import { SphereParams } from './types.ts';

/**
 * Returns a transformation matrix that represents an `angle` rotation
 * in XY plane (around the Z axis)
 */
function rotateAroundZ(angle: number) {
  return d.mat3x3f(
    d.vec3f(Math.cos(angle), Math.sin(angle), 0),
    d.vec3f(-Math.sin(angle), Math.cos(angle), 0),
    d.vec3f(0, 0, 1),
  );
}

/**
 * Returns a transformation matrix that represents an `angle` rotation
 * in YZ plane (around the X axis)
 */
function rotateAroundX(angle: number) {
  return d.mat3x3f(
    d.vec3f(1, 0, 0),
    d.vec3f(0, Math.cos(angle), Math.sin(angle)),
    d.vec3f(0, -Math.sin(angle), Math.cos(angle)),
  );
}

/**
 * Computes everything about the sphere that only depends on the animation angle.
 * Done once per frame on the CPU, instead of once per ray-marching step on the GPU.
 */
export function computeSphereParams(angle: number): d.Infer<typeof SphereParams> {
  return {
    rotation: std.mul(rotateAroundZ(-angle * 0.3), rotateAroundX(-angle * 0.7)),
    // breathing effect
    radius: c.SPHERE_RADIUS + Math.sin(angle),
    angle,
  };
}

export const getSphere = tgpu.fn(
  [d.vec3f, d.vec3f, SphereParams],
  d.f32,
)((p, sphereCenter, params) => {
  'use gpu';
  const localP = p - sphereCenter; // (0,0) is the center to rotate easily

  const rawDist = sdSphere(localP, params.radius);
  let noise = d.f32(0);
  if (rawDist < d.f32(1)) {
    const rotatedP = localP * params.rotation;
    noise += perlin3d.sample(rotatedP + params.angle);
  }

  return rawDist + noise;
});
