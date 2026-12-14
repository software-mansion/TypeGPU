import { describe, expect, vi } from 'vitest';
import { it } from 'typegpu-testing-utility';
import { tgpu, d } from 'typegpu';

describe('comptime', () => {
  it('should work in JS', () => {
    const myComptime = tgpu.comptime(() => 0.5);

    const myFn = tgpu.fn(
      [],
      d.f32,
    )(() => {
      return myComptime();
    });

    expect(myFn()).toBe(0.5);
  });

  it('behaves like a regular JS function', () => {
    const double = tgpu.comptime((a: number) => a * 2);

    expect(double).toBeInstanceOf(Function);
    expect(double.call(undefined, 2)).toBe(4);
    expect(double.apply(undefined, [3])).toBe(6);
    expect(double.bind(undefined, 4)()).toBe(8);
    expect(String(double)).toBe('comptime');
  });

  it('should work when returning a constant', () => {
    const myComptime = tgpu.comptime(() => 0.5);

    const myFn = tgpu.fn(
      [],
      d.f32,
    )(() => {
      return myComptime();
    });

    expect(tgpu.resolve([myFn])).toMatchInlineSnapshot(`
      "fn myFn() -> f32 {
        return 0.5f;
      }"
    `);
  });

  it('should work when returning a reference', () => {
    let a = 0;
    const myComptime = tgpu.comptime(() => a);
    const myFn = tgpu.fn(
      [],
      d.f32,
    )(() => {
      return myComptime();
    });

    expect(tgpu.resolve([myFn])).toMatchInlineSnapshot(`
      "fn myFn() -> f32 {
        return 0f;
      }"
    `);

    a = 1;
    expect(tgpu.resolve([myFn])).toMatchInlineSnapshot(`
      "fn myFn() -> f32 {
        return 1f;
      }"
    `);
  });

  it('should work in "normal" mode', () => {
    const stagger = tgpu.comptime((v: d.v3f) => {
      return v.add(d.vec3f(0, 1, 2));
    });

    const myFn = tgpu.fn(
      [],
      d.f32,
    )(() => {
      return stagger(d.vec3f(2)).z;
    });

    expect(tgpu.resolve([myFn])).toMatchInlineSnapshot(`
      "fn myFn() -> f32 {
        return 4f;
      }"
    `);
  });

  it('can return null', () => {
    const comptime = tgpu.comptime(() => null);
    const myFn = () => {
      'use gpu';
      return comptime() !== null ? 0 : 1;
    };

    expect(tgpu.resolve([myFn])).toMatchInlineSnapshot(`
      "fn myFn() -> i32 {
        return 1;
      }"
    `);
  });

  it('receives array expressions as plain arrays', () => {
    const inspect = tgpu.comptime((arr: unknown[]) => {
      return tgpu['~unstable'].rawCodeSnippet(
        `// isArray=${Array.isArray(arr)} value=${JSON.stringify(arr)}`,
        d.Void,
      );
    });

    function main() {
      'use gpu';
      inspect([1, 2, 3]).$;
    }

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() {
        // isArray=true value=[1,2,3];
      }"
    `);
  });

  it('receives nested array expressions with comptime-known elements', () => {
    const offset = 5;
    const sum = tgpu.comptime((arr: number[][]) => arr.flat().reduce((a, b) => a + b, 0));

    function main() {
      'use gpu';
      return sum([
        [1, 2],
        [offset, d.u32(4)],
      ]);
    }

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() -> i32 {
        return 12;
      }"
    `);
  });

  it('receives array elements as they were written, not converted to a common type', () => {
    const inspect = tgpu.comptime((arr: number[]) => {
      return tgpu['~unstable'].rawCodeSnippet(`// value=${JSON.stringify(arr)}`, d.Void);
    });

    function main() {
      'use gpu';
      // Would be [4294967295, 4] if the elements were unified to u32
      inspect([-1, d.u32(4)]).$;
    }

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() {
        // value=[-1,4];
      }"
    `);
  });

  it('does not warn about implicit conversions for array literals used only at comptime', () => {
    using warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sum = tgpu.comptime((arr: number[]) => arr.reduce((a, b) => a + b, 0));

    function main() {
      'use gpu';
      const a = sum([-1, d.u32(4)]);
      const b = sum([d.i32(1), d.f32(2)]);
    }

    tgpu.resolve([main]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('receives array expressions whose elements have no common type', () => {
    const inspect = tgpu.comptime((arr: unknown[]) => {
      return tgpu['~unstable'].rawCodeSnippet(`// value=${JSON.stringify(arr)}`, d.Void);
    });

    function main() {
      'use gpu';
      inspect([1, true, 'a', [2, 3]]).$;
      inspect([[1, 2], 3]).$;
      inspect([
        [1, 'a'],
        [true, 2],
      ]).$;
    }

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() {
        // value=[1,true,"a",[2,3]];
        // value=[[1,2],3];
        // value=[[1,"a"],[true,2]];
      }"
    `);
  });

  it('allows indexing array expressions whose elements have no common type', () => {
    function main() {
      'use gpu';
      const a = [d.vec2f(1, 2), d.u32(3)][0];
      const b = [d.vec2f(1, 2), d.u32(3)][1];
    }

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() {
        let a = vec2f(1, 2);
        const b = 3u;
      }"
    `);
  });

  it('throws when an array expression with no common element type is used in the shader', () => {
    const helper = (arr: unknown[]) => {
      'use gpu';
    };

    function returning() {
      'use gpu';
      return [1, true];
    }

    function passing() {
      'use gpu';
      helper([1, true]);
    }

    function assigning() {
      'use gpu';
      let arr = d.arrayOf(d.f32, 2)();
      // @ts-expect-error: not an array of numbers
      arr = [1, true];
    }

    expect(() => tgpu.resolve([returning])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:returning
      - fn*:returning(): 'return [1, true];' is invalid, cannot determine WGSL type of '[1, true]', because its elements cannot be automatically converted to a common type
      -----
      - Try using or defining a schema that matches your desired value the most, and wrap the value with it: 'return Schema([1, true])'
      -----]
    `);
    expect(() => tgpu.resolve([passing])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:passing
      - fn*:passing(): Passed illegal value '[1, true]' (its elements cannot be automatically converted to a common type) as the #0 argument to helper(...)
      Shellless functions can only accept arguments representing WGSL resources: constructible WGSL types, d.refs, samplers or texture views.
      Remember, that arguments such as samplers, texture views, accessors, slots etc. should be dereferenced via '.$' first.]
    `);
    expect(() => tgpu.resolve([assigning])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:assigning
      - fn*:assigning(): Right-hand side '[1, true]' of '=' is of unknown type, because its elements cannot be automatically converted to a common type.]
    `);
  });

  it('throws when an array expression contains runtime-known elements', () => {
    const sum = tgpu.comptime((arr: number[]) => arr.reduce((a, b) => a + b, 0));

    function main() {
      'use gpu';
      const a = d.f32(1);
      return sum([a, 2]);
    }

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main
      - fn*:main()
      - fn:sum: Called comptime function with runtime-known values: '[a, 2]']
    `);
  });

  it('receives comptime-known matrix columns as an array of vectors', () => {
    const inspect = tgpu.comptime((columns: readonly d.v2f[]) => {
      return tgpu['~unstable'].rawCodeSnippet(
        `// isArray=${Array.isArray(columns)} value=${JSON.stringify(columns)}`,
        d.Void,
      );
    });
    const external = d.mat2x2f(1, 2, 3, 4);

    function main() {
      'use gpu';
      inspect(d.mat2x2f(5, 6, 7, 8).columns).$;
      inspect(external.columns).$;
    }

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() {
        // isArray=true value=[[5,6],[7,8]];
        // isArray=true value=[[1,2],[3,4]];
      }"
    `);
  });

  it('throws when runtime-known matrix columns are passed in', () => {
    const count = tgpu.comptime((columns: readonly d.v2f[]) => columns.length);

    function main() {
      'use gpu';
      const m = d.mat2x2f();
      return count(m.columns);
    }

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main
      - fn*:main()
      - fn:count: Called comptime function with runtime-known values: 'm.columns']
    `);
  });

  it('receives infix operators on comptime-known values as bound functions', () => {
    const apply = tgpu.comptime((op: (rhs: number) => d.v3f) => op(2));
    const external = d.vec3f(4, 5, 6);

    function main() {
      'use gpu';
      return apply(d.vec3f(1, 2, 3).mul).add(apply(external.add));
    }

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() -> vec3f {
        return vec3f(8, 11, 14);
      }"
    `);
  });

  it('throws when infix operators on runtime-known values are passed in', () => {
    const apply = tgpu.comptime((op: (rhs: number) => d.v3f) => op(2));

    function main() {
      'use gpu';
      const v = d.vec3f(1, 2, 3);
      return apply(v.mul);
    }

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main
      - fn*:main()
      - fn:apply: Called comptime function with runtime-known values: 'v.mul']
    `);
  });

  it('throws when called with runtime-known values', () => {
    const double = tgpu.comptime((v: number) => v * 2);

    function main() {
      'use gpu';
      const a = d.f32(1);
      return double(a * 2);
    }

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main
      - fn*:main()
      - fn:double: Called comptime function with runtime-known values: 'a * 2']
    `);
  });
});
