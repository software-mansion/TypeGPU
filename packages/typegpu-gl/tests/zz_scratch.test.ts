import { test } from 'vitest';
import tgpu, { d, std } from 'typegpu';
import { wgsir } from 'typegpu/~internal';

const names = Object.fromEntries(Object.entries(wgsir).filter(([k, v]) => typeof v === 'number').map(([k, v]) => [v, k]));
function dump(n: unknown, seen = new Set()): string {
  if (typeof n === 'number') return names[n] ?? String(n);
  if (!Array.isArray(n)) return JSON.stringify(n);
  if (seen.has(n)) return `<cycle ${names[n[0]]}>`;
  seen.add(n);
  const r = `[${n.map((x, i) => (i === 0 && typeof x === 'number' ? names[x] : dump(x, seen))).join(', ')}]`;
  seen.delete(n);
  return r;
}

test('dump', () => {
  const vert = tgpu.vertexFn({ in: { vi: d.builtin.vertexIndex }, out: { pos: d.builtin.position, uv: d.vec2f, id: d.interpolate('flat', d.u32) } })((input) => {
    'use gpu';
    return { pos: d.vec4f(0, 0, 0, 1), uv: d.vec2f(1), id: input.vi };
  });
  const frag = tgpu.fragmentFn({ in: { uv: d.vec2f, pos: d.builtin.position }, out: d.vec4f })((input) => {
    'use gpu';
    return d.vec4f(input.uv, input.pos.x, 1);
  });
  const root = tgpu.initFromDevice({ device: {} as GPUDevice });
  const p = root.createRenderPipeline({ vertex: vert, fragment: frag, targets: { format: 'rgba8unorm' } } as any);
  const m = tgpu['~unstable'].resolveToIR([p]);
  console.log(m.roots.map((r) => dump(r)).join('\n\n'));
  console.log(tgpu.resolve([p]));
});
