import { describe, expect } from 'vitest';
import { d, tgpu } from 'typegpu';
import { glOptions } from '@typegpu/gl';
import { it } from './utils/extendedTest.ts';

// Review D09 and D10 on the GLSL target. `removePointers` makes a writable pointer parameter a
// by-reference (`inout`) parameter. Reading one reads memory a later statement can write, so an
// alias's index that reads one is saved where the alias was taken (D09). A pointer into read-only
// memory can't be written through: it is an `in` parameter, and a uniform can be passed (D10).

const Cells = d.arrayOf(d.vec2f, 4);
// GLSL ES 3.00 has no arrays of arrays
const Grid = d.arrayOf(d.struct({ items: Cells }), 2);
const Index = d.struct({ k: d.u32, m: d.u32 });

describe('a pointer alias indexed through a pointer parameter (D09)', () => {
  it('saves an index computed from a pointer parameter', () => {
    const write = tgpu.fn([d.ptrFn(d.u32), d.ptrFn(Cells)])((i, arr) => {
      'use gpu';
      const e = arr.$[i.$ + 1] as d.v2f;
      i.$ += 1;
      e.y = 5;
    });
    expect(tgpu.resolve([write], glOptions())).toMatch(
      /uint (\w+) = i \+ 1u;\s*i \+= 1u;\s*arr\[\1\]\.y = 5\.0;/,
    );
  });

  it('saves indices read from members of a struct pointer parameter', () => {
    const write = tgpu.fn([d.ptrFn(Index), d.ptrFn(Grid)])((index, grid) => {
      'use gpu';
      const e = grid.$[index.$.k]!.items[index.$.m] as d.v2f;
      index.$.k = 0;
      e.x = 7;
    });
    expect(tgpu.resolve([write], glOptions())).toMatch(
      /uint (\w+) = index\.k;\s*uint (\w+) = index\.m;\s*index\.k = 0u;\s*grid\[\1\]\.items\[\2\]\.x = 7\.0;/,
    );
  });

  it('leaves an index read from a value parameter as it is', () => {
    const write = tgpu.fn([d.u32, d.ptrFn(Cells)])((i, arr) => {
      'use gpu';
      const e = arr.$[i] as d.v2f;
      arr.$[0]!.x = 2;
      e.x = 1;
    });
    const code = tgpu.resolve([write], glOptions());
    expect(code).toMatch(/arr\[0\]\.x = 2\.0;\s*arr\[i\]\.x = 1\.0;/);
    expect(code).not.toMatch(/uint \w+ = i;/);
  });
});

describe('a pointer parameter into read-only memory (D10)', () => {
  const S = d.struct({ a: d.vec3f, b: d.f32 });
  const layout = tgpu.bindGroupLayout({ u: { uniform: S } });

  it('passes a uniform by value', () => {
    const helper = tgpu.fn(
      [d.ptrUniform(S)],
      d.f32,
    )((s) => {
      'use gpu';
      return s.$.b;
    });
    const entry = () => {
      'use gpu';
      return helper(layout.$.u as d.ref<d.Infer<typeof S>>);
    };
    const code = tgpu.resolve([entry], glOptions());
    expect(code).toContain('float helper(S s) {');
    expect(code).toContain('return helper(u);');
  });

  it('passes a uniform by value next to an inout parameter', () => {
    const Limits = d.struct({ k: d.u32 });
    const limits = tgpu.bindGroupLayout({ l: { uniform: Limits } });
    const write = tgpu.fn([d.ptrUniform(Limits), d.ptrFn(Cells)])((l, arr) => {
      'use gpu';
      const e = arr.$[l.$.k] as d.v2f;
      arr.$[0]!.x = 2;
      e.x = 1;
    });
    const entry = () => {
      'use gpu';
      const arr = d.ref(Cells());
      write(limits.$.l as d.ref<d.Infer<typeof Limits>>, arr);
      return arr.$[0]!.x;
    };
    const code = tgpu.resolve([entry], glOptions());
    expect(code).toContain('void write(Limits l, inout vec2 arr[4]) {');
    expect(code).toContain('write(l, arr);');
  });

  it.each([
    ['function', d.ptrFn(S)],
    ['private', d.ptrPrivate(S)],
  ] as const)('keeps a %s pointer parameter inout', (space, ptr) => {
    const set = tgpu.fn([ptr])((s) => {
      'use gpu';
      s.$.b = 1;
    });
    const priv = tgpu.privateVar(S);
    const entry = () => {
      'use gpu';
      const local = d.ref(S());
      if (space === 'function') {
        set(local);
      } else {
        set(priv.$ as d.ref<d.Infer<typeof S>>);
      }
      return local.$.b + priv.$.b;
    };
    expect(tgpu.resolve([entry], glOptions())).toContain('void set(inout S s) {');
  });
});
