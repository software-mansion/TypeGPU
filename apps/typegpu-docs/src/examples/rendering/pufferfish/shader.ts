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
const eyeCenter = d.vec3f(0.276, -0.047, -0.548);
const eyeRadius = 0.108;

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
  const q = d.vec2f(across, along - radius + 0.022);
  const slope = 0.042 / height;
  const side = std.sqrt(1 - slope * slope);
  const t = std.clamp(q.y - (q.x * slope) / side, 0, height);
  return std.length(q - d.vec2f(0, t)) - (0.059 - slope * t);
}

function finLocal(p: d.v3f) {
  'use gpu';
  const x = std.abs(p.x) - 0.48;
  // The tip trails the root as the fin sweeps through the water.
  const phase = params.$.time * 5 + p.x * 0.92 - x * 4.5;
  const lift = std.sin(phase);
  const sweep = std.cos(phase);
  return d.vec3f(x, p.y - 0.072 - x * (0.25 + 0.5 * lift), p.z - x * (0.36 * sweep + 0.15));
}

function finRibs(q: d.v3f) {
  'use gpu';
  return std.cos(20 * std.atan2(q.y + 0.2 * q.x * q.x, q.x));
}

function finDistance(q: d.v3f) {
  'use gpu';
  const rib = finRibs(q);
  const lobe = std.length((q.xy - d.vec2f(0.208, -0.02)) * d.vec2f(0.78, 1)) - 0.129 - rib * 0.009;
  const fan = std.max(lobe, std.abs(q.y) * 0.86 - q.x * 0.57);
  return std.length(std.max(d.vec2f(fan, std.abs(q.z) - 0.0025 * rib), d.vec2f())) - 0.019;
}

// Shorten the smiling arc to a point as the mouth opens.
function mouthDistance(p: d.v3f) {
  'use gpu';
  const puff = std.saturate(params.$.puff);
  const halfWidth = 0.058 * (1 - puff);
  const x = std.clamp(p.x, -halfWidth, halfWidth);
  return std.length(p.xy - d.vec2f(x, 0.084 - 5.2 * x * x)) - (0.008 + 0.031 * puff);
}

// Two planes pivot around the eye's horizontal axis. Positive distances
// are inside the opening between the upper and lower lids.
function lidOpening(q: d.v3f) {
  'use gpu';
  const lids = params.$.lids;
  const gap = std.min(std.dot(q.yz, lids.xy), std.dot(q.yz, lids.zw));
  // Wrap the lids around the corners so the opening ends before the cheek.
  return std.min(gap, -q.z - 0.5 * eyeRadius);
}

function eyeDistance(q: d.v3f) {
  'use gpu';
  const eye = std.length(q) - eyeRadius;
  const lid = -opSmoothUnion(0.007 - eye, -lidOpening(q), 0.005);
  return std.min(eye, lid);
}

