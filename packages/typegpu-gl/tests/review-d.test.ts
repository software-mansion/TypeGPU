import { expect } from 'vitest';
import { d, tgpu } from 'typegpu';
import { glOptions } from '@typegpu/gl';
import { it } from './utils/extendedTest.ts';

// D09 (GLSL). `removePointers` aliases `let e = &(*arr)[*i]` as `arr[i]` without saving the index,
// because the by-reference parameter `i` counts as stable. The GLSL then writes `arr[2]` where the
// WGSL writes the element `i` chose before `*i = 2u`. Expected: the index is read into a local
// before `i` changes, as the pass already does for a `var` index.
it('D09 GLSL keeps the element a pointer alias chose before its index pointer changed', () => {
  const Cells = d.arrayOf(d.vec2f, 4);
  const write = tgpu.fn([d.ptrFn(d.u32), d.ptrFn(Cells)])((i, arr) => {
    'use gpu';
    const e = arr.$[i.$] as d.v2f;
    i.$ = 2;
    e.x = 1;
  });
  const code = tgpu.resolve([write], glOptions());
  expect(code).toMatch(/uint \w+ = i;\s*i = 2u;/);
});

// D10. Every pointer parameter becomes `inout`, including one into uniform memory. GLSL can't pass
// a uniform to an `inout` parameter ("l-value required"), so ANGLE rejects the program. A
// read-only address space can be passed by value (`in`), or the target can reject the call.
it('D10 a pointer parameter into uniform memory is not printed as inout', ({ gl }) => {
  void gl;
  const S = d.struct({ a: d.vec3f, b: d.f32 });
  const layout = tgpu.bindGroupLayout({ u: { uniform: S } });
  const helper = tgpu.fn(
    [d.ptrUniform(S)],
    d.f32,
  )((s) => {
    'use gpu';
    return s.$.b;
  });
  const main = () => {
    'use gpu';
    // The generator takes a uniform binding as a `ptr<uniform>` argument; the types want a `d.ref`.
    return helper(layout.$.u as d.ref<d.Infer<typeof S>>);
  };
  expect(tgpu.resolve([main], glOptions())).not.toMatch(/inout S\b/);
});
