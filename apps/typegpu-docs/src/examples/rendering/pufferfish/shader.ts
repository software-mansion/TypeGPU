import { randf } from '@typegpu/noise';
import { opSmoothUnion } from '@typegpu/sdf';
import { d, std, tgpu, type TgpuRoot } from 'typegpu';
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

const restRadius = 0.6;
const bellyDrop = 0.245;
const eyeRadius = 0.135;
const faceRadii = d.vec2f(0.432, 0.49);

function bodyRadius() {
  'use gpu';
  // Let the spring rebound evenly in all directions.
  const overshoot = std.max(0, params.$.puff - 1);
  return restRadius * (1 + std.saturate(params.$.puff) + 0.15 * overshoot);
}

function heightFactor(x: number) {
  'use gpu';
  // The flattened cheeks round out completely at full inflation.
  const rest = 1 - std.saturate(params.$.puff);
  return 1 + (0.28 - 0.7 * x * x) * rest;
}

const ringStep = 0.155;
const ringCount = 10;
const maxSpines = 44;
const Spine = d.struct({
  direction: d.vec3f,
  extension: d.f32,
  axis: d.vec3f,
});
const SpineTable = d.arrayOf(Spine, maxSpines * ringCount);
export const spineTable = tgpu.accessor(SpineTable);

function ringSize(row: number) {
  'use gpu';
  return 2 * std.round(0.5 * maxSpines * std.cos(row * ringStep));
}

// Generate the layout once so the spines keep their shape throughout
// the animation and ray marching only needs to look up nearby spines.
export function createSpines(root: TgpuRoot) {
  const table = root.createMutable(SpineTable);
  root
    .createGuardedComputePipeline((x, y) => {
      'use gpu';
      const row = d.f32(y);
      const count = ringSize(row);
      if (d.f32(x) >= count) {
        return;
      }
      const index = y * maxSpines + x;
      randf.seed(d.f32(index + 1));
      const jitter = randf.inUnitCircle() * 0.27;
      const longitude = (d.f32(x) + std.fract(row * 0.5) + jitter.x) * ((2 * Math.PI) / count);
      const latitude = (row + jitter.y) * ringStep;
      const radial = d.vec2f(std.cos(longitude), std.sin(longitude));
      const direction = d.vec3f(radial * std.cos(latitude), -std.sin(latitude));
      const tangent = d.vec3f(-radial.y, radial.x, 0);
      const tilt = randf.inUnitCircle() * 0.36;
      const axis = std.normalize(
        direction + tangent * tilt.x + std.cross(tangent, direction) * tilt.y,
      );
      const extension = (0.13 + 0.03 * direction.y) * (0.68 + 0.64 * randf.sample());
      table.$[index] = Spine({ direction, extension, axis });
    })
    .dispatchThreads(maxSpines, ringCount);
  return table.buffer.as('readonly');
}

function spineDistance(p: d.v3f, index: number) {
  'use gpu';
  const spine = spineTable.$[index];
  const direction = spine.direction;
  const root = direction * bodyRadius();
  const front = std.smoothstep(0.44, 0.87, -direction.z);
  // Let the chin spines rise only after the lifting snout clears them.
  const lift = std.saturate(params.$.puff);
  const face = d.vec2f(root.x, root.y / heightFactor(root.x) + bellyDrop * lift);
  const chinGap = std.smoothstep(0.174, 0.284, face.y - 0.2 * (1 - lift));
  const browGap = std.smoothstep(0.18, 0.32, -face.y);
  const cheekGap = std.smoothstep(0.71, 0.88, std.abs(face.x));
  let clearance = std.mix(1, std.max(cheekGap, std.max(chinGap, browGap)), front);
  if (useCamera.$) {
    clearance *= std.smoothstep(1, 1.25, std.length(face / faceRadii));
  }
  const height = 0.037 + std.max(0, params.$.puff) * spine.extension * clearance;
  // Pivot around the skin and bury the wide end of the rounded cone.
  const local = p - root;
  const along = std.dot(local, spine.axis);
  const q = d.vec2f(std.length(local - along * spine.axis), along + 0.058);
  const slope = 0.026 / height;
  const side = std.sqrt(1 - slope * slope);
  const t = std.clamp(q.y - (q.x * slope) / side, 0, height);
  return std.length(q - d.vec2f(0, t)) - (0.031 - slope * t);
}

