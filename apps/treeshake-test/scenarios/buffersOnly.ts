// Using TypeGPU only for typed buffers, with shaders written by hand in WGSL.
import { tgpu, d } from 'typegpu/$built$';

const Particle = d.struct({
  position: d.vec3f,
  velocity: d.vec3f,
});

const root = await tgpu.init();
const particles = root.createBuffer(d.arrayOf(Particle, 64)).$usage('storage');

particles.write(
  Array.from({ length: 64 }, (_, i) => ({ position: d.vec3f(i), velocity: d.vec3f(0, 1, 0) })),
);

const module = root.device.createShaderModule({ code: '/* hand-written WGSL */' });
console.log(module, root.unwrap(particles), await particles.read());
