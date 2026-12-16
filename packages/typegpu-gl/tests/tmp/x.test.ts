import { it } from 'vitest';
import { d, tgpu } from 'typegpu';
import { resolveGlsl } from '@typegpu/gl';
it('x', () => {
const v1 = tgpu.vertexFn({
  in: { pos: d.vec2f, color: d.vec4f },
  out: { position: d.builtin.position },
})(({ pos: p, color }) => {
  'use gpu';
  return { position: d.vec4f(p, color.x, 1) };
});
const v2 = tgpu.vertexFn({
  in: { pos: d.vec2f, color: d.vec4f },
  out: { position: d.builtin.position },
})((input) => {
  'use gpu';
  return { position: d.vec4f(input.pos, input.color.x, 1) };
});
for (const v of [v1, v2]) {
const r = resolveGlsl([v]);
process.stderr.write(r.vertex + JSON.stringify(r.manifest.vertexInputs) + "\n");
}
});