// Jitter and lean can put a tip across a sector boundary. Check the two
// neighboring spines on each of the two rings bracketing the sample.
function ringDistance(p: d.v3f, turns: number, row: number) {
  'use gpu';
  const count = ringSize(row);
  const column = std.floor(turns * count - std.fract(row * 0.5));
  const start = row * maxSpines;
  const left = start + ((column + count) % count);
  const right = start + ((column + count + 1) % count);
  return std.min(spineDistance(p, d.u32(left)), spineDistance(p, d.u32(right)));
}

function spines(p: d.v3f) {
  'use gpu';
  const turns = std.atan2(p.y, p.x) / (2 * Math.PI);
  const latitude = std.atan2(-p.z, std.length(p.xy));
  const row = std.clamp(std.floor(latitude / ringStep), 0, ringCount - 2);
  return std.min(ringDistance(p, turns, row), ringDistance(p, turns, row + 1));
}

function finLocal(p: d.v3f) {
  'use gpu';
  const x = std.abs(p.x) - bodyRadius() + 0.12;
  // The tip trails the root as the fin sweeps through the water.
  const phase = params.$.time * 5 + std.sign(p.x) * (x + 0.48) * 0.92 - x * 4.5;
  const lift = std.sin(phase);
  const sweep = std.cos(phase);
  return d.vec3f(
    x,
    p.y + 0.043 - 0.16 * std.saturate(params.$.puff) - x * (-0.22 + 0.51 * lift),
    p.z - 0.1 - x * (0.36 * sweep + 0.15),
  );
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

// The corners of the smile relax into a broad oval as the snout lifts.
function mouthDistance(p: d.v3f) {
  'use gpu';
  const puff = std.saturate(params.$.puff);
  const halfWidth = 0.206 * (1 - puff * puff);
  const x = std.clamp(p.x, -halfWidth, halfWidth);
  const curve = (1 - puff) * p.x * p.x;
  const gap = 0.016 + 0.053 * puff - 0.186 * curve;
  const q = p.xy - d.vec2f(x, 0.182 - 0.155 * puff - 0.602 * curve);
  // Correct for the slope of the stretched ends to keep the lip even.
  const axis = d.vec2f(1 - 0.59 * puff, 1);
  const v = q * axis;
  const r = std.length(v);
  return ((r - gap) * std.max(0.01, r)) / std.max(std.length(v * axis), 0.01);
}

function snoutDistance(p: d.v3f) {
  'use gpu';
  const puff = std.saturate(params.$.puff);
  const q = p - d.vec3f(0, 0.151 - 0.127 * puff, 0.117 - bodyRadius());
  return std.length(q * d.vec3f(0.518 + 0.02 * puff, 0.78, 1)) - 0.176;
}

function bodyLocal(p: d.v3f) {
  'use gpu';
  // Move the center down so the belly grows more than the crown.
  const puff = std.saturate(params.$.puff);
  const y = p.y - bellyDrop * puff;
  const xScale = 1 + 0.14 * p.y * (1 - puff);
  return d.vec3f(p.x * xScale, y * heightFactor(p.x), p.z);
}

// Translate the eyes to the surface without scaling the eyeballs or lids.
function eyeCenter() {
  'use gpu';
  const center = d.vec3f(0.452 + 0.11 * std.saturate(params.$.puff), -0.047, 0);
  const q = bodyLocal(center);
  const radius = bodyRadius();
  const depth = std.sqrt(radius * radius - std.dot(q.xy, q.xy));
  return d.vec3f(center.xy, -depth - 0.11);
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
  const body = std.length(q) - bodyRadius();
  let dist = body;
  if (params.$.puff > 0) {
    dist = opSmoothUnion(body, spines(q), 0.021);
  }
  dist = std.min(dist, finDistance(finLocal(p)));
  if (!useCamera.$) {
    const eye = d.vec3f(std.abs(p.x), p.yz) - eyeCenter();
    const snout = snoutDistance(p);
    dist = opSmoothUnion(dist, snout, 0.126);
    // Wrap the lip around the opening on the surface of the snout.
    const mouth = mouthDistance(p);
    const lip = std.length(d.vec2f(mouth - 0.029, snout)) - (0.039 + 0.012 * params.$.puff);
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
function spots(direction: d.v3f) {
  'use gpu';
  const grid = direction * restRadius * 13.5 + d.vec3f(0.7, 0.42, 0.34);
  randf.seed3(std.floor(grid));
  const offset = (d.vec3f(randf.sample(), randf.sample(), randf.sample()) - 0.5) * 0.48;
  const r = 0.112 + randf.sample() * 0.078;
  // Stretch the spacing along the skin while keeping each spot the same size.
  const delta = std.fract(grid) - 0.5 - offset;
  const tangent = delta - direction * std.dot(delta, direction);
  const dist = std.length(delta + tangent * std.saturate(params.$.puff)) - r;
  return 1 - std.smoothstep(-0.02, 0.044, dist);
}

function skin(p: d.v3f) {
  'use gpu';
  const q = bodyLocal(p);
  const height = std.length(q) - bodyRadius();
  const puff = std.saturate(params.$.puff);
  const belly = std.smoothstep(0.047, 0.275, p.y + 0.11 * p.x * p.x + 0.155 * puff);
  const back = std.mix(
    d.vec3f(0.342, 0.181, 0.127),
    d.vec3f(0.982, 0.641, 0.26),
    std.saturate(0.91 + p.y * 2.18),
  );
  let base = std.mix(back, d.vec3f(1, 0.945, 0.793) + puff * d.vec3f(0, 0.024, 0.13), belly);
  let mask = (1 - std.smoothstep(0.006, 0.076, p.y)) * (1 - std.smoothstep(0.04, 0.119, height));
  if (useCamera.$) {
    mask *= std.smoothstep(0.93, 1.08, std.length(p.xy / faceRadii));
  } else {
    const eye = d.vec3f(std.abs(p.x), p.yz) - eyeCenter();
    mask *= std.smoothstep(eyeRadius + 0.016, eyeRadius + 0.05, std.length(eye));
  }
  base = std.mix(base, d.vec3f(0.165, 0.073, 0.051), spots(std.normalize(q)) * mask);
  const tip =
    std.smoothstep(0.012, 0.12 - 0.069 * puff, height) *
    std.smoothstep(-0.59, -0.4, p.z / (1 + puff));
  return std.mix(base, d.vec3f(1, 0.963, 0.836), tip);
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
  const underbelly = std.smoothstep(0.015, 0.33, p.y) * std.saturate(params.$.puff);
  const cool = std.mix(d.vec3f(1), d.vec3f(0.741, 0.856, 1.045), underbelly * (1 - 0.7 * diffuse));
  const lit = (skin(p) * fill * cool + bounce) * (0.59 + 0.41 * ao);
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
    const center = eyeCenter();
    const eye = p - d.vec3f(std.sign(p.x) * center.x, center.yz);
    const distance = eyeDistance(eye);
    if (distance <= 0.005 + pixel) {
      const cornea = eyeColor(eye) * (0.84 + diffuse * 0.23) + rim * d.vec3f(0.052, 0.098, 0.15);
      color = std.mix(cornea, color, std.smoothstep(pixel * 0.2, pixel + 0.005, distance));
    }
    const mouth = mouthDistance(p);
    const puff = std.saturate(params.$.puff);
    const lower = std.smoothstep(0.16, 0.215, p.y + 0.155 * puff);
    const lip =
      std.mix(d.vec3f(1, 0.657, 0.415), d.vec3f(1, 0.812, 0.648), lower) * (0.6 + 0.425 * diffuse) +
      0.093 * spec;
    const paleLip = std.mix(
      lip,
      d.vec3f(1, 0.946, 0.872) * (0.56 + 0.55 * diffuse) + 0.078 * spec,
      puff,
    );
    color = std.mix(color, paleLip, 1 - std.smoothstep(0.032, 0.074, mouth));
    const cavity = std.mix(d.vec3f(0.115, 0.023, 0.03), d.vec3f(0.48, 0.118, 0.064), lower);
    const depth = 1 - std.smoothstep(-0.069, 0, mouth);
    const inside =
      std.mix(d.vec3f(0.706, 0.377, 0.312), d.vec3f(0.982, 0.713, 0.557), lower) *
      (1 - 0.176 * depth);
    const opening = std.mix(cavity, inside, puff);
    color = std.mix(opening, color, std.smoothstep(-pixel, pixel, mouth));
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
  const scale = 2.15;
  const bob = std.sin(1.9 * time);
  // A full breath fills out the belly and dampens the idle motion.
  const puff = params.$.puff;
  const offset = (0.048 - 0.022 * puff) * bob + 0.16 * puff;
  const xy = (screen + d.vec2f(0, offset)) * scale;
  // Skip rays outside the reach of the fins, even during the rebound.
  if (params.$.debug === 0 && std.length(xy) > bodyRadius() + 0.6) {
    return d.vec4f(ocean(screen, time), 1);
  }
  // Start far enough ahead of the largest puff, including the snout.
  const origin = (params.$.rotation * d.vec4f(xy, -2, 0)).xyz;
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
    if (surface < pixel * 0.13 || depth > 4) {
      break;
    }
    // Keep grazing rays moving so they can still reach a fin behind a spine.
    depth += std.max(surface * 0.81, pixel * 0.45);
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
