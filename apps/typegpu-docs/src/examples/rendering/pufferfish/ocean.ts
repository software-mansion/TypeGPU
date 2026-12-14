import { d, std } from 'typegpu';
import { randf } from '@typegpu/noise';

// One drifting bubble per cell, with a bright lip and a pair of reflections.
function bubbles(p: d.v2f, time: number, size: number) {
  'use gpu';
  const grid = p + d.vec2f(0.06 * std.sin(time + p.y), time * 0.18);
  randf.seed2(std.floor(grid));
  const center = d.vec2f(randf.sample(), randf.sample()) * 0.64 + 0.18;
  const radius = 0.015 + 0.073 * randf.sample();
  const q = (std.fract(grid) - center) / radius;
  const r = std.length(q);
  const lip = 1 - std.smoothstep(0, size, std.abs(r - 1));
  const glint = 1 - std.smoothstep(0.02, size + 0.22, std.length(q + d.vec2f(0.4, 0.55)));
  const glow = std.exp(-4 * r * r);
  return (lip * (0.18 + 0.28 * std.abs(q.y)) + glint + glow * 0.18) * std.pow(randf.sample(), 2);
}

// Soft silhouettes at two depths. Each blade bows away from its root.
function kelp(p: d.v2f, time: number) {
  'use gpu';
  const lane = std.floor(p.x);
  randf.seed(lane);
  const height = 0.44 + randf.sample() * 0.72;
  const t = std.saturate((1 - p.y) / height);
  const bend = 0.145 * std.sin(5.4 * t + time * 0.47 + lane * 5);
  const width = 0.241 * std.sin(2.5 * (1 - t)) * (0.94 + 0.14 * std.sin(16 * t + lane));
  const x = std.abs(std.fract(p.x) - 0.5 + bend);
  return (1 - std.smoothstep(-0.15, 0.15, x - width)) * (1 - std.smoothstep(0.91, 1, t));
}

export function ocean(p: d.v2f, time: number) {
  'use gpu';
  const light = std.exp(-0.66 * std.length(p + d.vec2f(0.34, 1.22)));
  const water = std.mix(d.vec3f(0.003, 0.002, 0.183), d.vec3f(0.132, 1.165, 1.27), light);
  const x = (p.x + 0.55) / std.max(p.y + 3.5, 0.5);
  const wave = std.sin(x * 42 + time * 0.4) + std.sin(x * 71 - time * 0.32);
  const shafts = std.pow(std.saturate(0.52 + wave * 0.22 + 0.14 * std.cos(129 * x)), 3);
  const rays = d.vec3f(0.5, 0.85, 0.92) * shafts * light * light * 0.54;
  const edge = std.smoothstep(0.3, 1.06, std.abs(p.x));
  const q = d.vec2f(p.x * 4.3, p.y + 0.52 * edge);
  const leaves =
    0.29 * kelp(q - d.vec2f(0.3, 0.69), time) +
    0.46 * kelp(q * d.vec2f(0.61, 1) - d.vec2f(5, 0.86), time);

  const sea = std.mix(water + rays, d.vec3f(0.002, 0.04, 0.16), leaves);
  const air = bubbles(p * 1.45, time, 0.12) + bubbles(p * 3.3, time * 0.7, 0.36) * 0.35;
  const specks = bubbles(p * 8, time, 1.1) * 0.11;
  return sea + d.vec3f(0.69, 0.96, 1) * (air + specks);
}
