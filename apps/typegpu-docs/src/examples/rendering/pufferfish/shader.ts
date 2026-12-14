import { randf } from '@typegpu/noise';
import { opSmoothUnion } from '@typegpu/sdf';
import { d, std, tgpu } from 'typegpu';
import { ocean } from './ocean.ts';

export const cameraLayout = tgpu.bindGroupLayout({
  video: { externalTexture: d.textureExternal() },
  sampler: { sampler: 'filtering' },
});
export const useCamera = tgpu.slot(false);
export const Params = d.struct({
  rotation: d.mat4x4f,
  resolution: d.vec2f,
  faceOval: d.vec4f,
  gaze: d.vec3f,
  lids: d.vec4f,
  time: d.f32,
  puff: d.f32,
  debug: d.u32,
});
export const params = tgpu.accessor(Params);

const radius = 0.6;
const eyeCenter = d.vec3f(0.452, -0.047, -0.509);
const eyeRadius = 0.135;
const faceRadii = d.vec2f(0.432, 0.49);

// The closest spine in a ring is the one with the largest axial projection.
// Mirroring into one quadrant leaves just a few directions to check.
function direction(angle: number) {
  return d.vec2f(Math.cos(angle), Math.sin(angle));
}
const step = Math.PI / 8;
const outer1 = direction(1.5 * step);
const outer2 = direction(2.5 * step);
const outer3 = direction(3.5 * step);
const diagonal = direction(2 * step);
const inner = direction(step);
const tilt = direction(Math.PI / 6);

function spine(p: d.v3f, along: number, height: number) {
  'use gpu';
  const across = std.sqrt(std.max(0, std.dot(p, p) - along * along));
  // Distance to a rounded cone, from a wide root to a small spherical tip.
  const q = d.vec2f(across, along - radius + 0.055);
  const slope = 0.031 / height;
  const side = std.sqrt(1 - slope * slope);
  const t = std.clamp(q.y - (q.x * slope) / side, 0, height);
  return std.length(q - d.vec2f(0, t)) - (0.046 - slope * t);
}

function finLocal(p: d.v3f) {
  'use gpu';
  const x = std.abs(p.x) - 0.48;
  // The tip trails the root as the fin sweeps through the water.
  const phase = params.$.time * 5 + p.x * 0.92 - x * 4.5;
  const lift = std.sin(phase);
  const sweep = std.cos(phase);
  return d.vec3f(x, p.y + 0.043 - x * (-0.22 + 0.51 * lift), p.z - 0.1 - x * (0.36 * sweep + 0.15));
}

function finRibs(q: d.v3f) {
  'use gpu';
  return std.cos(30 * std.atan2(q.y + 0.2 * q.x * q.x, q.x));
}

function finDistance(q: d.v3f) {
  'use gpu';
  const rib = finRibs(q);
  const lobe = std.length((q.xy - d.vec2f(0.203, -0.02)) * d.vec2f(1.14, 1)) - 0.19 - rib * 0.004;
  const fan = std.max(lobe, std.abs(q.y) * 0.75 - q.x * 0.69);
  return std.length(std.max(d.vec2f(fan, std.abs(q.z) - 0.0025 * rib), d.vec2f())) - 0.019;
}

// Taper the corners of the relaxed smile. As the fish puffs up the two
// corners draw together, leaving a round opening.
function mouthDistance(p: d.v3f) {
  'use gpu';
  const puff = std.saturate(params.$.puff);
  const halfWidth = 0.206 * (1 - puff);
  const x = std.clamp(p.x, -halfWidth, halfWidth);
  const gap = 0.016 + puff * 0.04 - 0.186 * p.x * p.x;
  return std.length(p.xy - d.vec2f(x, 0.182 - 0.602 * p.x * p.x)) - gap;
}

function snoutDistance(p: d.v3f) {
  'use gpu';
  const q = p - d.vec3f(0, 0.151, -0.483);
  return std.length(q * d.vec3f(0.518, 0.78, 1)) - 0.176;
}

function bodyLocal(p: d.v3f) {
  'use gpu';
  // Compress the resting body vertically, keeping the cheeks broad.
  // Both the spines and the pigment follow the same deformation.
  const rest = 1 - std.saturate(params.$.puff);
  return d.vec3f(p.x * (1 + 0.14 * rest * p.y), p.y * (1 + (0.28 - 0.7 * p.x * p.x) * rest), p.z);
}

