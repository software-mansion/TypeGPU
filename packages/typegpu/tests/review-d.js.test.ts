import { expect } from 'vitest';
import { d, tgpu } from 'typegpu';
import { compileToJs } from 'typegpu/cpu';
import { it } from 'typegpu-testing-utility';

// D09. `removePointers` (wgsir/passes/pointers.ts) turns `let e = &(*arr)[*i]` into an alias of
// `arr[i]` and keeps the index unhoisted because `isStable` counts every parameter as stable. A
// pointer parameter becomes a by-reference parameter, so `*i` is a parameter after the rewrite,
// and the later write `*i = 2u` moves the alias. The WGSL keeps the element chosen when `e` was
// taken. The same pass feeds the GLSL target (packages/typegpu-gl/tests/review-d.test.ts).
it('D09 the JS target writes the element a pointer alias chose before its index pointer changed', () => {
  const Cells = d.arrayOf(d.vec2f, 4);
  const write = tgpu.fn([d.ptrFn(d.u32), d.ptrFn(Cells)])((i, arr) => {
    'use gpu';
    const e = arr.$[i.$] as d.v2f;
    i.$ = 2;
    e.x = 1;
  });
  const main = tgpu.fn(
    [],
    d.f32,
  )(() => {
    'use gpu';
    const arr = d.ref(Cells());
    const i = d.ref(d.u32(0));
    write(i, arr);
    return arr.$[0]!.x + 10 * arr.$[2]!.x;
  });
  expect(compileToJs(main)()).toBe(1);
});