function fishDistance(p: d.v3f) {
  'use gpu';
  const puff = params.$.puff;
  const body = std.length(p) - radius;
  // Leave the two outer spines closest to each fin out of the ring.
  const xy = std.abs(p.xy);
  const outer = std.max(std.dot(xy, outer1), std.max(std.dot(xy, outer2), std.dot(xy, outer3)));
  const major = std.max(xy.x, xy.y);
  const folded = d.vec2f(major, std.min(xy.x, xy.y));
  const front = std.max(major, std.max(std.dot(xy, diagonal), std.dot(folded, inner)));
  const longSpine = spine(p, outer, 0.081 + (0.135 + 0.052 * xy.y) * puff);
  const shortSpine = spine(p, front * tilt.x - p.z * tilt.y, 0.065 + (0.078 + 0.029 * xy.x) * puff);
  let dist = opSmoothUnion(body, std.min(longSpine, shortSpine), 0.033);
  dist = std.min(dist, finDistance(finLocal(p)));
  if (!useCamera.$) {
    const q = d.vec3f(std.abs(p.x), p.yz) - eyeCenter;
    dist = opSmoothUnion(dist, eyeDistance(q), 0.012);
    if (puff > 0) {
      const lip = std.length(d.vec2f(mouthDistance(p), body)) - puff * 0.022;
      dist = opSmoothUnion(dist, lip, 0.012 * puff);
    }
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
  const ink = d.vec3f(0.036, 0.028, 0.062);
  const iris = std.mix(
    d.vec3f(0.11, 0.048, 0.035),
    d.vec3f(0.88, 0.44, 0.112),
    std.smoothstep(-0.15, 0.86, normal.y - gaze.y),
  );
  // More of the white shows as the fish inflates.
  const r = std.distance(normal, gaze) + 0.118 * params.$.puff;
  const ring = std.smoothstep(0.665, 0.72, r) * (1 - std.smoothstep(0.855, 0.923, r));
  const color = std.mix(ink, iris, ring);
  const sclera = std.mix(color, d.vec3f(1, 0.95, 0.85), std.smoothstep(0.965, 1.026, r));
  const sky = 1 - std.smoothstep(0.68, 0.76, std.length(normal.xy + d.vec2f(0.12, 0.82)));
  const highlight = normal.xy - 0.46 * gaze.xy;
  const reflection = 1 - std.smoothstep(0.165, 0.21, std.length(highlight + d.vec2f(0.25, 0.34)));
  const dot = 1 - std.smoothstep(0.056, 0.093, std.length(highlight + d.vec2f(-0.04, 0.48)));
  const eyeball = std.mix(sclera + sky * d.vec3f(0.11, 0.19, 0.27), d.vec3f(1), reflection + dot);

  const opening = lidOpening(q) / eyeRadius;
  const lid = std.mix(
    d.vec3f(0.034, 0.058, 0.074),
    d.vec3f(0.036, 0.34, 0.407) * (0.81 - normal.y * 0.3),
    std.smoothstep(0.015, 0.135, -opening),
  );
  return std.mix(lid, eyeball, std.smoothstep(0, 0.05, opening));
}

function skin(p: d.v3f) {
  'use gpu';
  const xy = d.vec2f(std.abs(p.x), p.y);
  const arch = 0.023 * (1 - std.cos(13.4 * xy.x));
  const belly = std.smoothstep(-0.006, 0.006, p.y + arch + 0.18 * p.x * p.x + 0.006);
  const back = std.mix(d.vec3f(0.048, 0.085, 0.24), d.vec3f(0.018, 0.56, 0.58), 1 + p.y * 1.6);
  let base = std.mix(back, d.vec3f(1, 0.942, 0.79), belly);
  if (!useCamera.$) {
    const dots = std.min(
      std.length(xy - d.vec2f(0.138, -0.241)) - 0.033,
      std.min(
        std.length(xy - d.vec2f(0.221, -0.292)) - 0.014,
        std.length(xy - d.vec2f(0.324, -0.236)) - 0.023,
      ),
    );
    base = std.mix(d.vec3f(0.46, 0.93, 0.78), base, std.smoothstep(-0.003, 0.003, dots));
    const cheek = xy - d.vec2f(0.343, 0.097);
    const blush = 1 - std.smoothstep(0.005, 0.109, std.length(cheek * d.vec2f(1, 1.3)));
    base = std.mix(base, d.vec3f(1, 0.38, 0.156), 0.79 * blush);
    const freckles = std.min(
      std.length(cheek - d.vec2f(0.028, -0.005)),
      std.length(cheek + d.vec2f(0.018, 0.009)),
    );
    base = std.mix(d.vec3f(1, 0.934, 0.675), base, std.smoothstep(0.007, 0.012, freckles));
  }
  const tip = std.smoothstep(0.022, 0.088 + 0.085 * params.$.puff, std.length(p) - radius);
  return std.mix(base, std.mix(d.vec3f(0.075, 0.81, 0.78), d.vec3f(1, 0.88, 0.56), belly), tip);
}

function caustics(p: d.v3f, n: d.v3f) {
  'use gpu';
  // Project moving caustics along the direction of the overhead light.
  const t = params.$.time * 0.7;
  const uv = (p.xz - p.y * d.vec2f(0.65, 0.32)) * 14;
  const wave = std.sin(uv.x + std.sin(uv.y + t)) + std.cos(uv.y + std.sin(uv.x - t));
  return (1 - std.smoothstep(0, 0.48, std.abs(wave))) * std.saturate(-n.y * 0.91 - n.x * 0.24);
}

function shade(p: d.v3f, view: d.v3f, pixel: number) {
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
    const edge = std.smoothstep(0.292, 0.305, r - 0.006 * rays);
    const gold = std.mix(
      d.vec3f(0.98, 0.21, 0.026),
      d.vec3f(1, 0.95, 0.48),
      0.29 + rays * 0.13 + edge * 0.55,
    );
    return gold * (0.65 + 0.23 * diffuse + 0.23 * std.smoothstep(0.14, 0.33, r)) + 0.16 * rim;
  }
  const spec = std.pow(std.saturate(std.dot(n, std.normalize(l + view))), 32);

  const ao = std.saturate(fishDistance(p + n * 0.08) / 0.08);
  const fill = std.mix(d.vec3f(0.405, 0.26, 0.345), d.vec3f(1.14, 1.034, 0.96), diffuse);
  const bounce = d.vec3f(0.09, 0.174, 0.328) * std.saturate(n.y * 0.95 + n.x * 0.23);
  const sun = std.pow(std.saturate(std.dot(n, d.vec3f(0.49, -0.8, 0.32)) + 0.24), 4);
  const lit = (skin(p) * fill + bounce) * (0.59 + 0.41 * ao);
  let color =
    lit +
    spec * d.vec3f(0.102, 0.16, 0.135) +
    rim * d.vec3f(0.1, 0.236, 0.34) +
    (sun + caustics(p, n) * 0.155) * d.vec3f(0.49, 0.825, 0.73);
  if (useCamera.$) {
    const oval = params.$.faceOval;
    const q = p.xy / d.vec2f(-0.432, 0.49);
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
    if (distance <= 0.004 + pixel) {
      const cornea = eyeColor(eye) * (0.84 + diffuse * 0.23) + rim * d.vec3f(0.052, 0.098, 0.15);
      color = std.mix(cornea, color, std.smoothstep(pixel * 0.2, pixel + 0.004, distance));
    }
    const mouth = mouthDistance(p);
    const lip = d.vec3f(1, 0.42, 0.09) * (0.74 + 0.38 * diffuse) + 0.11 * spec;
    color = std.mix(
      color,
      lip,
      std.saturate(params.$.puff) * (1 - std.smoothstep(0.012, 0.024, mouth)),
    );
    color = std.mix(d.vec3f(0.134, 0.051, 0.045), color, std.smoothstep(-pixel, pixel, mouth));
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
  const scale = 1.175 - params.$.puff * 0.158;
  const bob = std.sin(1.9 * time);
  // A full breath fills out the belly and dampens the idle motion.
  const rest = 1 - params.$.puff;
  const squash = useCamera.$ ? 1 : 1 + rest * (0.065 + 0.015 * bob);
  const xy = (screen + d.vec2f(0, (0.026 + 0.022 * rest) * bob)) * d.vec2f(1, squash) * scale;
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
  const fish = shade(origin + ray * hitDepth, std.neg(ray), pixel);
  if (closest < pixel * 0.13) {
    return d.vec4f(fish, 1);
  }
  const coverage = 1 - std.smoothstep(0, pixel, closest);
  return d.vec4f(std.mix(ocean(screen, time), fish, coverage), 1);
});
