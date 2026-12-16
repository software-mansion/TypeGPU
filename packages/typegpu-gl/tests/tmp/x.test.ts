import { it } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { resolveGlsl, initWithGL } from '@typegpu/gl';
it('x', ({}) => {
const Boid = d.struct({ pos: d.vec3f, vel: d.vec2f, id: d.u32, m: d.mat3x3f });
const root = initWithGL({ gl: { canvas: { transferToImageBitmap() {} }, getExtension: () => null, createVertexArray: () => ({}), createFramebuffer: () => ({}), createTexture: () => ({}) } as any });
const boids = root.createReadonly(d.arrayOf(Boid, 0 as any));
const fixed = root.createReadonly(d.arrayOf(d.i32, 4));
const f = tgpu.fragmentFn({ in: { position: d.builtin.position }, out: d.vec4f })(({ position }) => {
  'use gpu';
  const i = d.u32(position.x);
  const b = boids.$[i];
  const n = std.arrayLength(boids.$);
  const all = fixed.$;
  return d.vec4f(b.pos.x + boids.$[i + 1].vel.y, d.f32(n), d.f32(all[2] + fixed.$[i]), boids.$[0].m.columns[1].z);
});
const r = resolveGlsl([f]);
process.stderr.write(r.fragment + "\n");
});
