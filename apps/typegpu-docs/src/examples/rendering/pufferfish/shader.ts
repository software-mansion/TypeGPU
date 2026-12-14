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
const eyeCenter = d.vec3f(0.29, -0.105, -0.555);
const eyeRadius = 0.137;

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
  const slope = 0.05 / height;
  const side = std.sqrt(1 - slope * slope);
  const t = std.clamp(q.y - (q.x * slope) / side, 0, height);
  return std.length(q - d.vec2f(0, t)) - (0.061 - slope * t);
}

function finLocal(p: d.v3f) {
  'use gpu';
  const flap = std.sin(params.$.time * 4 + p.x);
  const x = std.abs(p.x) - 0.48;
  return d.vec3f(x, p.y - 0.06 - x * flap * 0.28, p.z - 0.14 - x * flap * 0.4);
}

function finDistance(q: d.v3f) {
  'use gpu';
  const angle = std.atan2(q.y, q.x);
  const rib = std.cos(17 * angle);
  const fan = std.max(std.length(q.xy) - 0.407 - 0.012 * rib, std.abs(q.y) * 0.8 - q.x * 0.6);
  return std.length(std.max(d.vec2f(fan, std.abs(q.z) - 0.006 * rib), d.vec2f())) - 0.032;
}

function mouthLocal(p: d.v3f) {
  'use gpu';
  const puff = params.$.puff;
  return d.vec3f(p.x * (0.76 + puff * 0.22), p.y - 0.1 + p.x * p.x * (2 - puff), p.z + 0.59);
}

// Two planes pivot around the eye's horizontal axis. Positive distances
// are inside the opening between the upper and lower lids.
function lidOpening(q: d.v3f) {
  'use gpu';
  const lids = params.$.lids;
  const gap = std.min(std.dot(q.yz, lids.xy), std.dot(q.yz, lids.zw));
  // Wrap the lids around the corners so the opening ends before the cheek.
  return std.min(gap, -q.z - 0.24 * eyeRadius);
}

