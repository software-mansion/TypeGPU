export const typescriptSamples = {
  'Vector math': `import tgpu, { d, std } from 'typegpu';

export const shade = tgpu.fn([d.vec2f], d.vec3f)((uv) => {
  'use gpu';
  const wave = std.sin(uv.x * 6.28);
  const intensity = wave * 0.5 + 0.5;
  return d.vec3f(intensity, uv.y, 1.0);
});`,
  'Function calls': `import tgpu, { d } from 'typegpu';

const square = (x: number) => {
  'use gpu';
  return x * x;
};

export const distanceSquared = tgpu.fn([d.vec2f], d.f32)((p) => {
  'use gpu';
  return square(p.x) + square(p.y);
});`,
  'Branch pruning': `import tgpu, { d } from 'typegpu';

const inverted = true;

export const remap = tgpu.fn([d.f32], d.f32)((value) => {
  'use gpu';
  if (inverted) {
    return 1 - value;
  }
  return value;
});`,
  Loop: `import tgpu, { d } from 'typegpu';

export const accumulate = tgpu.fn([d.f32], d.f32)((value) => {
  'use gpu';
  let total = d.f32(0);
  for (let i = 0; i < 4; i++) {
    total += value;
  }
  return total;
});`,
  'Particle update': `import tgpu, { d } from 'typegpu';

const Particle = d.struct({
  position: d.vec3f,
  velocity: d.vec3f,
});

const SystemData = d.struct({
  particles: d.arrayOf(Particle, 100),
  gravity: d.vec3f,
  deltaTime: d.f32,
});

const layout = tgpu.bindGroupLayout({
  systemData: { storage: SystemData, access: 'mutable' },
});

const updateParticle = tgpu.fn([Particle, d.vec3f, d.f32], Particle)(
  (particle, gravity, deltaTime) => {
    const newVelocity = particle.velocity.add(gravity.mul(deltaTime));
    const newPosition = particle.position.add(newVelocity.mul(deltaTime));

    return Particle({
      position: newPosition,
      velocity: newVelocity,
    });
  },
);

export const main = tgpu.computeFn({ workgroupSize: [1] })(() => {
  const data = layout.$.systemData;
  for (let i = 0; i < data.particles.length; i++) {
    const particle = data.particles[i];
    data.particles[i] = updateParticle(particle, data.gravity, data.deltaTime);
  }
});`,
  'Draw commands': `import { common, d, std, tgpu } from 'typegpu';

// One command type for every kind. \`shape\` picks the coverage function, \`paint\` the shade function
const Command = d.struct({
  shape: d.u32,
  paint: d.u32,
  center: d.vec2f,
  size: d.vec2f,
  color: d.vec3f,
});
type Command = d.InferGPU<typeof Command>;

const Ctx = d.struct({ p: d.vec2f, px: d.f32, time: d.f32 });
type Ctx = d.InferGPU<typeof Ctx>;

const layout = tgpu.bindGroupLayout({
  commands: { storage: d.arrayOf(Command) },
  time: { uniform: d.f32 },
});

// Turns a signed distance into coverage, antialiased over one pixel
function antialias(ctx: Ctx, dist: number) {
  'use gpu';
  return 1 - std.smoothstep(-0.5 * ctx.px, 0.5 * ctx.px, dist);
}

// Coverage functions

function circleCoverage(ctx: Ctx, cmd: Command) {
  'use gpu';
  return antialias(ctx, std.distance(ctx.p, cmd.center) - cmd.size.x);
}

function boxCoverage(ctx: Ctx, cmd: Command) {
  'use gpu';
  const q = std.abs(ctx.p.sub(cmd.center)).sub(cmd.size);
  const dist = std.length(std.max(q, d.vec2f())) + std.min(std.max(q.x, q.y), 0);
  return antialias(ctx, dist);
}

function ringCoverage(ctx: Ctx, cmd: Command) {
  'use gpu';
  const r = std.distance(ctx.p, cmd.center);
  return antialias(ctx, std.abs(r - cmd.size.x) - cmd.size.y);
}

// Shade functions

function flatShade(ctx: Ctx, cmd: Command) {
  'use gpu';
  return d.vec3f(cmd.color);
}

function stripeShade(ctx: Ctx, cmd: Command) {
  'use gpu';
  const wave = std.sin((ctx.p.x + ctx.p.y) * 40 + ctx.time * 3);
  return cmd.color.mul(0.7 + 0.3 * std.step(0, wave));
}

function glowShade(ctx: Ctx, cmd: Command) {
  'use gpu';
  const t = std.saturate(std.distance(ctx.p, cmd.center) / std.max(cmd.size.x, 0.001));
  return std.mix(d.vec3f(1), cmd.color, t);
}

// Adding a shape or a paint is one more entry here. Each gets one \`if\` in the shader
const shapes = [circleCoverage, boxCoverage, ringCoverage];
const paints = [flatShade, stripeShade, glowShade];

function coverage(ctx: Ctx, cmd: Command) {
  'use gpu';
  for (const i of tgpu.unroll(std.range(shapes.length))) {
    if (cmd.shape === i) {
      return shapes[i](ctx, cmd);
    }
  }
  return d.f32(0);
}

function shade(ctx: Ctx, cmd: Command) {
  'use gpu';
  for (const i of tgpu.unroll(std.range(paints.length))) {
    if (cmd.paint === i) {
      return paints[i](ctx, cmd);
    }
  }
  return d.vec3f();
}

export const fragment = tgpu.fragmentFn({
  in: { uv: d.vec2f },
  out: d.vec4f,
})(({ uv }) => {
  'use gpu';
  const p = uv.mul(2).sub(1).mul(d.vec2f(1, -1));
  const ctx = Ctx({ p, px: std.fwidth(p.x), time: layout.$.time });

  let color = d.vec3f(0.07, 0.07, 0.09);
  for (const cmd of layout.$.commands) {
    const cov = coverage(ctx, cmd);
    if (cov > 0) {
      color = std.mix(color, shade(ctx, cmd), cov);
    }
  }
  return d.vec4f(color, 1);
});`,
};

export const wgslSamples = {
  Triangle: `@vertex
fn vs_main(@builtin(vertex_index) vertex_index: u32) -> @builtin(position) vec4<f32> {
  let pos = array<vec2<f32>, 3>(
    vec2<f32>(-0.5, -0.5),
    vec2<f32>( 0.5, -0.5),
    vec2<f32>( 0.0,  0.5)
  );
  return vec4<f32>(pos[vertex_index], 0.0, 1.0);
}

@fragment
fn fs_main() -> @location(0) vec4<f32> {
  return vec4<f32>(1.0, 0.0, 0.0, 1.0);
}`,
};
