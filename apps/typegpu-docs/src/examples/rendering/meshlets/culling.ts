import { d, std } from 'typegpu';
import { Camera } from '../../common/setup-first-person-camera.ts';
import { farthestDepth } from './pyramid.ts';
import { Meshlet } from './scene.ts';

export type CullingTest = (
  camera: d.InferGPU<typeof Camera>,
  meshlet: d.InferGPU<typeof Meshlet>,
) => boolean;

// Zoom of the camera along x and y: 1 / tan(fov / 2)
const lensOf = (projection: d.m4x4f) => {
  'use gpu';
  return d.vec2f(projection.columns[0].x, projection.columns[1].y);
};

export const isOffScreen: CullingTest = (camera, meshlet) => {
  'use gpu';
  const seen = (camera.view * d.vec4f(meshlet.center, 1)).xyz;
  const lens = lensOf(camera.projection);
  // How far the center is past the left/right and top/bottom planes of the view
  const outside = (lens * std.abs(seen.xy) + seen.z) / std.sqrt(lens * lens + 1);
  return std.max(outside.x, outside.y) > meshlet.radius;
};

export const isFacingAway: CullingTest = (camera, meshlet) => {
  'use gpu';
  // From inside this cone, all triangles show their backs
  const direction = std.normalize(meshlet.coneTip - camera.pos.xyz);
  return std.dot(direction, meshlet.coneAxis) >= meshlet.coneCutoff;
};

export const isCovered: CullingTest = (camera, meshlet) => {
  'use gpu';
  const seen = (camera.view * d.vec4f(meshlet.center, 1)).xyz;
  const near = -seen.z - meshlet.radius;
  const far = -seen.z + meshlet.radius;
  if (near <= 0) {
    return false;
  }

  // View space to UVs, where y points down
  const lens = lensOf(camera.projection) * d.vec2f(0.5, -0.5);
  const center = seen.xy * lens;
  const reach = std.abs(lens) * meshlet.radius;

  // Screen rectangle that the bounding sphere fits in
  const from = std.min((center - reach) / near, (center - reach) / far) + 0.5;
  const to = std.max((center + reach) / near, (center + reach) / far) + 0.5;

  const nearest = camera.projection * d.vec4f(0, 0, -near, 1);
  return nearest.z / nearest.w > farthestDepth(std.saturate(from), std.saturate(to));
};
