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
  'Function factories': `import tgpu, { d, std } from 'typegpu';

// A CPU function that makes GPU functions. Its arguments are baked into each one it returns
function makeWave(frequency: number, amplitude: number) {
  return function wave(x: number) {
    'use gpu';
    return std.sin(x * frequency) * amplitude;
  };
}

// GPU functions can be passed in too, and are called directly in the generated code
function makeSum(a: (x: number) => number, b: (x: number) => number) {
  return function sum(x: number) {
    'use gpu';
    return a(x) + b(x);
  };
}

const swell = makeWave(2, 0.5);
const ripple = makeWave(30, 0.05);
const water = makeSum(swell, ripple);

export const height = tgpu.fn([d.f32], d.f32)((x) => {
  'use gpu';
  return water(x);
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
  'Draw commands': `import tgpu, { d, std } from 'typegpu';

const Shape = d.struct({
  kind: d.u32,
  center: d.vec2f,
  size: d.f32,
  color: d.vec3f,
});
type Shape = d.InferGPU<typeof Shape>;

const layout = tgpu.bindGroupLayout({
  shapes: { storage: d.arrayOf(Shape) },
});

function circle(p: d.v2f, shape: Shape) {
  'use gpu';
  return std.distance(p, shape.center) - shape.size;
}

function square(p: d.v2f, shape: Shape) {
  'use gpu';
  const q = std.abs(p.sub(shape.center));
  return std.max(q.x, q.y) - shape.size;
}

// Each entry becomes one \`if\` in the unrolled loop below
const distances = [circle, square];

function shapeDistance(p: d.v2f, shape: Shape) {
  'use gpu';
  for (const i of tgpu.unroll(std.range(distances.length))) {
    if (shape.kind === i) {
      return distances[i](p, shape);
    }
  }
  return d.f32(1);
}

export const fragment = tgpu.fragmentFn({
  in: { uv: d.vec2f },
  out: d.vec4f,
})(({ uv }) => {
  'use gpu';
  const p = uv.mul(2).sub(1);
  let color = d.vec3f();
  for (const shape of layout.$.shapes) {
    if (shapeDistance(p, shape) < 0) {
      color = d.vec3f(shape.color);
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
