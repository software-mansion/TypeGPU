import { it } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { lowerRaw } from '../../src/wgsir/parseWgsl.ts';
import { compileJs } from '../../src/wgsir/flattenJs.ts';

it('probe3', () => {
  const matOps = tgpu.fn([d.mat3x3f, d.vec3f], d.vec3f)((m, v) => std.transpose(m).mul(v));
  const module = tgpu['~unstable'].resolveToIR([matOps]);
  console.log(tgpu.resolve([matOps]));
  console.log(JSON.stringify(module.roots[0], (k, v) => v, 0));
  const out = compileJs(module, { lowerRaw });
  console.log(out.code);
  console.log(out.get(module.roots[0] as any)(d.mat3x3f(1, 2, 3, 4, 5, 6, 7, 8, 9), d.vec3f(1, 0, 0)));
});
