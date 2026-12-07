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
