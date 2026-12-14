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

export function ocean(p: d.v2f, time: number) {
  'use gpu';
  const light = std.exp(-0.65 * std.length(p + d.vec2f(0.52, 1.14)));
  const water = std.mix(d.vec3f(0.008, 0.018, 0.19), d.vec3f(0.035, 0.85, 0.89), light);
  // Project moving bands of sunlight from a point above the surface.
  const x = (p.x + 1.25) / (p.y + 3.5);
  const wave = std.sin(x * 42 + time * 0.4) + std.sin(x * 71 - time * 0.32);
  const shafts = std.pow(std.saturate(0.52 + wave * 0.22 + 0.14 * std.cos(129 * x)), 3);
  const rays = d.vec3f(0.5, 0.85, 0.92) * shafts * light * light * 0.54;
  const air = bubbles(p * 1.45, time, 0.12) + bubbles(p * 3.3, time * 0.7, 0.36) * 0.35;
  const specks = bubbles(p * 8, time, 1.1) * 0.11;
  return water + rays + d.vec3f(0.69, 0.96, 1) * (air + specks);
}