// Two planes pivot around the eye's horizontal axis. Positive distances
// are inside the opening between the upper and lower lids.
function lidOpening(q: d.v3f) {
  'use gpu';
  const lids = params.$.lids;
  const gap = std.min(std.dot(q.yz, lids.xy), std.dot(q.yz, lids.zw));
  // Wrap the lids around the corners so the opening ends before the cheek.
  return std.min(gap, -q.z - 0.57 * eyeRadius);
}

function eyeDistance(q: d.v3f) {
  'use gpu';
  const eye = std.length(q) - eyeRadius;
  const lid = -opSmoothUnion(0.007 - eye, -lidOpening(q), 0.005);
  return std.min(eye, lid);
}

function fishDistance(p: d.v3f) {
  'use gpu';
  const q = bodyLocal(p);
  const body = std.length(q) - radius;
  // Leave the two outer spines closest to each fin out of the ring.
  const xy = std.abs(q.xy);
  const outer = std.max(std.dot(xy, outer1), std.max(std.dot(xy, outer2), std.dot(xy, outer3)));
  const major = std.max(xy.x, xy.y);
  const folded = d.vec2f(major, std.min(xy.x, xy.y));
  // Omit the horizontal pair on the front ring to leave space for the eyes.
  const front = std.max(xy.y, std.max(std.dot(xy, diagonal), std.dot(folded, inner)));
  const extension = std.max(params.$.puff, 0);
  const longSpine = spine(q, outer, 0.043 + (0.197 + 0.052 * xy.y) * extension);
  const shortSpine = spine(
    q,
    front * tilt.x - q.z * tilt.y,
    0.037 + (0.14 + 0.029 * xy.x) * extension,
  );
  let dist = opSmoothUnion(body, std.min(longSpine, shortSpine), 0.035);
  dist = std.min(dist, finDistance(finLocal(p)));
  if (!useCamera.$) {
    const eye = d.vec3f(std.abs(p.x), p.yz) - eyeCenter;
    const snout = snoutDistance(p);
    dist = opSmoothUnion(dist, snout, 0.133);
    // Wrap the lip around the opening on the surface of the snout.
    const mouth = mouthDistance(p);
    const lip = std.length(d.vec2f(mouth - 0.029, snout)) - 0.039;
    dist = opSmoothUnion(dist, lip, 0.035);
    dist = opSmoothUnion(dist, eyeDistance(eye), 0.029);
  }

  return dist;
}

function normalAt(p: d.v3f) {
  'use gpu';
  const e = d.vec2f(0.0007, 0);
  return std.normalize(
    d.vec3f(
      fishDistance(p + e.xyy) - fishDistance(p - e.xyy),
      fishDistance(p + e.yxy) - fishDistance(p - e.yxy),
      fishDistance(p + e.yyx) - fishDistance(p - e.yyx),
    ),
  );
}

function eyeColor(q: d.v3f) {
  'use gpu';
  // The iris is a spherical cap around the gaze axis. The lids stay fixed.
  const normal = std.normalize(q);
  const gaze = params.$.gaze;
  const ink = d.vec3f(0.035, 0.025, 0.054);
  const offset = normal - gaze;
  // Use a basis attached to the eye so the irregular outline and the
  // radial fibers turn with the pupil.
  const right = std.normalize(d.vec3f(-gaze.z, 0, gaze.x));
  const down = std.cross(right, gaze);
  const angle = std.atan2(std.dot(down, normal), std.dot(right, normal));
  const r = std.length(offset) + 0.09 * params.$.puff;
  const pupil = r + 0.022 * std.cos(4 * angle + 2.67) + 0.018 * std.sin(3 * angle);
  const edge = r + 0.047 * std.sin(3 * angle + 1.3) - 0.019 * std.cos(5 * angle);
  const fibers = 0.055 * std.sin(42 * angle + 5 * r) + 0.037 * std.cos(61 * angle);
  const iris = std.mix(
    d.vec3f(0.12, 0.21, 0.21),
    d.vec3f(0.58, 0.76, 0.69),
    std.smoothstep(-0.74, 0.75, offset.y) + fibers,
  );
  const color = std.mix(ink, iris, std.smoothstep(0.51, 0.56, pupil));
  const outline = std.mix(color, d.vec3f(0.11, 0.066, 0.042), std.smoothstep(0.768, 0.854, edge));
  const sclera = std.mix(outline, d.vec3f(0.82, 0.711, 0.53), std.smoothstep(0.88, 0.965, edge));

  const sky = 1 - std.smoothstep(0.6, 0.81, std.length(normal.xy + d.vec2f(0.12, 0.82)));
  const highlight = normal.xy - 0.46 * gaze.xy;
  const reflection = 1 - std.smoothstep(0.086, 0.124, std.length(highlight + d.vec2f(0.25, 0.34)));
  const dot = 1 - std.smoothstep(0.056, 0.093, std.length(highlight + d.vec2f(-0.04, 0.48)));
  const eyeball = std.mix(
    sclera + sky * d.vec3f(0.085, 0.129, 0.189),
    d.vec3f(1),
    reflection + dot,
  );

  const opening = lidOpening(q) / eyeRadius;
  const lid = std.mix(
    d.vec3f(0.034, 0.058, 0.074),
    d.vec3f(0.64, 0.35, 0.154) * (0.81 - normal.y * 0.3),
    std.smoothstep(0.015, 0.135, -opening),
  );
  return std.mix(lid, eyeball, std.smoothstep(0, 0.05, opening));
}