function eyeDistance(q: d.v3f) {
  'use gpu';
  const eye = std.length(q) - eyeRadius;
  const lid = -opSmoothUnion(0.009 - eye, -lidOpening(q), 0.005);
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
  const longSpine = spine(p, outer, 0.128 + 0.157 * puff);
  const shortSpine = spine(p, front * tilt.x - p.z * tilt.y, 0.092 + 0.079 * puff);
  let dist = opSmoothUnion(body, std.min(longSpine, shortSpine), 0.048);
  dist = std.min(dist, finDistance(finLocal(p)));
  if (!useCamera.$) {
    const q = d.vec3f(std.abs(p.x), p.yz) - eyeCenter;
    dist = opSmoothUnion(dist, eyeDistance(q), 0.012);
    const lip = mouthLocal(p);
    const ring = d.vec2f(std.length(lip.xy) - 0.043, lip.z);
    dist = std.min(dist, std.length(ring) - 0.021);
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
  // The iris is a spherical cap around the gaze axis. The lids and
  // reflections stay in place as the eye turns under them.
  const normal = std.normalize(q);
  const r = std.distance(normal, params.$.gaze);
  const pupil = d.vec3f(0.056, 0.052, 0.115);
  const iris = std.mix(
    d.vec3f(0.1, 0.24, 0.31),
    d.vec3f(0.19, 0.79, 0.86),
    std.saturate(normal.y - params.$.gaze.y + 0.25),
  );
  const color = std.mix(pupil, iris, std.smoothstep(0.53, 0.59, r));
  const edge = std.mix(color, pupil, std.smoothstep(0.74, 0.81, r));
  const sclera = std.mix(edge, d.vec3f(1, 0.96, 0.81), std.smoothstep(0.84, 0.88, r));
  const reflection = 1 - std.smoothstep(0.178, 0.218, std.length(normal.xy + d.vec2f(0.23, 0.31)));
  const dot = 1 - std.smoothstep(0.061, 0.091, std.length(normal.xy - d.vec2f(0.22, 0.08)));
  const eyeball = std.mix(sclera, d.vec3f(1), reflection + dot);
  const opening = lidOpening(q) / eyeRadius;
  const lid = std.mix(
    d.vec3f(0.35, 0.1, 0.04),
    d.vec3f(1, 0.62, 0.09),
    std.smoothstep(0.01, 0.08, -opening),
  );
  return std.mix(lid, eyeball, std.smoothstep(0, 0.05, opening));
}

function skin(p: d.v3f) {
  'use gpu';
  const belly = std.smoothstep(0.012, 0.115, p.y + p.x * p.x * 0.43);
  const orange = std.mix(d.vec3f(1, 0.44, 0.075), d.vec3f(1, 0.76, 0.12), -p.y + 0.35);
  const base = std.mix(orange, d.vec3f(1, 0.94, 0.74), belly);
  const cheek = std.length(
    (std.abs(p.xy - d.vec2f(0, 0.075)) - d.vec2f(0.32, 0)) * d.vec2f(1, 1.6),
  );
  const blush = std.mix(base, d.vec3f(1, 0.34, 0.23), 0.8 * (1 - std.smoothstep(0, 0.113, cheek)));
  const spots = std.sin(28 * p.x + 7 * p.y) * std.sin(31 * p.y - 6 * p.x) + 0.2 * std.sin(34 * p.z);
  const flecks =
    std.smoothstep(0.76, 0.84, spots) *
    (1 - std.smoothstep(0.601, 0.62, std.length(p))) *
    (1 - std.smoothstep(-0.18, 0.04, p.y));
  const spotted = std.mix(blush, d.vec3f(0.71, 0.245, 0.062), flecks * 0.78);
  const tip = std.smoothstep(0.603, 0.677 + 0.06 * params.$.puff, std.length(p));
  return std.mix(spotted, d.vec3f(1, 0.95, 0.69), tip);
}

function shade(p: d.v3f, view: d.v3f, pixel: number) {
  'use gpu';
  const n = normalAt(p);
  const light = std.normalize(d.vec3f(-0.55, -0.85, -0.62));
  const l = (params.$.rotation * d.vec4f(light, 0)).xyz;
  const diffuse = std.saturate(std.dot(n, l) * 0.53 + 0.5);
  const rim = std.pow(1 - std.saturate(std.dot(n, view)), 3);
  const spec = std.pow(std.saturate(std.dot(n, std.normalize(l + view))), 32);
  const fin = finLocal(p);
  let color = skin(p);
  if (finDistance(fin) <= pixel) {
    const rays = std.cos(17 * std.atan2(fin.y, fin.x));
    const edge = std.smoothstep(0.31, 0.44, std.length(fin.xy));
    color = std.mix(
      d.vec3f(1, 0.37, 0.12),
      d.vec3f(1, 0.85, 0.35),
      0.38 + rays * 0.16 + edge * 0.46,
    );
  }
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
    if (eyeDistance(eye) <= pixel) {
      color = eyeColor(eye);
    }
    const lip = mouthLocal(p);
    if (std.length(lip) < 0.066) {
      color = std.mix(
        d.vec3f(0.24, 0.056, 0.09),
        d.vec3f(1, 0.32, 0.17),
        std.smoothstep(0.022, 0.029, std.length(lip.xy)),
      );
    }
  }
  const ao = std.saturate(fishDistance(p + n * 0.08) / 0.08);
  const fill = std.mix(d.vec3f(0.52, 0.32, 0.36), d.vec3f(1.16, 1.12, 1.06), diffuse);
  const lit = color * fill * (0.67 + 0.33 * ao);
  return lit + spec * d.vec3f(0.24, 0.21, 0.15) + rim * d.vec3f(0.22, 0.48, 0.53);
}

export const fragment = tgpu.fragmentFn({
  in: { uv: d.vec2f },
  out: d.vec4f,
})(({ uv }) => {
  'use gpu';
  const size = params.$.resolution;
  const time = params.$.time;
  const screen = ((uv * 2 - 1) * size) / std.min(size.x, size.y);
  const scale = 1.085 - params.$.puff * 0.067;
  const xy = (screen + d.vec2f(0, 0.043 * std.sin(1.9 * time))) * scale;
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
    if (surface < pixel * 0.5 || depth > 2) {
      break;
    }
    // Keep grazing rays moving so they can still reach a fin behind a spine.
    depth += std.max(surface * 0.85, pixel);
  }
  if (params.$.debug !== 0) {
    const tint = std.select(d.vec3f(1, 0.6, 0.4), d.vec3f(0.4, 0.6, 1), closest < pixel * 0.5);
    return d.vec4f(tint * (std.sin(closest * 50) * 0.25 + 0.75), 1);
  }
  const background = ocean(screen, time);
  if (closest > pixel) {
    return d.vec4f(background, 1);
  }
  const fish = shade(origin + ray * hitDepth, std.neg(ray), pixel);
  return d.vec4f(std.mix(fish, background, std.smoothstep(pixel * 0.5, pixel, closest)), 1);
});
