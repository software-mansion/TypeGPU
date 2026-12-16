import tgpu, { d, std } from 'typegpu';

// Simulate particles in a vortex, then draw lit, textured billboards.
const Particle = d.struct({ position: d.vec3f, age: d.f32, velocity: d.vec3f, radius: d.f32 });
const Camera = d.struct({
  viewProjection: d.mat4x4f,
  right: d.vec3f,
  dt: d.f32,
  up: d.vec3f,
  time: d.f32,
  eye: d.vec3f,
  light: d.vec3f,
});
const scene = tgpu.bindGroupLayout({
  camera: { uniform: Camera },
  particles: { storage: d.arrayOf(Particle) },
  sprite: { texture: d.texture2d(d.f32) },
  linear: { sampler: 'filtering' },
});
const output = tgpu.bindGroupLayout({
  next: { storage: d.arrayOf(Particle), access: 'mutable' },
});
const gravity = tgpu.slot(d.vec3f(0, -0.4, 0));
const tint = tgpu.slot(d.vec3f(0.7, 0.9, 1));

const rotate = (v, angle) => {
  'use gpu';
  const c = std.cos(angle);
  const s = std.sin(angle);
  return d.mat2x2f(d.vec2f(c, s), d.vec2f(-s, c)) * v;
};
const flow = (point, time) => {
  'use gpu';
  let v = point.xz;
  let force = d.vec2f();
  for (let i = 0; i < 4; i++) {
    v = rotate(v, time * 0.1 + d.f32(i)) * 1.4;
    force += std.sin(v.yx) / (d.f32(i) + 1);
  }
  return d.vec3f(force.x, std.cos(time + point.y), force.y);
};
const constrain = (p, v) => {
  'use gpu';
  if (std.length(p) > 8 && std.dot(p, v) > 0) {
    return std.reflect(v, std.normalize(p)) * 0.8;
  }
  return d.vec3f(v);
};
const integrate = (particle, dt) => {
  'use gpu';
  const acceleration = flow(particle.position, scene.$.camera.time) + gravity.$;
  const v = constrain(particle.position, particle.velocity + acceleration * dt);
  return Particle({
    position: particle.position + v * dt,
    age: std.fract(particle.age + dt * 0.1),
    velocity: v * 0.999,
    radius: particle.radius,
  });
};
const simulate = tgpu.computeFn({
  in: { gid: d.builtin.globalInvocationId },
  workgroupSize: [64],
})(({ gid }) => {
  'use gpu';
  if (gid.x >= std.arrayLength(scene.$.particles)) return;
  output.$.next[gid.x] = integrate(scene.$.particles[gid.x], scene.$.camera.dt);
});
const billboard = (particle, corner) => {
  'use gpu';
  const camera = scene.$.camera;
  const offset = rotate(corner, particle.age * 6.28);
  return particle.position + (camera.right * offset.x + camera.up * offset.y) * particle.radius;
};
const palette = (t) => {
  'use gpu';
  return 0.5 + 0.5 * std.cos(6.283 * (d.vec3f(t) + d.vec3f(0, 0.2, 0.4)));
};
const varyings = { uv: d.vec2f, world: d.vec3f, color: d.vec3f };
const vertex = tgpu.vertexFn({
  in: { corner: d.vec2f, instance: d.builtin.instanceIndex },
  out: { position: d.builtin.position, ...varyings },
})(({ corner, instance }) => {
  'use gpu';
  const particle = scene.$.particles[instance];
  const world = billboard(particle, corner);
  return {
    position: scene.$.camera.viewProjection * d.vec4f(world, 1),
    uv: corner * 0.5 + 0.5,
    world,
    color: palette(particle.age) * tint.$,
  };
});
const blur = (uv) => {
  'use gpu';
  const step = d.vec2f(1) / d.vec2f(std.textureDimensions(scene.$.sprite));
  let sum = d.vec4f();
  for (const x of tgpu.unroll([-1, 0, 1])) {
    sum += std.textureSample(scene.$.sprite, scene.$.linear, uv + d.vec2f(x, 0) * step);
  }
  return sum / 3;
};
const sphereNormal = (uv) => {
  'use gpu';
  const xy = uv * 2 - 1;
  return std.normalize(d.vec3f(xy, std.sqrt(std.max(0, 1 - std.dot(xy, xy)))));
};
const illuminate = (normal, world, color) => {
  'use gpu';
  const light = std.normalize(scene.$.camera.light - world);
  const view = std.normalize(scene.$.camera.eye - world);
  const half = std.normalize(light + view);
  const diffuse = std.max(0, std.dot(light, normal));
  const spec = std.pow(std.max(0, std.dot(half, normal)), 32);
  return color * (diffuse + 0.08) + spec * 0.35;
};
const tonemap = (rgb) => {
  'use gpu';
  const mapped = rgb / (rgb + 1);
  return std.pow(mapped, d.vec3f(1 / 2.2));
};
const fragment = tgpu.fragmentFn({ in: varyings, out: d.vec4f })(({ uv, world, color }) => {
  'use gpu';
  const texel = blur(uv);
  const lit = illuminate(sphereNormal(uv), world, color * texel.rgb);
  const alpha = texel.a * (1 - std.smoothstep(0.4, 0.5, std.length(uv - 0.5)));
  return d.vec4f(tonemap(lit) * alpha, alpha);
});
export function resolveShader() {
  return tgpu.resolve([simulate, vertex, fragment], { names: 'strict' });
}