// Vary the size and position of the spots in each patch of skin.
function spots(p: d.v3f) {
  'use gpu';
  const grid = p * 13.5 + d.vec3f(0.7, 0.42, 0.34);
  randf.seed3(std.floor(grid));
  const offset = (d.vec3f(randf.sample(), randf.sample(), randf.sample()) - 0.5) * 0.48;
  const r = 0.112 + randf.sample() * 0.078;
  const dist = std.length(std.fract(grid) - 0.5 - offset) - r;
  return 1 - std.smoothstep(-0.02, 0.044, dist);
}

function skin(p: d.v3f) {
  'use gpu';
  const q = bodyLocal(p);
  const height = std.length(q) - radius;
  const belly = std.smoothstep(0.047, 0.275, p.y + 0.11 * p.x * p.x);
  const back = std.mix(
    d.vec3f(0.342, 0.181, 0.127),
    d.vec3f(0.982, 0.641, 0.26),
    std.saturate(0.91 + p.y * 2.18),
  );
  let base = std.mix(back, d.vec3f(1, 0.945, 0.793), belly);
  let mask = (1 - std.smoothstep(0.006, 0.076, p.y)) * (1 - std.smoothstep(0.04, 0.119, height));
  if (useCamera.$) {
    mask *= std.smoothstep(0.93, 1.08, std.length(p.xy / faceRadii));
  } else {
    const eye = d.vec3f(std.abs(p.x), p.yz) - eyeCenter;
    mask *= std.smoothstep(eyeRadius + 0.016, eyeRadius + 0.05, std.length(eye));
  }
  base = std.mix(base, d.vec3f(0.165, 0.073, 0.051), spots(std.normalize(q) * radius) * mask);
  const tip =
    std.smoothstep(0.023, 0.12 + 0.054 * params.$.puff, height) * std.smoothstep(-0.56, -0.35, p.z);
  return std.mix(base, d.vec3f(1, 0.92, 0.68), tip);
}

