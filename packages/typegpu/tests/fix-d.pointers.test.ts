import { describe, expect } from 'vitest';
import { d, tgpu } from 'typegpu';
import { compileToJs } from 'typegpu/cpu';
import { it } from 'typegpu-testing-utility';

// Review D09 on the JavaScript target: `removePointers` turns a pointer `let` into an alias and
// keeps an index unsaved only if it is stable. A pointer parameter becomes a by-reference
// parameter, so reading it reads memory a later statement can write: it isn't stable. Each case
// runs three ways: the function called directly, the generated JavaScript, `tgpu.simulate`.

const Cells = d.arrayOf(d.vec2f, 4);
const Grid = d.arrayOf(Cells, 2);
const Index = d.struct({ k: d.u32, m: d.u32 });

function threeWays(write: (...args: never[]) => void, makeArgs: () => unknown[]) {
  const results = [
    () => {
      const args = makeArgs();
      (write as (...a: unknown[]) => void)(...args);
      return args;
    },
    () => {
      const args = makeArgs();
      (compileToJs(write as never) as unknown as (...a: unknown[]) => void)(...args);
      return args;
    },
    () => {
      const args = makeArgs();
      tgpu['~unstable'].simulate(() => (write as (...a: unknown[]) => void)(...args));
      return args;
    },
  ].map((run) => (run() as { $: unknown }[]).map((arg) => arg.$));
  return results;
}

describe('a pointer alias indexed through a pointer parameter (D09)', () => {
  it('writes the element chosen before the index pointer changed', () => {
    const write = tgpu.fn([d.ptrFn(d.u32), d.ptrFn(Cells)])((i, arr) => {
      'use gpu';
      const e = arr.$[i.$] as d.v2f;
      i.$ = 2;
      e.x = 1;
    });
    const [direct, js, simulated] = threeWays(write, () => [d.ref(d.u32(0)), d.ref(Cells())]);
    expect((direct?.[1] as d.v2f[])[0]?.x).toBe(1);
    expect(js).toStrictEqual(direct);
    expect(simulated).toStrictEqual(direct);
  });

  it('writes the element chosen by an index computed from a pointer parameter', () => {
    const write = tgpu.fn([d.ptrFn(d.u32), d.ptrFn(Cells)])((i, arr) => {
      'use gpu';
      const e = arr.$[i.$ + 1] as d.v2f;
      i.$ += 1;
      e.y = 5;
    });
    const [direct, js, simulated] = threeWays(write, () => [d.ref(d.u32(0)), d.ref(Cells())]);
    expect((direct?.[1] as d.v2f[])[1]?.y).toBe(5);
    expect(js).toStrictEqual(direct);
    expect(simulated).toStrictEqual(direct);
  });

  it('writes the element chosen by a member of a struct pointer parameter', () => {
    const write = tgpu.fn([d.ptrFn(Index), d.ptrFn(Grid)])((index, grid) => {
      'use gpu';
      const e = grid.$[index.$.k]![index.$.m] as d.v2f;
      index.$.k = 0;
      index.$.m = 3;
      e.x = 7;
    });
    const [direct, js, simulated] = threeWays(write, () => [
      d.ref(Index({ k: 1, m: 2 })),
      d.ref(Grid()),
    ]);
    expect((direct?.[1] as d.v2f[][])[1]?.[2]?.x).toBe(7);
    expect(js).toStrictEqual(direct);
    expect(simulated).toStrictEqual(direct);
  });

  it('reads an index from a pointer parameter at each use when nothing aliases it', () => {
    const write = tgpu.fn([d.ptrFn(d.u32), d.ptrFn(Cells)])((i, arr) => {
      'use gpu';
      arr.$[i.$]!.x = 3;
      i.$ = 1;
      arr.$[i.$]!.x = 4;
    });
    const [direct, js, simulated] = threeWays(write, () => [d.ref(d.u32(0)), d.ref(Cells())]);
    expect((direct?.[1] as d.v2f[]).map((v) => v.x)).toStrictEqual([3, 4, 0, 0]);
    expect(js).toStrictEqual(direct);
    expect(simulated).toStrictEqual(direct);
  });
});