function shade(p: d.v3f, view: d.v3f, pixel: number, screen: d.v2f) {
  'use gpu';
  const n = normalAt(p);
  const light = std.normalize(d.vec3f(-0.65, -0.72, -0.45));
  const l = (params.$.rotation * d.vec4f(light, 0)).xyz;
  const diffuse = std.saturate(std.dot(n, l) * 0.68 + 0.49);
  const rim = std.pow(1 - std.saturate(std.dot(n, view)), 3);
  const fin = finLocal(p);
  if (finDistance(fin) < pixel * 0.5) {
    const rays = finRibs(fin);
    const r = std.length(fin.xy);
    const edge = std.smoothstep(0.301, 0.365, r - 0.006 * rays);
    const gold = std.mix(
      d.vec3f(0.7, 0.44, 0.235),
      d.vec3f(1, 0.945, 0.696),
      0.31 + rays * 0.065 + edge * 0.54,
    );
    const membrane =
      gold * (0.65 + 0.23 * diffuse + 0.23 * std.smoothstep(0.14, 0.33, r)) + 0.16 * rim;
    const opacity = 0.87 - 0.49 * std.smoothstep(0.15, 0.32, r) + 0.075 * rays + 0.125 * rim;
    return std.mix(ocean(screen, params.$.time), membrane, std.saturate(opacity));
  }
  const spec = std.pow(std.saturate(std.dot(n, std.normalize(l + view))), 32);

  const ao = std.saturate(fishDistance(p + n * 0.08) / 0.08);
  const fill = std.mix(d.vec3f(0.449, 0.32, 0.31), d.vec3f(1.14, 1.034, 0.96), diffuse);
  const bounce = d.vec3f(0.085, 0.211, 0.224) * std.saturate(n.y * 0.95 + n.x * 0.23);
  const sun = std.pow(std.saturate(std.dot(n, d.vec3f(0.49, -0.8, 0.32)) + 0.24), 4);
  const lit = (skin(p) * fill + bounce) * (0.59 + 0.41 * ao);
  let color =
    lit +
    spec * d.vec3f(0.102, 0.16, 0.135) +
    rim * d.vec3f(0.092, 0.169, 0.235) +
    sun * d.vec3f(0.37, 0.58, 0.52);
  if (useCamera.$) {
    const oval = params.$.faceOval;
    const q = d.vec2f(-p.x, p.y) / faceRadii;
    const uv = std.mix(oval.xy, oval.zw, q * 0.5 + 0.5);
    const video = std.textureSampleBaseClampToEdge(
      cameraLayout.$.video,
      cameraLayout.$.sampler,
      uv,
    );
    const border = std.min(uv, 1 - uv);
    const mask =
      (1 - std.smoothstep(0.72, 1, std.length(q))) *
      std.smoothstep(0, 0.025, std.min(border.x, border.y));
    color = std.mix(color, video.rgb, mask);
  } else {
    const eye = p - d.vec3f(std.sign(p.x) * eyeCenter.x, eyeCenter.yz);
    const distance = eyeDistance(eye);
    if (distance <= 0.005 + pixel) {
      const cornea = eyeColor(eye) * (0.84 + diffuse * 0.23) + rim * d.vec3f(0.052, 0.098, 0.15);
      color = std.mix(cornea, color, std.smoothstep(pixel * 0.2, pixel + 0.005, distance));
    }
    const mouth = mouthDistance(p);
    const lower = std.smoothstep(0.16, 0.215, p.y);
    const lip =
      std.mix(d.vec3f(1, 0.657, 0.415), d.vec3f(1, 0.812, 0.648), lower) * (0.6 + 0.425 * diffuse) +
      0.093 * spec;
    color = std.mix(color, lip, 1 - std.smoothstep(0.029, 0.098, mouth));
    const cavity = std.mix(d.vec3f(0.115, 0.023, 0.03), d.vec3f(0.48, 0.118, 0.064), lower);
    color = std.mix(cavity, color, std.smoothstep(-pixel, pixel, mouth));
  }
  return color;
}

export const fragment = tgpu.fragmentFn({
  in: { uv: d.vec2f },
  out: d.vec4f,
})(({ uv }) => {
  'use gpu';
  const size = params.$.resolution;
  const time = params.$.time;
  const screen = ((uv * 2 - 1) * size) / std.min(size.x, size.y);
  const scale = 1.075 - params.$.puff * 0.052;
  const bob = std.sin(1.9 * time);
  // A full breath fills out the belly and dampens the idle motion.
  const rest = 1 - params.$.puff;
  const xy = (screen + d.vec2f(0, (0.026 + 0.022 * rest) * bob)) * scale;
  const origin = (params.$.rotation * d.vec4f(xy, -1, 0)).xyz;
  const ray = (params.$.rotation * d.vec4f(0, 0, 1, 0)).xyz;
  const pixel = (2 * scale) / std.min(size.x, size.y);
  let depth = d.f32();
  let closest = d.f32(2);
  let hitDepth = d.f32();
  for (let i = 0; i < 128; i++) {
    const surface = fishDistance(origin + ray * depth);
    if (surface < closest) {
      closest = surface;
      hitDepth = depth;
    }
    if (surface < pixel * 0.13 || depth > 2) {
      break;
    }
    // Keep grazing rays moving so they can still reach a fin behind a spine.
    depth += std.max(surface * 0.9, pixel * 0.45);
  }
  if (params.$.debug !== 0) {
    const tint = std.select(d.vec3f(1, 0.6, 0.4), d.vec3f(0.4, 0.6, 1), closest < pixel * 0.5);
    return d.vec4f(tint * (std.sin(closest * 50) * 0.25 + 0.75), 1);
  }
  if (closest > pixel) {
    return d.vec4f(ocean(screen, time), 1);
  }
  const fish = shade(origin + ray * hitDepth, std.neg(ray), pixel, screen);
  if (closest < pixel * 0.13) {
    return d.vec4f(fish, 1);
  }
  const coverage = 1 - std.smoothstep(0, pixel, closest);
  return d.vec4f(std.mix(ocean(screen, time), fish, coverage), 1);
});
