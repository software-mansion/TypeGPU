import { beforeEach, describe, expect, vi } from 'vitest';
import { CAPTURE, captureSnippets, it } from 'typegpu-testing-utility';
import { expectDataTypeOf, extractSnippetFromFn } from '../utils/parseResolved.ts';
import { tgpu, d, std } from 'typegpu';

const numberSlot = tgpu.slot(44);
const lazyV4u = tgpu.lazy(() => d.vec4u(1, 2, 3, 4).mul(numberSlot.$));
const lazyV2f = tgpu.lazy(() => d.vec2f(1, 2).mul(numberSlot.$));

describe('WgslGenerator', () => {
  it('creates a simple return statement', () => {
    const main = () => {
      'use gpu';
      return true;
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() -> bool {
        return true;
      }"
    `);
  });

  it('creates a function body', () => {
    const main = () => {
      'use gpu';
      let a = 12;
      a += 21;
      return a;
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() -> i32 {
        var a = 12;
        a += 21i;
        return a;
      }"
    `);
  });

  it('creates correct resources for numeric literals', () => {
    expect(
      extractSnippetFromFn(() => {
        'use gpu';
        return 12;
      }).dataType.toString(),
    ).toBe('abstractInt');

    expect(
      extractSnippetFromFn(() => {
        'use gpu';
        return 12.5;
      }).dataType.toString(),
    ).toBe('abstractFloat');

    expect(
      extractSnippetFromFn(() => {
        'use gpu';
        return 12e10;
      }).dataType.toString(),
    ).toBe('abstractInt');

    expect(
      extractSnippetFromFn(() => {
        'use gpu';
        return 1.2e-3;
      }).dataType.toString(),
    ).toBe('abstractFloat');
  });

  it('generates correct resources for member access expressions', ({ root }) => {
    const TestStruct = d.struct({
      a: d.u32,
      b: d.vec2u,
    });

    const testBuffer = root.createBuffer(TestStruct).$usage('storage');
    const testUsage = testBuffer.as('mutable');

    expectDataTypeOf(() => {
      'use gpu';
      return testUsage.$.a;
    }).toStrictEqual(d.u32);

    expectDataTypeOf(() => {
      'use gpu';
      return testUsage.$.b.x;
    }).toStrictEqual(d.u32);

    expectDataTypeOf(() => {
      'use gpu';
      return testUsage.$.a + testUsage.$.b.x;
    }).toStrictEqual(d.u32);
  });

  it('generates correct resources for external resource array index access', ({ root }) => {
    const testBuffer = root.createBuffer(d.arrayOf(d.u32, 16)).$usage('uniform');

    const testUsage = testBuffer.as('uniform');

    expectDataTypeOf(() => {
      'use gpu';
      return testUsage.$[3];
    }).toStrictEqual(d.u32);
  });

  it('generates correct resources for nested struct with atomics in a complex expression', ({
    root,
  }) => {
    const testBuffer = root
      .createBuffer(
        d
          .struct({
            a: d.vec4f,
            b: d
              .struct({
                aa: d.arrayOf(
                  d.struct({ x: d.atomic(d.u32), y: d.atomic(d.i32) }).$name('DeeplyNestedStruct'),
                  64,
                ),
              })
              .$name('NestedStruct'),
          })
          .$name('TestStruct'),
      )
      .$usage('storage');

    const testUsage = testBuffer.as('mutable');

    // Check for: const value = std.atomicLoad(testUsage.$.b.aa[idx]!.y);
    //                           ^ this part should be a i32
    expectDataTypeOf(() => {
      'use gpu';
      const idx = d.u32(0);
      return std.atomicLoad(testUsage.$.b.aa[idx]!.y);
    }).toStrictEqual(d.i32);

    // Check for: const vec = std.mix(d.vec4f(), testUsage.$.a, value);
    //                        ^ this part should be a vec4f
    expectDataTypeOf(() => {
      'use gpu';
      const value = std.atomicLoad(testUsage.$.b.aa[0]!.y);
      return std.mix(d.vec4f(), testUsage.$.a, value);
    }).toStrictEqual(d.vec4f);

    // Check for: std.atomicStore(testUsage.$.b.aa[idx]!.x, vec.y);
    //                            ^ this part should be an atomic u32
    expectDataTypeOf(() => {
      'use gpu';
      const idx = d.u32(0);
      return testUsage.$.b.aa[idx]!.x;
    }).toStrictEqual(d.atomic(d.u32));
  });

  it('parses correctly "for ... of ..." statements', () => {
    const main1 = () => {
      'use gpu';
      const arr = [1, 2, 3];
      for (const foo of arr) {
        continue;
      }
    };

    const main2 = () => {
      'use gpu';
      const arr = [1, 2, 3];
      for (let foo of arr) {
        continue;
      }
    };

    expect(tgpu.resolve([main1])).toMatchInlineSnapshot(`
      "fn main1() {
        var arr = array<i32, 3>(1, 2, 3);
        for (var i = 0u; i < 3u; i += 1u) {
          let foo = arr[i];
          continue;
        }
      }"
    `);

    expect(() => tgpu.resolve([main2])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main2
      - fn*:main2(): Only \`for (const ... of ... )\` loops are supported]
    `);
  });

  it('creates correct code for "for ... of ..." statement using array of primitives', () => {
    const main = () => {
      'use gpu';
      const arr = d.arrayOf(d.f32, 3)([1, 2, 3]);
      let res = d.f32();
      for (const foo of arr) {
        res += foo;
      }
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() {
        var arr = array<f32, 3>(1f, 2f, 3f);
        var res = 0f;
        for (var i = 0u; i < 3u; i += 1u) {
          let foo = arr[i];
          res += foo;
        }
      }"
    `);
  });

  it('creates correct code for "for ... of ..." nested statements', () => {
    const main = () => {
      'use gpu';
      const arr = d.arrayOf(d.f32, 3)([1, 2, 3]);
      let res = d.f32();
      for (const foo of arr) {
        for (const boo of arr) {
          res += foo * boo;
        }
      }
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() {
        var arr = array<f32, 3>(1f, 2f, 3f);
        var res = 0f;
        for (var i = 0u; i < 3u; i += 1u) {
          let foo = arr[i];
          for (var i_1 = 0u; i_1 < 3u; i_1 += 1u) {
            let boo = arr[i_1];
            res += (foo * boo);
          }
        }
      }"
    `);
  });

  it('creates correct code for "for ... of ..." nested statements that use the same variable name', () => {
    const main = () => {
      'use gpu';
      const arr = d.arrayOf(d.f32, 3)([1, 2, 3]);
      let res = d.f32();
      for (const foo of arr) {
        for (const foo of arr) {
          res += foo * foo;
        }
      }
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() {
        var arr = array<f32, 3>(1f, 2f, 3f);
        var res = 0f;
        for (var i = 0u; i < 3u; i += 1u) {
          let foo = arr[i];
          for (var i_1 = 0u; i_1 < 3u; i_1 += 1u) {
            let foo_1 = arr[i_1];
            res += (foo_1 * foo_1);
          }
        }
      }"
    `);
  });

  it('creates correct code for "for ... of ..." statement using array function argument', () => {
    const Arr = d.arrayOf(d.vec3f, 4);

    const sum = tgpu.fn(
      [Arr],
      d.vec3f,
    )((arr) => {
      'use gpu';
      let acc = d.vec3f();
      for (const v of arr) {
        acc = acc + v;
      }
      return acc;
    });

    expect(tgpu.resolve([sum])).toMatchInlineSnapshot(`
      "fn sum(arr: array<vec3f, 4>) -> vec3f {
        var acc = vec3f();
        for (var i = 0u; i < 4u; i += 1u) {
          let v = arr[i];
          acc = (acc + v);
        }
        return acc;
      }"
    `);
  });

  it('creates correct code for "for ... of ..." statement using array of non-primitives', () => {
    const main = () => {
      'use gpu';
      const arr = d.arrayOf(d.vec2f, 3)([d.vec2f(1), d.vec2f(2), d.vec2f(3)]);
      let res = 0;
      for (const foo of arr) {
        res += foo.x;
      }
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() {
        var arr = array<vec2f, 3>(vec2f(1), vec2f(2), vec2f(3));
        var res = 0;
        for (var i = 0u; i < 3u; i += 1u) {
          let foo = (&arr[i]);
          res += i32((*foo).x);
        }
      }"
    `);
  });

  it('creates correct code for "for ... of ..." statement using runtime size array', () => {
    const layout = tgpu.bindGroupLayout({
      arr: { storage: d.arrayOf(d.f32) },
    });

    const main = () => {
      'use gpu';
      let res = d.f32(0);
      for (const foo of layout.$.arr) {
        res += foo;
      }
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<storage, read> arr: array<f32>;

      fn main() {
        var res = 0f;
        for (var i = 0u; i < arrayLength((&arr)); i += 1u) {
          let foo = arr[i];
          res += foo;
        }
      }"
    `);
  });

  it('creates correct code for "for ... of ..." statements using lazy and comptime iterables', () => {
    const comptimeVec = tgpu.comptime(() => d.vec2f(1, 2));

    const main = () => {
      'use gpu';
      const v1 = lazyV4u.$;
      for (const foo of v1) {
        continue;
      }

      const v2 = comptimeVec();
      for (const foo of v2) {
        continue;
      }
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() {
        var v1 = vec4u(44, 88, 132, 176);
        for (var i = 0u; i < 4u; i += 1u) {
          let foo = v1[i];
          continue;
        }
        var v2 = vec2f(1, 2);
        for (var i = 0u; i < 2u; i += 1u) {
          let foo = v2[i];
          continue;
        }
      }"
    `);
  });

  it('creates correct code for "for ... of ..." statements using buffer iterable', ({ root }) => {
    const b = root.createUniform(d.arrayOf(d.u32, 7));
    const acc = tgpu.accessor(d.arrayOf(d.u32, 7), b);

    const f = () => {
      'use gpu';
      let result = d.u32(0);
      for (const foo of acc.$) {
        result += foo;
      }

      return result;
    };

    expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> b: array<u32, 7>;

      fn f() -> u32 {
        var result = 0u;
        for (var i = 0u; i < 7u; i += 1u) {
          let foo = b[i];
          result += foo;
        }
        return result;
      }"
    `);
  });

  it('creates correct code for "for ... of ..." statements using vector iterables', () => {
    const main = () => {
      'use gpu';
      const v1 = d.vec4f(1, 2, 3, 4);
      const v2 = d.vec3u(5, 6, 7);
      const v3 = d.vec2b(true, false);

      let res1 = d.f32();
      let res2 = d.u32();
      let res3 = d.bool();

      for (const foo of v1) {
        res1 += foo;
      }

      for (const foo of v2) {
        res2 *= foo;
      }

      for (const foo of v3) {
        res3 = foo !== res3;
      }
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() {
        var v1 = vec4f(1, 2, 3, 4);
        var v2 = vec3u(5, 6, 7);
        var v3 = vec2<bool>(true, false);
        var res1 = 0f;
        var res2 = 0u;
        var res3 = false;
        for (var i = 0u; i < 4u; i += 1u) {
          let foo = v1[i];
          res1 += foo;
        }
        for (var i = 0u; i < 3u; i += 1u) {
          let foo = v2[i];
          res2 *= foo;
        }
        for (var i = 0u; i < 2u; i += 1u) {
          let foo = v3[i];
          res3 = (foo != res3);
        }
      }"
    `);
  });

  it('creates correct code for "for ... of ..." statement using a struct member iterable', () => {
    const TestStruct = d.struct({
      arr: d.arrayOf(d.f32, 4),
    });

    const main = () => {
      'use gpu';
      const testStruct = TestStruct({ arr: [1, 8, 8, 2] });
      for (const foo of testStruct.arr) {
        continue;
      }
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "struct TestStruct {
        arr: array<f32, 4>,
      }

      fn main() {
        var testStruct = TestStruct(array<f32, 4>(1f, 8f, 8f, 2f));
        for (var i = 0u; i < 4u; i += 1u) {
          let foo = testStruct.arr[i];
          continue;
        }
      }"
    `);
  });

  it('throws error when "for ... of ..." statement uses an ephemeral iterable', () => {
    const main = () => {
      'use gpu';
      for (const foo of [1, 2, 3]) {
        continue;
      }
    };

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main
      - fn*:main(): \`for ... of ...\` loops only support std.range or iterables stored in variables.
      -----
      You can wrap iterable with \`tgpu.unroll(...)\`. If iterable is known at comptime, the loop will be unrolled.
      -----]
    `);
  });

  it('throws error when "for ... of ..." statement uses iterable that is not an array or a vector', () => {
    const TestStruct = d.struct({
      x: d.u32,
      y: d.f32,
    });

    const main = () => {
      'use gpu';
      const testStruct = TestStruct({ x: 1, y: 2 });
      // @ts-expect-error: let's assume it has an iterator
      for (const foo of testStruct) {
        continue;
      }
    };

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main
      - fn*:main(): \`for ... of ...\` loops only support array or vector iterables]
    `);
  });

  it('throws error when "for ... of ..." statement uses let declarator', () => {
    const main = () => {
      'use gpu';
      const arr = [1, 2, 3];
      for (let foo of arr) {
        continue;
      }
    };

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main
      - fn*:main(): Only \`for (const ... of ... )\` loops are supported]
    `);
  });

  it('renames "for ... of ..." loop variable name when it is not correct in WGSL', () => {
    const main = () => {
      'use gpu';
      const arr = [1, 2, 3];
      for (const __foo of arr) {
        continue;
      }
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() {
        var arr = array<i32, 3>(1, 2, 3);
        for (var i = 0u; i < 3u; i += 1u) {
          let item = arr[i];
          continue;
        }
      }"
    `);
  });

  it('handles "for ... of ..." internal index variable when "i" is used by user', () => {
    const f1 = () => {
      'use gpu';
      const arr = [1, 2, 3];
      for (const foo of arr) {
        const i = foo;
      }
    };

    expect(tgpu.resolve([f1])).toMatchInlineSnapshot(`
      "fn f1() {
        var arr = array<i32, 3>(1, 2, 3);
        for (var i = 0u; i < 3u; i += 1u) {
          let foo = arr[i];
          {
            let i_1 = foo;
          }
        }
      }"
    `);

    const f2 = () => {
      'use gpu';
      const i = 7;
      const arr = [1, 2, 3];
      for (const foo of arr) {
        continue;
      }
    };

    expect(tgpu.resolve([f2])).toMatchInlineSnapshot(`
      "fn f2() {
        const i = 7;
        var arr = array<i32, 3>(1, 2, 3);
        for (var i_1 = 0u; i_1 < 3u; i_1 += 1u) {
          let foo = arr[i_1];
          continue;
        }
      }"
    `);
  });

  it('handles "for ... of ..." internal index variable when "i" is the buffer used earlier', ({
    root,
  }) => {
    const i = root.createUniform(d.u32, 7);

    const f = () => {
      'use gpu';
      const arr = [1, 2, 3, i.$];
      for (const foo of arr) {
        continue;
      }
    };

    expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> i: u32;

      fn f() {
        var arr = array<u32, 4>(1u, 2u, 3u, i);
        for (var i_1 = 0u; i_1 < 4u; i_1 += 1u) {
          let foo = arr[i_1];
          continue;
        }
      }"
    `);
  });

  it('handles "for ... of ..." internal index variable when "i" is the buffer used later', ({
    root,
  }) => {
    const i = root.createUniform(d.u32, 7);
    const f = () => {
      'use gpu';
      const arr = [1, 2, 3];
      for (const foo of arr) {
        const x = foo + i.$;
      }
    };

    expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> i_1: u32;

      fn f() {
        var arr = array<i32, 3>(1, 2, 3);
        for (var i = 0u; i < 3u; i += 1u) {
          let foo = arr[i];
          {
            let x = (foo + i32(i_1));
          }
        }
      }"
    `);
  });

  it('handles "for ... of ..." internal index variable when "i" is the buffer returned from accessor', ({
    root,
  }) => {
    const i = root.createUniform(d.u32, 7);

    const acc = tgpu.accessor(d.u32, () => i.$);

    const f = () => {
      'use gpu';
      const arr = [1, 2, 3];
      for (const foo of arr) {
        const x = foo + acc.$;
      }
    };

    expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> i_1: u32;

      fn f() {
        var arr = array<i32, 3>(1, 2, 3);
        for (var i = 0u; i < 3u; i += 1u) {
          let foo = arr[i];
          {
            let x = (foo + i32(i_1));
          }
        }
      }"
    `);
  });

  it('handles "for ... of ..." internal index variable when "i" is the loop variable', () => {
    const f = () => {
      'use gpu';
      const arr = [1, 2, 3];
      let res = 0;
      for (const i of arr) {
        res += i;
      }
    };

    expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
      "fn f() {
        var arr = array<i32, 3>(1, 2, 3);
        var res = 0;
        for (var i = 0u; i < 3u; i += 1u) {
          let i_1 = arr[i];
          res += i_1;
        }
      }"
    `);
  });

  it('handles "for ... of ..." loop variable name when there is shadowing', ({ root }) => {
    const i = root.createUniform(d.u32, 7);

    const f = () => {
      'use gpu';
      const arr = [1, 2, 3, i.$];
      let res = 0;
      for (const i of arr) {
        res += i;
      }
    };

    expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> i: u32;

      fn f() {
        var arr = array<u32, 4>(1u, 2u, 3u, i);
        var res = 0;
        for (var i_1 = 0u; i_1 < 4u; i_1 += 1u) {
          let i_2 = arr[i_1];
          res += i32(i_2);
        }
      }"
    `);
  });

  it('handles "for ... of ..." over `std.range`', ({ root }) => {
    const testFn = tgpu.fn(
      [],
      d.f32,
    )(() => {
      'use gpu';
      for (const bounce of std.range(12)) {
        const test = d.u32(2) + bounce;
        return d.f32(test);
      }
      return 0;
    });

    expect(tgpu.resolve([testFn])).toMatchInlineSnapshot(`
      "fn testFn() -> f32 {
        for (var i = 0u; i < 12u; i += 1u) {
          let test = (2u + i);
          return f32(test);
        }
        return 0f;
      }"
    `);
  });

  it('throws error when for ... of ... loop iterates over iterable with possible side effects', () => {
    const privateVar = tgpu.privateVar(d.u32);

    const next = () => {
      'use gpu';
      const current = privateVar.$;
      privateVar.$ += 1;
      return current;
    };

    const f = () => {
      'use gpu';
      const source = [d.vec3f(6), d.vec3f(7), d.vec3f(8)] as const;
      for (const _x of source[next()]!) {
      }
    };

    expect(() => tgpu.resolve([f])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:f
      - fn*:f(): \`for ... of ...\` loops do not support iterables with possible side effects. Store the iterable in a variable first.]
    `);
  });

  it('creates correct resources for lazy values and slots', () => {
    expectDataTypeOf(() => {
      'use gpu';
      return lazyV4u.$;
    }).toStrictEqual(d.vec4u);

    const testFn = tgpu.fn([], d.vec4u)(() => lazyV4u.$);

    expect(tgpu.resolve([testFn])).toMatchInlineSnapshot(`
      "fn testFn() -> vec4u {
        return vec4u(44, 88, 132, 176);
      }"
    `);
  });

  it('creates correct resources for indexing into a lazy value', () => {
    expectDataTypeOf(() => {
      'use gpu';
      const idx = d.u32(0);
      return lazyV2f.$[idx];
    }).toStrictEqual(d.f32);
  });

  it('generates correct code for array expressions', () => {
    const testFn = tgpu.fn(
      [],
      d.u32,
    )(() => {
      const arr = [d.u32(1), 2, 3];
      return arr[1] as number;
    });

    expect(tgpu.resolve([testFn])).toMatchInlineSnapshot(`
      "fn testFn() -> u32 {
        let arr = array<u32, 3>(1u, 2u, 3u);
        return arr[1i];
      }"
    `);
  });

  it('generates correct code for complex array expressions', () => {
    const testFn = tgpu.fn(
      [],
      d.u32,
    )(() => {
      const arr = [d.vec2u(1, 2), d.vec2u(3, 4), std.min(d.vec2u(5, 8), d.vec2u(7, 6))] as [
        d.v2u,
        d.v2u,
        d.v2u,
      ];
      return arr[1].x;
    });

    expect(tgpu.resolve([testFn])).toMatchInlineSnapshot(`
      "fn testFn() -> u32 {
        let arr = array<vec2u, 3>(vec2u(1, 2), vec2u(3, 4), vec2u(5, 6));
        return arr[1i].x;
      }"
    `);
  });

  it('does not autocast lhs of an assignment', () => {
    const testFn = tgpu.fn(
      [],
      d.u32,
    )(() => {
      let a = d.u32(12);
      const b = d.f32(2.5);
      a = b;

      return a;
    });

    expect(tgpu.resolve([testFn])).toMatchInlineSnapshot(`
      "fn testFn() -> u32 {
        var a = 12u;
        const b = 2.5f;
        a = u32(b);
        return a;
      }"
    `);
  });

  it('generates correct code for array expressions with struct elements', () => {
    const TestStruct = d.struct({
      x: d.u32,
      y: d.f32,
    });

    const testFn = tgpu.fn(
      [],
      d.f32,
    )(() => {
      const arr = [TestStruct({ x: 1, y: 2 }), TestStruct({ x: 3, y: 4 })];
      return (arr[1] as { x: number; y: number }).y;
    });

    expect(tgpu.resolve([testFn])).toMatchInlineSnapshot(`
      "struct TestStruct {
        x: u32,
        y: f32,
      }

      fn testFn() -> f32 {
        let arr = array<TestStruct, 2>(TestStruct(1u, 2f), TestStruct(3u, 4f));
        return arr[1i].y;
      }"
    `);

    const arraySnippet = extractSnippetFromFn(() => {
      'use gpu';
      const arr = [TestStruct({ x: 1, y: 2 }), TestStruct({ x: 3, y: 4 })];
      return arr;
    });

    expect(d.isWgslArray(arraySnippet.dataType)).toBe(true);
    expect((arraySnippet.dataType as unknown as d.WgslArray).elementCount).toBe(2);
    expect((arraySnippet.dataType as unknown as d.WgslArray).elementType).toBe(TestStruct);
  });

  it('generates correct code for array expressions with lazy elements', () => {
    const testFn = tgpu.fn(
      [],
      d.f32,
    )(() => {
      const arr = [lazyV2f.$, std.mul(lazyV2f.$, d.vec2f(2, 2))];
      return (arr[1] as d.v2f).y;
    });

    expect(tgpu.resolve([testFn])).toMatchInlineSnapshot(`
      "fn testFn() -> f32 {
        let arr = array<vec2f, 2>(vec2f(44, 88), vec2f(88, 176));
        return arr[1i].y;
      }"
    `);
  });

  it('allows for member access on values returned from function calls', () => {
    const TestStruct = d.struct({
      x: d.u32,
      y: d.vec3f,
    });

    const fnOne = tgpu.fn(
      [],
      TestStruct,
    )(() => {
      return TestStruct({ x: 1, y: d.vec3f(1, 2, 3) });
    });

    const fnTwo = tgpu.fn(
      [],
      d.f32,
    )(() => {
      return fnOne().y.x;
    });

    expect(tgpu.resolve([fnTwo])).toMatchInlineSnapshot(`
      "struct TestStruct {
        x: u32,
        y: vec3f,
      }

      fn fnOne() -> TestStruct {
        return TestStruct(1u, vec3f(1, 2, 3));
      }

      fn fnTwo() -> f32 {
        return fnOne().y.x;
      }"
    `);

    expectDataTypeOf(() => {
      'use gpu';
      return fnOne().y.x;
    }).toStrictEqual(d.f32);
  });

  it('generates correct code for conditional with single statement', () => {
    const main0 = tgpu.fn(
      [d.bool],
      d.u32,
    )((cond) => {
      if (cond) return 0;
      return 1;
    });

    expect(tgpu.resolve([main0])).toMatchInlineSnapshot(`
      "fn main0(cond: bool) -> u32 {
        if (cond) {
          return 0u;
        }
        return 1u;
      }"
    `);
  });

  it('generates correct code for conditional with else', () => {
    const main1 = tgpu.fn(
      [d.bool],
      d.i32,
    )((cond) => {
      let y = 0;
      if (cond) y = 1;
      else y = 2;
      return y;
    });

    expect(tgpu.resolve([main1])).toMatchInlineSnapshot(`
      "fn main1(cond: bool) -> i32 {
        var y = 0;
        if (cond) {
          y = 1i;
        }
        else {
          y = 2i;
        }
        return y;
      }"
    `);
  });

  it('generates correct code for conditionals block', () => {
    const main2 = tgpu.fn(
      [d.bool],
      d.i32,
    )((cond) => {
      let y = 0;
      if (cond) {
        y = 1;
      } else y = 2;
      return y;
    });

    expect(tgpu.resolve([main2])).toMatchInlineSnapshot(`
      "fn main2(cond: bool) -> i32 {
        var y = 0;
        if (cond) {
          y = 1i;
        }
        else {
          y = 2i;
        }
        return y;
      }"
    `);
  });

  it('generates correct code for while loops with single statements', () => {
    const main = tgpu.fn([])(() => {
      let i = 0;
      while (i < 10) i += 1;
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() {
        var i = 0;
        while ((i < 10i)) {
          i += 1i;
        }
      }"
    `);
  });

  it('throws error when incorrectly initializing function', () => {
    const internalTestFn = tgpu.fn(
      [d.vec2f],
      d.mat4x4f,
    )(() => {
      return d.mat4x4f();
    });

    const testFn = tgpu.fn([])(() => {
      // @ts-expect-error
      return internalTestFn([1, 23, 3]);
    });

    expect(() => tgpu.resolve([testFn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:testFn: Cannot convert '[1, 23, 3]' of type 'arrayOf(i32, 3)' to any of the target types: [vec2f]]
    `);
  });

  it('throws error when initializing translate4 function', () => {
    const testFn = tgpu.fn(
      [],
      d.mat4x4f,
    )(() => {
      // @ts-expect-error
      return std.translate4();
    });

    expect(() => tgpu.resolve([testFn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:testFn
      - fn:translate4: Cannot read properties of undefined (reading 'x')]
    `);
  });

  it('throws error when initializing vec4f with an array', () => {
    const testFn = tgpu.fn(
      [],
      d.mat4x4f,
    )(() => {
      // @ts-expect-error
      const x = d.vec4f([1, 2, 3, 4]);
      return d.mat4x4f();
    });

    expect(() => tgpu.resolve([testFn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:testFn
      - fn:vec4f: Cannot convert '[1, 2, 3, 4]' of type 'arrayOf(i32, 4)' to any of the target types: [f32]]
    `);
  });

  it('generates correct code for pointer value assignment', () => {
    const increment = tgpu.fn([d.ptrFn(d.f32)])((val) => {
      val.$ += 1;
    });

    expect(tgpu.resolve([increment])).toMatchInlineSnapshot(`
      "fn increment(val: ptr<function, f32>) {
        (*val) += 1f;
      }"
    `);
  });

  it('renames variables that would result in invalid WGSL', () => {
    const main = tgpu.fn(
      [],
      d.i32,
    )(() => {
      const notAKeyword = 0;
      const struct = 1;
      return struct;
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() -> i32 {
        const notAKeyword = 0;
        const struct_1 = 1;
        return struct_1;
      }"
    `);
  });

  it('renames items that would result in invalid WGSL', () => {
    const myConst0 = tgpu.const(d.u32, 1).$name('');
    const myConst1 = tgpu.const(d.u32, 1).$name('0');
    const myConst2 = tgpu.const(d.u32, 1).$name('__');
    const myConst3 = tgpu.const(d.u32, 1).$name('struct');

    const main = () => {
      'use gpu';
      const a = myConst0.$;
      const b = myConst1.$;
      const c = myConst2.$;
      const d = myConst3.$;
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "const item: u32 = 1u;

      const item_1: u32 = 1u;

      const item_2: u32 = 1u;

      const struct_1: u32 = 1u;

      fn main() {
        const a = item;
        const b = item_1;
        const c = item_2;
        const d = struct_1;
      }"
    `);
  });

  it('throws when struct prop is named wrongly', () => {
    expect(() => tgpu.resolve([d.struct({ '': d.u32 })])).toThrowErrorMatchingInlineSnapshot(
      `[Error: Invalid property key '': Identifiers cannot be equal to '' or '_']`,
    );
    expect(() => tgpu.resolve([d.struct({ '0': d.u32 })])).toThrowErrorMatchingInlineSnapshot(
      `[Error: Invalid property key '0': Not compliant with WGSL guidelines.]`,
    );
    expect(() => tgpu.resolve([d.struct({ __: d.u32 })])).toThrowErrorMatchingInlineSnapshot(
      `[Error: Invalid property key '__': Identifiers cannot start with double underscores.]`,
    );
    expect(() => tgpu.resolve([d.struct({ struct: d.u32 })])).toThrowErrorMatchingInlineSnapshot(
      `[Error: Invalid property key 'struct': Identifiers cannot start with reserved keywords.]`,
    );
  });

  it('renames parameters that would result in invalid WGSL', () => {
    const main = tgpu.fn(
      [d.i32, d.i32],
      d.i32,
    )((n, macro) => {
      return n + macro;
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main(n: i32, macro_1: i32) -> i32 {
        return (n + macro_1);
      }"
    `);
  });

  it('assigns a different name when an identifier starts with underscores', () => {
    const main1 = tgpu.fn([])(() => {
      const _ = 1;
    });

    const main2 = tgpu.fn([])(() => {
      const __my_var = 2;
    });

    expect(tgpu.resolve([main1])).toMatchInlineSnapshot(`
      "fn main1() {
        const item = 1;
      }"
    `);
    expect(tgpu.resolve([main2])).toMatchInlineSnapshot(`
      "fn main2() {
        const item = 2;
      }"
    `);
  });

  it('does not cause identifier clashes when renaming variables', () => {
    const main = tgpu.fn([])(() => {
      const mut = 1;
      const mut_1 = 2;
      const mut_1_2 = 2;
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() {
        const mut_1 = 1;
        const mut_1_1 = 2;
        const mut_1_2 = 2;
      }"
    `);
  });

  it('does not cause identifier clashes when renaming parameters', () => {
    const main = tgpu.fn([d.u32, d.u32])((extern, extern_1) => {});

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(
      `"fn main(extern_1: u32, extern_1_1: u32) {}"`,
    );
  });

  it('generates correct code for pow expression', () => {
    const power = tgpu.fn([])(() => {
      const a = d.f32(10);
      const b = d.f32(3);
      const n = a ** b;
    });

    expect(tgpu.resolve([power])).toMatchInlineSnapshot(`
      "fn power() {
        const a = 10f;
        const b = 3f;
        let n = pow(a, b);
      }"
    `);
  });

  it('calculates pow at comptime when possible', () => {
    const four = 4;
    const power = tgpu.fn([])(() => {
      const n = 2 ** four;
    });

    expect(tgpu.resolve([power])).toMatchInlineSnapshot(`
      "fn power() {
        const n = 16.;
      }"
    `);
  });

  it('casts in pow expression when necessary', () => {
    const power = tgpu.fn([])(() => {
      const a = d.u32(3);
      const b = d.i32(5);
      const m = a ** b;
    });

    expect(tgpu.resolve([power])).toMatchInlineSnapshot(`
      "fn power() {
        const a = 3u;
        const b = 5i;
        let m = pow(f32(a), f32(b));
      }"
    `);
  });

  it('casts unsigned integer bases before lowering odd powers', () => {
    const fn = () => {
      'use gpu';
      const a = d.u32(2);
      const b = a ** 3;
    };

    expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
      "fn fn_1() {
        const a = 2u;
        let b = (sign(f32(a)) * pow(abs(f32(a)), 3f));
      }"
    `);
  });

  it('keeps negative bases out of pow for integer powers written with **', () => {
    const counter = tgpu.privateVar(d.f32);
    const next = () => {
      'use gpu';
      counter.$ += 1;
      return counter.$;
    };

    const power = tgpu.fn([d.f32, d.i32, d.vec3f])((x, i, v) => {
      const a = (x - 1) ** 2;
      const b = i ** 2;
      // @ts-expect-error: TypeScript has no ** on vectors
      const c = v ** d.vec3f(2);
      const e = x ** 3;
      const f = next() ** 2;
      const p = next() ** 3;
      const g = x ** 4;
      const h = x ** 5;
      const j = x ** -1;
      const k = x ** 0;
      const l = x ** 1;
      const m = x ** 2.5;
      // @ts-expect-error: TypeScript has no ** on vectors
      const n = v ** d.vec3f(5);
      // @ts-expect-error: TypeScript has no ** on vectors
      const o = v ** d.vec3f(4, 4, 2);
    });

    expect(tgpu.resolve([power])).toMatchInlineSnapshot(`
      "var<private> counter: f32;

      fn next() -> f32 {
        counter += 1f;
        return counter;
      }

      fn power(x: f32, i: i32, v: vec3f) {
        let a = ((x - 1f) * (x - 1f));
        let b = (f32(i) * f32(i));
        let c = (v * v);
        let e = (sign(x) * pow(abs(x), 3f));
        let f = pow(abs(next()), 2f);
        let p = pow(next(), 3f);
        let g = pow(abs(x), 4f);
        let h = (sign(x) * pow(abs(x), 5f));
        let j = (sign(x) * pow(abs(x), -1f));
        let k = 1f;
        let l = x;
        let m = pow(x, 2.5f);
        let n = (sign(v) * pow(abs(v), vec3f(5)));
        let o = pow(v, vec3f(4, 4, 2));
      }"
    `);
  });

  it('throws error when accessing matrix elements directly', () => {
    const testFn = tgpu.fn([])(() => {
      const matrix = d.mat4x4f();
      const element = matrix[4];
    });

    expect(() => tgpu.resolve([testFn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:testFn: The only way of accessing matrix elements in TypeGPU functions is through the 'columns' property.]
    `);
  });

  it('generates correct code when accessing matrix elements through .columns', () => {
    const testFn = tgpu.fn([])(() => {
      const matrix = d.mat4x4f();
      const column = matrix.columns[1];
      const element = column[0];
      const directElement = matrix.columns[1][0];
    });

    expect(tgpu.resolve([testFn])).toMatchInlineSnapshot(`
      "fn testFn() {
        var matrix = mat4x4f(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
        let column = (&matrix[1i]);
        let element = (*column).x;
        let directElement = matrix[1i].x;
      }"
    `);
  });

  it('resolves when accessing matrix elements through .columns', () => {
    const matrix = tgpu.workgroupVar(d.mat4x4f);
    const index = tgpu.workgroupVar(d.u32);

    const testFn = tgpu.fn([])(() => {
      const element = matrix.$.columns[index.$];
    });

    expect(tgpu.resolve([testFn])).toMatchInlineSnapshot(`
      "var<workgroup> matrix: mat4x4f;

      var<workgroup> index: u32;

      fn testFn() {
        let element = (&matrix[index]);
      }"
    `);
  });

  it('throws a descriptive error when accessing an external array with a runtime known index', () => {
    const myArray = [9, 8, 7, 6];

    const testFn = tgpu.fn(
      [d.u32],
      d.u32,
    )((i) => {
      return myArray[i] as number;
    });

    expect(() => tgpu.resolve([testFn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:testFn: Index access 'myArray[i]' is invalid. If the value is an array, to address this, consider one of the following approaches: (1) declare the array using 'tgpu.const', (2) store the array in a buffer, or (3) define the array within the GPU function scope.]
    `);
  });

  it('throws a descriptive error when calling a function with too many arguments', () => {
    const testFn = tgpu.fn([])(() => {});
    const main = () => {
      'use gpu';
      // @ts-ignore
      testFn(1, 2);
    };

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main
      - fn*:main(): Call 'testFn(1, 2)' is invalid, the function expected at most 0 arguments]
    `);
  });

  it('throws a descriptive error when creating a non-uniform array', () => {
    const testFn = () => {
      'use gpu';
      const t = [1, 2, d.vec2u()];
    };

    expect(() => tgpu.resolve([testFn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:testFn
      - fn*:testFn(): Values '[1, 2, d.vec2u()]' cannot be automatically converted to a common type. Consider wrapping the array in an appropriate schema]
    `);
  });

  it('throws a descriptive error when returning a reference', ({ root }) => {
    const myUniform = root.createUniform(d.vec3u);
    const testFn = () => {
      'use gpu';
      const v = myUniform.$;
      return v;
    };

    expect(() => tgpu.resolve([testFn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:testFn
      - fn*:testFn(): 'return v;' is invalid, cannot return references.
      -----
      Try 'return vec3u(v);' instead.
      -----]
    `);
  });

  it('throws a descriptive error when declaring a variable without initializer', () => {
    const testFn = () => {
      'use gpu';
      // oxlint-disable-next-line typegpu/no-uninitialized-variables
      let a;
    };

    expect(() => tgpu.resolve([testFn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:testFn
      - fn*:testFn(): 'let a;' is invalid because all variables need initializers.]
    `);
  });

  it('throws a descriptive error when declaring a loose variable', () => {
    const Unstruct = d.unstruct({ prop: d.vec4f });
    const testFn = () => {
      'use gpu';
      let a = Unstruct();
    };

    expect(() => tgpu.resolve([testFn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:testFn
      - fn*:testFn(): Function 'Unstruct' is not marked with the 'use gpu' directive and cannot be used in a shader]
    `);
  });

  it('throws a descriptive error when calling an unnamed function without the use gpu directive', () => {
    const fns = [() => 1];
    const testFn = () => {
      'use gpu';
      return fns[0]!();
    };

    expect(() => tgpu.resolve([testFn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:testFn
      - fn*:testFn(): Function 'fns[0]' is not marked with the 'use gpu' directive and cannot be used in a shader]
    `);
  });

  it('throws a descriptive error when declaring a const inside TGSL', () => {
    const testFn = tgpu.fn(
      [d.u32],
      d.u32,
    )((i) => {
      const myArray = tgpu.const(d.arrayOf(d.u32, 4), [9, 8, 7, 6]);
      return myArray.$[i] as number;
    });

    expect(() => tgpu.resolve([testFn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:testFn: Constants cannot be defined within TypeGPU function scope. To address this, move the constant definition outside the function scope.]
    `);
  });

  it('generates correct indentation for nested blocks', () => {
    const main = tgpu.fn(
      [],
      d.i32,
    )(() => {
      let res = 0;
      {
        const f = 2;
        res += f;
      }
      return res;
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() -> i32 {
        var res = 0;
        {
          const f = 2;
          res += f;
        }
        return res;
      }"
    `);
  });

  it('block externals do not override identifiers', () => {
    const f = () => {
      'use gpu';
      const list = [1];
      for (const x of tgpu.unroll(list)) {
        const y = 100;
        const x = y;
        return x;
      }
    };

    expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
      "fn f() -> i32 {
        var list = array<i32, 1>(1);
        // unrolled iteration #0
        {
          const y = 100;
          let x = y;
          return x;
        }
        // ---
      }"
    `);
  });

  it('block externals are injected correctly', () => {
    const f = () => {
      'use gpu';
      for (const x of tgpu.unroll([1])) {
        const y = x;
      }
    };

    expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
      "fn f() {
        // unrolled iteration #0
        {
          const y = 1;
        }
        // ---
      }"
    `);
  });

  it('block externals are respected in nested blocks', () => {
    const f = () => {
      'use gpu';
      let result = d.i32(0);
      const list = [1];
      for (const elem of tgpu.unroll(list)) {
        {
          // We use the `elem` in a nested block
          result += elem;
        }
      }
    };

    expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
      "fn f() {
        var result = 0i;
        var list = array<i32, 1>(1);
        // unrolled iteration #0
        result += list[0u];
        // ---
      }"
    `);
  });

  it('prunes comptime if/else', () => {
    const vAccess = tgpu.accessor(d.u32);

    const fn = tgpu.fn(() => {
      'use gpu';
      let a = -1;
      if (vAccess.$ === 0) {
        const temp = 0;
        a = temp;
      } else {
        const temp = 1;
        a = temp;
      }
      const temp = a * 2;
      return temp;
    });

    expect(tgpu.resolve([fn.with(vAccess, 0)])).toMatchInlineSnapshot(`
      "fn fn_1() -> i32 {
        var a = -1;
        {
          const temp = 0;
          a = temp;
        }
        let temp = (a * 2i);
        return temp;
      }"
    `);

    expect(tgpu.resolve([fn.with(vAccess, 1)])).toMatchInlineSnapshot(`
      "fn fn_1() -> i32 {
        var a = -1;
        {
          const temp = 1;
          a = temp;
        }
        let temp = (a * 2i);
        return temp;
      }"
    `);

    expect(
      tgpu.resolve([
        fn.with(vAccess, () => {
          'use gpu';
          return d.u32(0);
        }),
      ]),
    ).toMatchInlineSnapshot(`
      "fn item() -> u32 {
        return 0u;
      }

      fn fn_1() -> i32 {
        var a = -1;
        if ((item() == 0u)) {
          const temp = 0;
          a = temp;
        }
        else {
          const temp = 1;
          a = temp;
        }
        let temp = (a * 2i);
        return temp;
      }"
    `);
  });

  it('prunes comptime if/else without blocks', () => {
    const vAccess = tgpu.accessor(d.u32);

    const fn = tgpu.fn(() => {
      'use gpu';
      let a = -1;
      if (vAccess.$ === 0) a = 0;
      else a = 1;
      return a;
    });

    expect(tgpu.resolve([fn.with(vAccess, 0)])).toMatchInlineSnapshot(`
      "fn fn_1() -> i32 {
        var a = -1;
        a = 0i;
        return a;
      }"
    `);

    expect(tgpu.resolve([fn.with(vAccess, 1)])).toMatchInlineSnapshot(`
      "fn fn_1() -> i32 {
        var a = -1;
        a = 1i;
        return a;
      }"
    `);

    expect(
      tgpu.resolve([
        fn.with(vAccess, () => {
          'use gpu';
          return d.u32(0);
        }),
      ]),
    ).toMatchInlineSnapshot(`
      "fn item() -> u32 {
        return 0u;
      }

      fn fn_1() -> i32 {
        var a = -1;
        if ((item() == 0u)) {
          a = 0i;
        }
        else {
          a = 1i;
        }
        return a;
      }"
    `);
  });

  it('dedents nested comptime if/else', () => {
    const v = 2 as number;

    const fn = () => {
      'use gpu';
      let a = -1;
      if (v === 0) {
        a = 0;
      } else {
        if (v === 1) {
          a = 1;
        } else {
          a = 2;
        }
      }
      return a;
    };

    expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
      "fn fn_1() -> i32 {
        var a = -1;
        a = 2i;
        return a;
      }"
    `);
  });

  it('dedents nested comptime if/else without else blocks', () => {
    const v = 2 as number;

    const fn = () => {
      'use gpu';
      let a = -1;
      if (v === 0) {
        a = 0;
      } else if (v === 1) {
        a = 1;
      } else {
        a = 2;
      }
    };

    expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
      "fn fn_1() {
        var a = -1;
        a = 2i;
      }"
    `);
  });

  it('prunes inequalities if comptime known (>=)', () => {
    const renderAspect = 1.5;

    const fn = () => {
      'use gpu';
      let rayDir = d.vec2f();

      if (renderAspect >= 1) {
        rayDir = d.vec2f(1, 0);
      } else {
        rayDir = d.vec2f(0, 1);
      }

      if (renderAspect < 0) {
        return d.vec2f(-1, -1);
      }

      return rayDir;
    };

    expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
      "fn fn_1() -> vec2f {
        var rayDir = vec2f();
        rayDir = vec2f(1, 0);
        return rayDir;
      }"
    `);
  });

  it('dedents multinested comptime if/else without else blocks', () => {
    const v = 3 as number;

    const fn = () => {
      'use gpu';
      let a = -1;
      if (v === 0) {
        a = 0;
      } else if (v === 1) {
        a = 1;
      } else if (v === 2) {
        a = 2;
      } else if (v === 3) {
        a = 3;
      } else if (v === 4) {
        a = 4;
      }
    };

    expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
      "fn fn_1() {
        var a = -1;
        a = 3i;
      }"
    `);
  });

  describe('handles unary operator -', () => {
    it('throws on unsigned integer operands', () => {
      const testFn = () => {
        'use gpu';
        return -d.u32(7.5);
      };

      expect(() => tgpu.resolve([testFn])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:testFn
        - fn*:testFn(): Unsupported signature. Unary operator - cannot be applied to argument of kind 'u32'.]
      `);
    });

    it('throws on unsigned integer vector operands passed to std.neg', () => {
      const testFn = tgpu.fn([d.vec2u])((value) => {
        // @ts-expect-error
        const neg = std.neg(value);
      });

      expect(() => tgpu.resolve([testFn])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn:testFn
        - fn:neg: Unsupported signature. Unary operator - cannot be applied to argument of kind 'vec2u'.]
      `);
    });
  });

  describe('handles unary operator !', () => {
    it('works with boolean runtime-known operand', () => {
      const testFn = tgpu.fn(
        [d.bool],
        d.bool,
      )((b) => {
        return !b;
      });

      expect(tgpu.resolve([testFn])).toMatchInlineSnapshot(`
        "fn testFn(b: bool) -> bool {
          return !(b);
        }"
      `);
    });

    it('throws on non-boolean runtime-known operand', () => {
      const testFn = tgpu.fn(
        [d.vec3f],
        d.bool,
      )((n) => {
        return !n;
      });

      expect(() => tgpu.resolve([testFn])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn:testFn: Unary operator ! requires boolean operand. Got 'n' of type vec3f.]
      `);
    });

    it('throws on vector runtime-known operand and provides info about std.not', () => {
      const testFn = tgpu.fn(
        [d.vec3b],
        d.bool,
      )((n) => {
        return !n;
      });

      expect(() => tgpu.resolve([testFn])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn:testFn: Unary operator ! requires boolean operand. Got 'n' of type vec3<bool>. For component-wise negation, use 'std.not'.]
      `);
    });

    it('mimics js on comptime-known operands', () => {
      const Boid = d.struct({
        pos: d.vec2f,
        vel: d.vec2f,
      });

      const b = false;
      const falsyNumber = 0;
      const truthyNumber = 1;
      const slot = tgpu.slot<d.Infer<typeof Boid>>({ pos: d.vec2f(), vel: d.vec2f() });
      const accessor = tgpu.accessor(d.vec4u, d.vec4u(1, 8, 8, 2));
      const falsy = tgpu.comptime(() => undefined);

      const f = () => {
        'use gpu';
        let r = false;
        r = !b;
        r = !falsyNumber;
        r = !truthyNumber;
        r = !slot.$;
        r = !accessor.$;
        r = !falsy();
        return r;
      };

      expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
        "fn f() -> bool {
          var r = false;
          r = true;
          r = true;
          r = false;
          r = false;
          r = false;
          r = true;
          return r;
        }"
      `);
    });

    it('chain', () => {
      const x = 0;
      const testFn = tgpu.fn(
        [d.bool],
        d.bool,
      )((b) => {
        // oxlint-disable-next-line
        return !!!b || !!!!x;
      });

      expect(tgpu.resolve([testFn])).toMatchInlineSnapshot(`
        "fn testFn(b: bool) -> bool {
          return (!(!(!(b))) || false);
        }"
      `);
    });

    it('on complex comptime-known operand', () => {
      const slot = tgpu.slot<{ a?: number }>({});

      const f = () => {
        'use gpu';
        // oxlint-disable-next-line
        if (!!slot.$.a) {
          return slot.$.a;
        }
        return 1929;
      };

      expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
          "fn f() -> i32 {
            return 1929;
          }"
        `);
    });

    it('and respects its precedence', () => {
      const f = () => {
        'use gpu';
        return false;
      };

      const main = () => {
        'use gpu';
        return !(f() && f());
      };

      expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
        "fn f() -> bool {
          return false;
        }

        fn main() -> bool {
          return !((f() && f()));
        }"
      `);
    });
  });

  it('throws a readable error when assigning an argument reference', () => {
    const testFn = tgpu.fn([d.vec3u])((v) => {
      let u = d.vec3u();
      u = v;
    });

    expect(() => tgpu.resolve([testFn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:testFn: 'u = v' is invalid, because references cannot be assigned.
      -----
      Try 'u = vec3u(v)' to copy the value instead.
      -----]
    `);
  });

  it('throws a readable error when assigning a reference', () => {
    const testFn = () => {
      'use gpu';
      let u = d.vec3u();
      const v = d.vec3u();
      u = v;
    };

    expect(() => tgpu.resolve([testFn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:testFn
      - fn*:testFn(): 'u = v' is invalid, because references cannot be assigned.
      -----
      Try 'u = vec3u(v)' to copy the value instead.
      -----]
    `);
  });

  it('throws an error with inner datatype when assigning an implicit pointer type', ({ root }) => {
    const buf = root.createMutable(d.vec3f);

    const f = () => {
      'use gpu';
      const v = d.vec3f();
      const u = v;
      u.x = 7;
      buf.$ = u;
    };

    expect(() => {
      tgpu.resolve([f]);
    }).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:f
      - fn*:f(): 'buf.$ = u' is invalid, because references cannot be assigned.
      -----
      Try 'buf.$ = vec3f(u)' to copy the value instead.
      -----]
    `);
  });

  it('throws an error with inner datatype when assigning an explicit pointer type', ({ root }) => {
    const buf = root.createMutable(d.vec3f);

    const innerF = (v: d.v3f) => {
      'use gpu';
      buf.$ = v;
    };
    const f = () => {
      'use gpu';
      const v = d.ref(d.vec3f());
      innerF(v);
    };

    expect(() => {
      tgpu.resolve([f]);
    }).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:f
      - fn*:f()
      - fn*:innerF(ptr<function, vec3f, read-write>): 'buf.$ = v' is invalid, because references cannot be assigned.
      -----
      Try 'buf.$ = vec3f(v)' to copy the value instead.
      -----]
    `);
  });

  it('throws when if statement condition is not convertible to bool', () => {
    const Boid = d.struct({ prop: d.u32 });
    const myAccess = tgpu.accessor(Boid);

    const fn = () => {
      'use gpu';
      if (myAccess.$) {
      }
    };

    expect(() => tgpu.resolve([tgpu.fn(fn).with(myAccess, { prop: 1 })]))
      .toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:fn
        - fn*:fn(): Cannot convert 'myAccess.$' of type 'struct:Boid' to any of the target types: [bool]]
      `);
  });

  it('throws a readable error on update as expression', () => {
    const fn = () => {
      'use gpu';
      let a = 1;
      const b = a++;
    };

    expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:fn
      - fn*:fn(): 'a++' is invalid because update is only allowed as a statement.]
    `);
  });

  it('throws a readable error when encountering NaN or Infinity', () => {
    const fn1 = tgpu.fn([])(() => {
      'use gpu';
      const n = Infinity;
    });

    const fn2 = tgpu.fn([])(() => {
      'use gpu';
      const n = 1 / 0;
    });

    const fn3 = tgpu.fn([])(() => {
      'use gpu';
      const n = std.div(0, 0);
    });

    expect(() => tgpu.resolve([fn1])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:fn1: Value 'Infinity' (abstractFloat) cannot be resolved due to WGSL's Finite Math Assumption (see: https://www.w3.org/TR/WGSL/#finite-math-assumption). This value might be a result of a comptime-evaluated operation.]
    `);

    expect(() => tgpu.resolve([fn2])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:fn2: Value 'Infinity' (abstractFloat) cannot be resolved due to WGSL's Finite Math Assumption (see: https://www.w3.org/TR/WGSL/#finite-math-assumption). This value might be a result of a comptime-evaluated operation.]
    `);

    expect(() => tgpu.resolve([fn3])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:fn3: Value 'NaN' (abstractFloat) cannot be resolved due to WGSL's Finite Math Assumption (see: https://www.w3.org/TR/WGSL/#finite-math-assumption). This value might be a result of a comptime-evaluated operation.]
    `);
  });

  it('array expression origin should be constant when all of its elements are constant', () => {
    const x = 6;
    const fn = () => {
      'use gpu';
      const a = CAPTURE([2, 1, 3, 7]);
      let b = CAPTURE([x, 7]);

      let y = 5;
      const c = CAPTURE([y, 8]);
    };

    const snippets = captureSnippets(fn);
    expect(snippets[0]?.origin).toBe('constant');
    expect(snippets[1]?.origin).toBe('constant');
    expect(snippets[2]?.origin).toBe('runtime');
  });

  it('d.arrayOf origin should be constant when all of its elements are constant', () => {
    const x = 6;
    const fn = () => {
      'use gpu';
      const a = CAPTURE(CAPTURE(d.arrayOf(d.u32, 4)([2, 1, 3, x]))[3]);

      let y = 6;
      const b = CAPTURE(d.arrayOf(d.i32, 2)([y, 7]));
    };

    const snippets = captureSnippets(fn);
    expect(snippets[0]?.origin).toBe('constant');
    expect(snippets[1]?.origin).toBe('constant');
    expect(snippets[2]?.origin).toBe('runtime');
  });

  it('sets origin of external arrays to constant', () => {
    const t = [1, 2, 3];
    const fn = () => {
      'use gpu';
      const a = CAPTURE(d.arrayOf(d.u32, 3)(t));
    };

    const snippets = captureSnippets(fn);
    expect(snippets[0]?.origin).toBe('constant');
  });

  it('evaluates object properties in the order they are written', () => {
    using consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const fieldX = tgpu.comptime(() => {
      console.log('fieldX');
      return 6;
    });
    const fieldY = tgpu.comptime(() => {
      console.log('fieldY');
      return 7;
    });

    const f = tgpu.fn(
      [],
      d.struct({ x: d.u32, y: d.u32 }),
    )(() => {
      'use gpu';
      return {
        y: fieldY(),
        x: fieldX(),
      };
    });

    void tgpu.resolve([f]);

    expect(consoleLogSpy.mock.calls).toEqual([['fieldY'], ['fieldX']]);
  });

  it('warns when an excess property with side effects is omitted', () => {
    using warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const Box = d.struct({ value: d.u32 });
    const state = tgpu.privateVar(d.u32);

    const impure = () => {
      'use gpu';
      state.$ = 42;
      return state.$;
    };

    const f = tgpu.fn(
      [],
      Box,
    )(() => {
      'use gpu';
      return {
        value: 7,
        extra: impure(),
      };
    });

    void tgpu.resolve([f]);

    expect(warnSpy.mock.calls[0]).toMatchInlineSnapshot(`
      [
        "⚠️ [suspicious] ",
        "Object property 'extra: impure()' in '{ value: 7, extra: impure() }' does not exist on type 'struct:Box'.
      The generated shader will omit it, so its runtime side effects will not occur.",
      ]
    `);
  });

  it('does not warn when a pure excess property is omitted', () => {
    using warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const Box = d.struct({ value: d.u32 });

    const f = tgpu.fn(
      [],
      Box,
    )(() => {
      'use gpu';
      return {
        value: 7,
        extra: 6,
      };
    });

    void tgpu.resolve([f]);

    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('warns when struct constructor reorders properties with side effects', () => {
    using warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const Struct = d.struct({
      first: d.u32,
      second: d.u32,
    });

    const state = tgpu.privateVar(d.u32);

    const firstImpure = () => {
      'use gpu';
      state.$ = 1;
      return state.$;
    };

    const secondImpure = () => {
      'use gpu';
      state.$ = 2;
      return state.$;
    };

    const f = tgpu.fn(
      [],
      Struct,
    )(() => {
      'use gpu';
      return {
        second: secondImpure(),
        first: firstImpure(),
      };
    });

    void tgpu.resolve([f]);

    expect(warnSpy.mock.calls[0]).toMatchInlineSnapshot(`
      [
        "⚠️ [suspicious] ",
        "Properties with possible side effects in '{ second: secondImpure(), first: firstImpure() }' do not match 'struct:Struct' declaration order:

        Source order:           [second, first]
        Declaration order:      [first, second]

      The generated shader will evaluate them in declaration order.",
      ]
    `);
  });

  it('does not warn when reordered properties are pure', () => {
    using warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const Struct = d.struct({
      first: d.u32,
      second: d.u32,
    });

    const f = tgpu.fn(
      [],
      Struct,
    )(() => {
      'use gpu';
      return {
        second: 2,
        first: 1,
      };
    });

    void tgpu.resolve([f]);

    expect(warnSpy).not.toHaveBeenCalled();
  });

  describe('computed object properties', () => {
    const Struct = d.struct({
      field: d.u32,
    });

    it('resolves inline string', () => {
      const f = () => {
        'use gpu';
        return Struct({ ['field']: 1 });
      };

      expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
        "struct Struct {
          field: u32,
        }

        fn f() -> Struct {
          return Struct(1u);
        }"
      `);
    });

    it('resolves external string', () => {
      const key = 'field';

      const f = () => {
        'use gpu';
        return Struct({ [key]: 1 });
      };

      expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
        "struct Struct {
          field: u32,
        }

        fn f() -> Struct {
          return Struct(1u);
        }"
      `);
    });

    it('resolves comptime function call', () => {
      const getKey = tgpu.comptime(() => 'field' as const);

      const f = () => {
        'use gpu';
        return Struct({ [getKey()]: 1 });
      };

      expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
        "struct Struct {
          field: u32,
        }

        fn f() -> Struct {
          return Struct(1u);
        }"
      `);
    });

    it('resolves builtin and inferred AutoStruct keys', ({ root }) => {
      const positionKey = '$position';
      const varyingKey = 'uv';

      const pipeline = root.createRenderPipeline({
        vertex: () => {
          'use gpu';
          return {
            [positionKey]: d.vec4f(),
            [varyingKey]: d.vec2f(),
          };
        },
        fragment: ({ uv }) => {
          'use gpu';
          return d.vec4f(uv, 0, 1);
        },
      });

      expect(tgpu.resolve([pipeline])).toMatchInlineSnapshot(`
        "struct VertexOut {
          @builtin(position) position: vec4f,
          @location(0) uv: vec2f,
        }

        @vertex fn vertex() -> VertexOut {
          return VertexOut(vec4f(), vec2f());
        }

        struct FragmentIn {
          @location(0) uv: vec2f,
        }

        @fragment fn fragment(_arg_0: FragmentIn) -> @location(0) vec4f {
          return vec4f(_arg_0.uv, 0f, 1f);
        }"
      `);
    });

    it('throws a descriptive error when an AutoStruct property has a value of unknown type', ({
      root,
    }) => {
      const pipeline = root.createRenderPipeline({
        // @ts-expect-error: functions are not valid vertex outputs
        vertex: () => {
          'use gpu';
          return {
            $position: d.vec4f(),
            extra: Math.sin,
          };
        },
        fragment: () => {
          'use gpu';
          return d.vec4f();
        },
      });

      expect(() => tgpu.resolve([pipeline])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - renderPipeline:pipeline
        - renderPipelineCore
        - autoVertexFn: Value 'Math.sin' of property 'extra' in object literal is of unknown type.]
      `);
    });

    it('preserves JS evaluation order', () => {
      using consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      const key1 = tgpu.comptime(() => {
        console.log('key1');
        return 'x' as const;
      });
      const key2 = tgpu.comptime(() => {
        console.log('key2');
        return 'y' as const;
      });
      const field1 = tgpu.comptime(() => {
        console.log('field1');
        return 6;
      });
      const field2 = tgpu.comptime(() => {
        console.log('field2');
        return 7;
      });

      const f = tgpu.fn(
        [],
        d.struct({ x: d.u32, y: d.u32 }),
      )(() => {
        'use gpu';
        return {
          [key1()]: field1(),
          [key2()]: field2(),
        };
      });

      void tgpu.resolve([f]);

      expect(consoleLogSpy.mock.calls).toEqual([['key1'], ['field1'], ['key2'], ['field2']]);
    });

    it('evaluates extra properties before stripping them', () => {
      using consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      const fieldX = tgpu.comptime(() => {
        console.log('fieldX');
        return 6;
      });
      const extraKey = tgpu.comptime(() => {
        console.log('extraKey');
        return 'extra' as const;
      });
      const extraField = tgpu.comptime(() => {
        console.log('extraField');
        return 8;
      });
      const fieldY = tgpu.comptime(() => {
        console.log('fieldY');
        return 7;
      });

      const f = tgpu.fn(
        [],
        d.struct({ x: d.u32, y: d.u32 }),
      )(() => {
        'use gpu';
        return {
          x: fieldX(),
          [extraKey()]: extraField(),
          y: fieldY(),
        };
      });

      void tgpu.resolve([f]);

      expect(consoleLogSpy.mock.calls).toEqual([
        ['fieldX'],
        ['extraKey'],
        ['extraField'],
        ['fieldY'],
      ]);
    });

    it('rejects duplicate keys', () => {
      const getKey = tgpu.comptime(() => 'field' as const);

      const f = () => {
        'use gpu';
        // @ts-ignore
        return Struct({ field: 1, [getKey()]: 2 });
      };

      expect(() => tgpu.resolve([f])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:f
        - fn*:f(): Duplicate object property key found: 'field: 1' and '[getKey()]: 2'.]
      `);
    });

    it('rejects runtime-known key', () => {
      const f = tgpu.fn(
        [d.u32],
        Struct,
      )((key) => {
        return {
          field: 1,
          [key]: 2,
        };
      });

      expect(() => tgpu.resolve([f])).toThrowErrorMatchingInlineSnapshot(`
          [Error: Resolution of the following tree failed:
          - <root>
          - fn:f: Computed object property key '[key]: 2' must be known at comptime.]
        `);
    });

    it('rejects symbol', () => {
      const s = Symbol('field');

      const f = tgpu.fn(
        [],
        Struct,
      )(() => {
        return {
          field: 1,
          [s]: 2,
        };
      });

      expect(() => tgpu.resolve([f])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn:f: Object property keys must be strings in TypeGPU functions.]
      `);
    });

    it('rejects numeric', () => {
      const x = 7;

      const f = tgpu.fn(
        [],
        Struct,
      )(() => {
        return {
          field: 1,
          [x]: 2,
        };
      });

      expect(() => tgpu.resolve([f])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn:f: Object property keys must be strings in TypeGPU functions.]
      `);
    });

    it('rejects string concatenation', () => {
      const pre = 'fie';
      const f = () => {
        'use gpu';
        // @ts-ignore
        return Struct({
          [pre + 'ld']: 1,
        });
      };

      expect(() => tgpu.resolve([f])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:f
        - fn*:f(): Left-hand side 'pre' of '+' is of unknown type.]
      `);
    });
  });

  it('unrolls a descending range ending at zero', () => {
    const main = () => {
      'use gpu';
      let sum = 0;
      for (const i of tgpu.unroll(std.range(3, 0, -1))) {
        sum += i;
      }
      return sum;
    };

    expect(main()).toBe(6);
    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() -> i32 {
        var sum = 0;
        // unrolled iteration #0
        sum += 3i;
        // unrolled iteration #1
        sum += 2i;
        // unrolled iteration #2
        sum += 1i;
        // ---
        return sum;
      }"
    `);
  });

  it('unrolls an empty range with a nonzero endpoint', () => {
    const main = () => {
      'use gpu';
      let sum = 0;
      for (const i of tgpu.unroll(std.range(3, 3))) {
        sum += i;
      }
      return sum;
    };

    expect(main()).toBe(0);
    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() -> i32 {
        let sum = 0;
        return sum;
      }"
    `);
  });

  describe('declares a runtime-indexed constant as let', () => {
    const index = tgpu.privateVar(d.i32);
    const getRuntimeInt = () => {
      'use gpu';
      return d.i32(index.$);
    };

    it('constant-immutable-def vector', () => {
      const source = tgpu.const(d.vec3i, d.vec3i());
      const main = () => {
        'use gpu';
        const _value = source.$[getRuntimeInt()];
      };

      expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
        "var<private> index: i32;

        fn getRuntimeInt() -> i32 {
          return index;
        }

        const source: vec3i = vec3i();

        fn main() {
          let _value = source[getRuntimeInt()];
        }"
      `);
    });

    it('constant vector', () => {
      const main = () => {
        'use gpu';
        const _value = d.vec3i()[getRuntimeInt()];
      };

      expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
        "var<private> index: i32;

        fn getRuntimeInt() -> i32 {
          return index;
        }

        fn main() {
          let _value = vec3i()[getRuntimeInt()];
        }"
      `);
    });

    it('constant-immutable-def matrix column', () => {
      const source = tgpu.const(d.mat2x2f, d.mat2x2f());
      const main = () => {
        'use gpu';
        const _value = source.$.columns[getRuntimeInt()];
      };

      expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
        "var<private> index: i32;

        fn getRuntimeInt() -> i32 {
          return index;
        }

        const source: mat2x2f = mat2x2f(0, 0, 0, 0);

        fn main() {
          let _value = source[getRuntimeInt()];
        }"
      `);
    });

    it('constant matrix column', () => {
      const main = () => {
        'use gpu';
        const _value = d.mat2x2f().columns[getRuntimeInt()];
      };

      expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
        "var<private> index: i32;

        fn getRuntimeInt() -> i32 {
          return index;
        }

        fn main() {
          let _value = mat2x2f(0, 0, 0, 0)[getRuntimeInt()];
        }"
      `);
    });
  });

  describe('object destructuring', () => {
    it('destructures a local struct without a temporary', () => {
      const Pair = d.struct({ a: d.i32, b: d.i32 });

      const fn = () => {
        'use gpu';
        const source = Pair({ a: 2, b: 3 });
        const { a, b: c } = source;
        return a + c;
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "struct Pair {
          a: i32,
          b: i32,
        }

        fn fn_1() -> i32 {
          let source = Pair(2i, 3i);
          let a = source.a;
          let c = source.b;
          return (a + c);
        }"
      `);
    });

    it('reads fields from a storage struct without copying it', () => {
      const Buffer = d.struct({
        id: d.i32,
        pos: d.vec2f,
        count: d.atomic(d.u32),
        data: d.arrayOf(d.f32, 0),
      });

      const layout = tgpu.bindGroupLayout({
        buf: { storage: Buffer, access: 'mutable' },
      });

      const fn = () => {
        'use gpu';
        const { id, pos, count, data } = layout.$.buf;
        const { length } = data;
        return d.f32(id) + pos.x + d.f32(std.atomicLoad(count) + length);
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "struct Buffer {
          id: i32,
          pos: vec2f,
          count: atomic<u32>,
          data: array<f32>,
        }

        @group(0) @binding(0) var<storage, read_write> buf: Buffer;

        fn fn_1() -> f32 {
          let id = buf.id;
          let pos = (&buf.pos);
          let count = (&buf.count);
          let data = (&buf.data);
          let length_1 = arrayLength(&(*data));
          return ((f32(id) + (*pos).x) + f32((atomicLoad(&(*count)) + length_1)));
        }"
      `);
    });

    it('destructures buffers directly from a bind group layout', () => {
      const layout = tgpu.bindGroupLayout({
        count: { uniform: d.u32 },
        items: { storage: d.arrayOf(d.u32, 0), access: 'mutable' },
      });

      const fn = () => {
        'use gpu';
        const { count, items } = layout.$;
        items[0] = count;
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "@group(0) @binding(0) var<uniform> count_1: u32;

        @group(0) @binding(1) var<storage, read_write> items_1: array<u32>;

        fn fn_1() {
          let count = count_1;
          let items = (&items_1);
          (*items)[0i] = count;
        }"
      `);
    });

    it('promotes local and nested structs to var when aliasing a destructured field', () => {
      const Inner = d.struct({ pos: d.vec2i });
      const Outer = d.struct({ inner: Inner });

      const fn = () => {
        'use gpu';
        const outer = Outer({ inner: Inner({ pos: d.vec2i(1, 2) }) });
        const { pos } = outer.inner;
        pos.x = 5;
        return outer.inner.pos.x;
      };

      expect(fn()).toBe(5);
      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "struct Inner {
          pos: vec2i,
        }

        struct Outer {
          inner: Inner,
        }

        fn fn_1() -> i32 {
          var outer = Outer(Inner(vec2i(1, 2)));
          let pos = (&outer.inner.pos);
          (*pos).x = 5i;
          return outer.inner.pos.x;
        }"
      `);
    });

    it('destructures a local selected by a comptime condition and tracks mutation', () => {
      const Point = d.struct({ pos: d.vec2i });
      const useFirst = tgpu.slot(true);

      const fn = () => {
        'use gpu';
        const first = Point({ pos: d.vec2i(1, 2) });
        const second = Point({ pos: d.vec2i(3, 4) });
        const { pos } = useFirst.$ ? first : second;
        pos.x = 9;
        return first.pos.x;
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "struct Point {
          pos: vec2i,
        }

        fn fn_1() -> i32 {
          var first = Point(vec2i(1, 2));
          let second = Point(vec2i(3, 4));
          let pos = (&first.pos);
          (*pos).x = 9i;
          return first.pos.x;
        }"
      `);
    });

    it('destructures vector swizzles with const and let', () => {
      const fn = () => {
        'use gpu';
        const v = d.vec3i(1, 2, 3);
        const { xy, z } = v;
        let { yz } = v;
        yz = d.vec2i(xy);
        return yz.x + z;
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "fn fn_1() -> i32 {
          let v = vec3i(1, 2, 3);
          let xy = v.xy;
          let z = v.z;
          var yz = v.yz;
          yz = xy;
          return (yz.x + z);
        }"
      `);
    });

    it('evaluates comptime and pure-memory sources once without a temporary', () => {
      const Pair = d.struct({ x: d.i32, y: d.i32 });
      const Pairs = d.arrayOf(Pair, 2);
      const points = tgpu.privateVar(d.arrayOf(d.vec2i, 2));

      let objectReads = 0;
      const getValue = tgpu.comptime(() => {
        objectReads++;
        return { x: objectReads, y: objectReads };
      });

      let indexCalls = 0;
      const nextIndex = tgpu.comptime(() => indexCalls++);

      let getterReads = 0;
      const view = {
        get points() {
          getterReads++;
          return points.$;
        },
      };

      const fn = tgpu.fn(
        [Pairs],
        d.i32,
      )((source) => {
        const { x, y } = getValue();
        const { x: a, y: b } = getValue();
        const { x: ix, y: iy } = source[nextIndex()]!;
        const { x: gx, y: gy } = view.points[0]!;
        return x + y + a + b + ix + iy + gx + gy;
      });

      const resolved = tgpu.resolve([fn]);
      expect(objectReads).toBe(2);
      expect(indexCalls).toBe(1);
      expect(getterReads).toBe(1);
      expect(resolved).toMatchInlineSnapshot(`
        "var<private> points: array<vec2i, 2>;

        struct Pair {
          x: i32,
          y: i32,
        }

        fn fn_1(source: array<Pair, 2>) -> i32 {
          const x = 1;
          const y = 1;
          const a = 2;
          const b = 2;
          let ix = source[0i].x;
          let iy = source[0i].y;
          let gx = points[0i].x;
          let gy = points[0i].y;
          return (((((((x + y) + a) + b) + ix) + iy) + gx) + gy);
        }"
      `);
    });

    it('evaluates ephemeral calls and accessors once into a temporary', () => {
      const Pair = d.struct({ a: d.i32, b: d.i32 });
      const createPair = () => {
        'use gpu';
        return Pair({ a: 2, b: 3 });
      };

      const counter = tgpu.privateVar(d.i32);
      const nextVec = () => {
        'use gpu';
        counter.$++;
        return d.vec2i(counter.$);
      };
      const vecAccessor = tgpu.accessor(d.vec2i, nextVec);
      let getterReads = 0;
      const view = {
        get point() {
          getterReads++;
          return vecAccessor.$;
        },
      };

      const main = () => {
        'use gpu';
        const { a, b: renamed } = createPair();
        const { x, y } = view.point;
        return a + renamed + x + y;
      };

      const code = tgpu.resolve([main]);
      expect(getterReads).toBe(1);
      expect(code).toMatchInlineSnapshot(`
        "struct Pair {
          a: i32,
          b: i32,
        }

        fn createPair() -> Pair {
          return Pair(2i, 3i);
        }

        var<private> counter: i32;

        fn nextVec() -> vec2i {
          counter++;
          return vec2i(counter);
        }

        fn main() -> i32 {
          let destructured = createPair();
          let a = destructured.a;
          let renamed = destructured.b;
          let destructured_1 = nextVec();
          let x = destructured_1.x;
          let y = destructured_1.y;
          return (((a + renamed) + x) + y);
        }"
      `);
    });

    it('evaluates a side-effecting index into a storage array once via a pointer', () => {
      const BigStruct = d.struct({
        id: d.i32,
        data: d.arrayOf(d.vec4f, 64),
      });
      const layout = tgpu.bindGroupLayout({
        items: { storage: d.arrayOf(BigStruct, 4) },
      });
      const calls = tgpu.privateVar(d.u32);
      const nextIndex = () => {
        'use gpu';
        const i = calls.$;
        calls.$++;
        return i;
      };

      const fn = () => {
        'use gpu';
        const { id } = layout.$.items[nextIndex()]!;
        return id;
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "var<private> calls: u32;

        fn nextIndex() -> u32 {
          let i = calls;
          calls++;
          return i;
        }

        struct BigStruct {
          id: i32,
          data: array<vec4f, 64>,
        }

        @group(0) @binding(0) var<storage, read> items: array<BigStruct, 4>;

        fn fn_1() -> i32 {
          let destructured = (&items[nextIndex()]);
          let id = (*destructured).id;
          return id;
        }"
      `);
    });

    it('keeps two const bindings of the same non-ephemeral target aliased', () => {
      const Point = d.struct({ pos: d.vec2i });

      const structFn = () => {
        'use gpu';
        const { pos: first, pos: second } = Point({ pos: d.vec2i(1, 2) });
        first.x = 7;
        return second.x;
      };

      const comptimeRefFn = () => {
        'use gpu';
        const { $: a, $: b } = d.ref(d.vec2i(1, 2));
        a.x = 99;
        return b.x;
      };

      expect(structFn()).toBe(7);
      expect(tgpu.resolve([structFn])).toMatchInlineSnapshot(`
        "struct Point {
          pos: vec2i,
        }

        fn structFn() -> i32 {
          var destructured = Point(vec2i(1, 2));
          let first = (&destructured.pos);
          let second = (&destructured.pos);
          (*first).x = 7i;
          return (*second).x;
        }"
      `);

      expect(comptimeRefFn()).toBe(99);
      expect(tgpu.resolve([comptimeRefFn])).toMatchInlineSnapshot(`
        "fn comptimeRefFn() -> i32 {
          var destructured = vec2i(1, 2);
          let a = (&destructured);
          let b = (&destructured);
          (*a).x = 99i;
          return (*b).x;
        }"
      `);
    });

    it('evaluates the producer once when destructuring fixed array length', () => {
      const calls = tgpu.privateVar(d.i32);
      const Values = d.arrayOf(d.i32, 2);
      const makeArray = () => {
        'use gpu';
        calls.$++;
        return Values([10, 20]);
      };

      const fn = () => {
        'use gpu';
        const { length: a } = makeArray();
        let { length: b } = makeArray();
        b += a;
        return b + calls.$;
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "var<private> calls: i32;

        fn makeArray() -> array<i32, 2> {
          calls++;
          return array<i32, 2>(10i, 20i);
        }

        fn fn_1() -> i32 {
          let destructured = makeArray();
          const a = 2;
          let destructured_1 = makeArray();
          var b = 2;
          b += a;
          return (b + calls);
        }"
      `);
    });

    it('does not conflict with locals or externals named destructured', () => {
      const Pair = d.struct({ a: d.i32, b: d.i32 });
      const destructured = () => {
        'use gpu';
        return Pair({ a: 2, b: 3 });
      };

      const fn = () => {
        'use gpu';
        const { a: x, b: y } = destructured();
        const { a: z } = destructured();
        const destructured_1 = 1;
        return x + y + z + destructured_1;
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "struct Pair {
          a: i32,
          b: i32,
        }

        fn destructured() -> Pair {
          return Pair(2i, 3i);
        }

        fn fn_1() -> i32 {
          let destructured_1 = destructured();
          let x = destructured_1.a;
          let y = destructured_1.b;
          let destructured_2 = destructured();
          let z = destructured_2.a;
          const destructured_1_1 = 1;
          return (((x + y) + z) + destructured_1_1);
        }"
      `);
    });

    it('handles empty destructuring for pure and side-effecting sources', () => {
      const createSource = () => {
        'use gpu';
        return d.vec2i(2, 3);
      };

      const pureFn = () => {
        'use gpu';
        const source = d.vec2i(2, 3);
        let result = 0;
        {
          // oxlint-disable-next-line no-empty-pattern -- Regression for empty destructuring.
          const {} = source;
          result += source.x;
        }
        return result;
      };

      const effectfulFn = () => {
        'use gpu';
        let result = 0;
        {
          // oxlint-disable-next-line no-empty-pattern -- Regression for empty destructuring.
          const {} = createSource();
          result += 1;
        }
        return result;
      };

      expect(pureFn()).toBe(2);
      expect(tgpu.resolve([pureFn])).toMatchInlineSnapshot(`
        "fn pureFn() -> i32 {
          let source = vec2i(2, 3);
          var result = 0;
          result += source.x;
          return result;
        }"
      `);

      expect(effectfulFn()).toBe(1);
      expect(tgpu.resolve([effectfulFn])).toMatchInlineSnapshot(`
        "fn createSource() -> vec2i {
          return vec2i(2, 3);
        }

        fn effectfulFn() -> i32 {
          var result = 0;
          {
            let destructured = createSource();
            result += 1i;
          }
          return result;
        }"
      `);
    });

    it('preserves field aliases and .$ access when destructuring d.ref on a local', () => {
      const Point = d.struct({ pos: d.vec2i, id: d.i32 });

      const fn = () => {
        'use gpu';
        const point = Point({ pos: d.vec2i(1, 2), id: 6 });
        const { pos, id } = d.ref(point);
        const { $: whole } = d.ref(point);
        pos.x += id;
        return whole.pos.x;
      };

      expect(fn()).toBe(7);
      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "struct Point {
          pos: vec2i,
          id: i32,
        }

        fn fn_1() -> i32 {
          var point = Point(vec2i(1, 2), 6i);
          let pos = (&point.pos);
          let id = point.id;
          let whole = (&point);
          (*pos).x += id;
          return (*whole).pos.x;
        }"
      `);
    });

    it('supports destructuring d.ref variables with const and scalar refs with let', () => {
      const Point = d.struct({ pos: d.vec2i, id: d.i32 });

      const fn = () => {
        'use gpu';
        const pointRef = d.ref(Point({ pos: d.vec2i(1, 2), id: 6 }));
        const { $: whole, pos } = pointRef;
        const scalarRef = d.ref(40);
        let { $: val } = scalarRef;
        pos.x += val;
        val += 1;
        return whole.pos.x + val - scalarRef.$;
      };

      expect(fn()).toBe(42);
      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "struct Point {
          pos: vec2i,
          id: i32,
        }

        fn fn_1() -> i32 {
          var pointRef = Point(vec2i(1, 2), 6i);
          let whole = (&pointRef);
          let pos = (&pointRef.pos);
          var scalarRef = 40;
          var val = scalarRef;
          (*pos).x += val;
          val += 1i;
          return (((*whole).pos.x + val) - scalarRef);
        }"
      `);
    });

    it('handles $ alongside a field when destructuring a side-effecting d.ref', () => {
      const points = tgpu.privateVar(d.arrayOf(d.vec2i, 2));
      const calls = tgpu.privateVar(d.u32);
      const nextIndex = () => {
        'use gpu';
        const index = calls.$;
        calls.$++;
        return index % 2;
      };

      const fn = () => {
        'use gpu';
        const { $: whole, x } = d.ref(points.$[nextIndex()]!);
        whole.y += x;
        return whole.y;
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "var<private> calls: u32;

        fn nextIndex() -> u32 {
          let index = calls;
          calls++;
          return (index % 2u);
        }

        var<private> points: array<vec2i, 2>;

        fn fn_1() -> i32 {
          let destructured = (&points[nextIndex()]);
          let whole = (&(*destructured));
          let x = (*destructured).x;
          (*whole).y += x;
          return (*whole).y;
        }"
      `);
    });

    it('allows binding $ alongside a scalar field in a let destructuring on a fresh d.ref', () => {
      const Point = d.struct({ pos: d.vec2i, id: d.i32 });

      const fn = () => {
        'use gpu';
        let { $: whole, id } = d.ref(Point({ pos: d.vec2i(1, 2), id: 3 }));
        whole.id = 10;
        id += 4;
        return whole.id + id;
      };

      expect(fn()).toBe(17);
      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "struct Point {
          pos: vec2i,
          id: i32,
        }

        fn fn_1() -> i32 {
          let destructured = Point(vec2i(1, 2), 3i);
          var whole = destructured;
          var id = destructured.id;
          whole.id = 10i;
          id += 4i;
          return (whole.id + id);
        }"
      `);
    });

    it('allows mutable let destructuring of scalars and fresh struct fields', () => {
      const Point = d.struct({ pos: d.vec2i, id: d.i32 });
      const makePoint = () => {
        'use gpu';
        return Point({ pos: d.vec2i(2, 3), id: 7 });
      };

      const fn = () => {
        'use gpu';
        let { pos, id: first, id: second } = makePoint();
        pos = d.vec2i(pos.y, first);
        first += 1;
        return pos.x + pos.y + first + second;
      };

      expect(fn()).toBe(25);
      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "struct Point {
          pos: vec2i,
          id: i32,
        }

        fn makePoint() -> Point {
          return Point(vec2i(2, 3), 7i);
        }

        fn fn_1() -> i32 {
          let destructured = makePoint();
          var pos = destructured.pos;
          var first = destructured.id;
          let second = destructured.id;
          pos = vec2i(pos.y, first);
          first += 1i;
          return (((pos.x + pos.y) + first) + second);
        }"
      `);
    });

    it('rejects aliasing in let destructuring of fresh structs and refs', () => {
      const Point = d.struct({ pos: d.vec2i, id: d.i32 });

      const duplicateField = () => {
        'use gpu';
        let { pos: first, pos: second } = Point({ pos: d.vec2i(1, 2), id: 3 });
        return first.x + second.y;
      };

      const wholeFirst = () => {
        'use gpu';
        let { $: whole, pos } = d.ref(Point({ pos: d.vec2i(1, 2), id: 3 }));
        pos.x = 50;
        return whole.pos.x;
      };

      const fieldFirst = () => {
        'use gpu';
        let { pos, $: whole } = d.ref(Point({ pos: d.vec2i(1, 2), id: 3 }));
        pos.x = 50;
        return whole.pos.x;
      };

      const duplicateWhole = () => {
        'use gpu';
        let { $: a, $: b } = d.ref(d.vec2i(1, 2));
        a.x = 99;
        return b.x;
      };

      expect(() => tgpu.resolve([duplicateField])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:duplicateField
        - fn*:duplicateField(): Cannot bind non-ephemeral field 'pos' more than once in a 'let' destructuring, because the bindings would alias. Use 'const' instead, or copy the value explicitly.]
      `);
      expect(() => tgpu.resolve([wholeFirst])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:wholeFirst
        - fn*:wholeFirst(): Cannot bind both '$' and non-ephemeral field 'pos' in a 'let' destructuring, because they would alias. Use 'const' instead, or copy the value explicitly.]
      `);
      expect(() => tgpu.resolve([fieldFirst])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:fieldFirst
        - fn*:fieldFirst(): Cannot bind '$' together with another non-ephemeral binding in a 'let' destructuring, because the bindings would alias. Use 'const' instead, or copy the value explicitly.]
      `);
      expect(() => tgpu.resolve([duplicateWhole])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:duplicateWhole
        - fn*:duplicateWhole(): Cannot bind '$' together with another non-ephemeral binding in a 'let' destructuring, because the bindings would alias. Use 'const' instead, or copy the value explicitly.]
      `);
    });

    it('throws on unknown WGSL type in const destructuring', () => {
      const makeVec = () => {
        'use gpu';
        return d.vec3f(1, 2, 3);
      };

      const fn = () => {
        'use gpu';
        const { add } = makeVec();
        return add;
      };

      expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:fn
        - fn*:fn(): 'const add = #destructured.add' is invalid, cannot determine WGSL type of '#destructured.add'
        -----
        - Try using or defining a schema that matches your desired value the most, and wrap the value with it: 'const add = Schema(#destructured.add)'
        -----]
      `);
    });

    it('throws a descriptive error when destructuring a memory reference to let', () => {
      const Schema = d.struct({ prop: d.vec3f });
      const Point = d.struct({ pos: d.vec2i, id: d.i32 });

      const structField = () => {
        'use gpu';
        const struct = Schema();
        let { prop } = struct;
      };

      const refVarWhole = () => {
        'use gpu';
        const refVar = d.ref(Point({ pos: d.vec2i(1, 2), id: 3 }));
        let { $: whole } = refVar;
        return whole.id;
      };

      expect(() => tgpu.resolve([structField])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:structField
        - fn*:structField(): 'let prop = struct.prop' is invalid, because references cannot be assigned to 'let' variable declarations.
        -----
        - Try 'let prop = vec3f(struct.prop)' if you need to reassign 'prop' later
        - Try 'const prop = struct.prop' if you won't reassign 'prop' later.
        -----]
      `);
      expect(() => tgpu.resolve([refVarWhole])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:refVarWhole
        - fn*:refVarWhole(): 'let whole = refVar.$' is invalid, because references cannot be assigned to 'let' variable declarations.
        -----
        - Try 'let whole = Point(refVar.$)' if you need to reassign 'whole' later
        - Try 'const whole = refVar.$' if you won't reassign 'whole' later.
        -----]
      `);
    });

    it('throws a descriptive error for a missing destructured property', () => {
      const Pair = d.struct({ a: d.i32 });
      const makePair = () => {
        'use gpu';
        return Pair({ a: 1 });
      };

      const fn = () => {
        'use gpu';
        // @ts-expect-error -- testing runtime error for missing property
        const { missing } = makePair();
        return missing;
      };

      expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:fn
        - fn*:fn(): Property 'missing' not found on 'makePair()']
      `);
    });

    it('throws a descriptive error when destructuring a void expression', () => {
      const doNothing = () => {
        'use gpu';
      };
      const pureVoid = tgpu['~unstable'].rawCodeSnippet('/* noop */', d.Void, 'runtime', false);

      const nonEmptyVoid = () => {
        'use gpu';
        // @ts-expect-error -- testing runtime error for destructuring void
        const { a } = doNothing();
        return a;
      };

      const emptyPureVoid = () => {
        'use gpu';
        // @ts-expect-error -- testing runtime error for destructuring void
        // oxlint-disable-next-line no-empty-pattern -- Regression for empty destructuring of pure void.
        const {} = pureVoid.$;
      };

      expect(() => tgpu.resolve([nonEmptyVoid])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:nonEmptyVoid
        - fn*:nonEmptyVoid(): 'const { a } = doNothing()' is invalid, cannot determine WGSL type of 'doNothing()']
      `);
      expect(() => tgpu.resolve([emptyPureVoid])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:emptyPureVoid
        - fn*:emptyPureVoid(): 'const {} = pureVoid.$' is invalid, cannot determine WGSL type of 'pureVoid.$']
      `);
    });

    it('throws a descriptive error when destructuring comptime null or undefined', () => {
      const Point = d.struct({ pos: d.vec2i, id: d.i32 });
      const optSlot = tgpu.slot<{ a: number } | null>(null);
      const getUndef = tgpu.comptime((): { a: number } | undefined => undefined);
      const arrAcc = tgpu.accessor(d.arrayOf(Point, 2), [
        { pos: d.vec2i(1, 2), id: 3 },
        { pos: d.vec2i(4, 5), id: 6 },
      ]);

      const nonEmptyNullSlot = () => {
        'use gpu';
        // @ts-expect-error -- testing runtime error for destructuring null
        const { a } = optSlot.$;
        return a;
      };

      const emptyUndefined = () => {
        'use gpu';
        // @ts-expect-error -- testing runtime error for destructuring undefined
        // oxlint-disable-next-line no-empty-pattern -- Regression for empty destructuring of undefined.
        const {} = getUndef();
      };

      const oobStructElement = () => {
        'use gpu';
        // oxlint-disable-next-line no-empty-pattern -- Regression for destructuring out-of-bounds comptime struct element.
        const {} = arrAcc.$[99]!;
        return 1;
      };

      expect(() => tgpu.resolve([nonEmptyNullSlot])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:nonEmptyNullSlot
        - fn*:nonEmptyNullSlot(): 'const { a } = optSlot.$' is invalid, cannot destructure 'null']
      `);
      expect(() => tgpu.resolve([emptyUndefined])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:emptyUndefined
        - fn*:emptyUndefined(): 'const {} = getUndef()' is invalid, cannot destructure 'undefined']
      `);
      expect(() => tgpu.resolve([oobStructElement])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:oobStructElement
        - fn*:oobStructElement(): 'const {} = arrAcc.$[99]' is invalid, cannot destructure 'undefined']
      `);
    });

    it('preserves const when destructuring a pure constant scalar d.ref', () => {
      const fn = () => {
        'use gpu';
        const { $: big } = d.ref(3000000000);
        return d.u32(big);
      };

      expect(fn()).toBe(3000000000);
      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "fn fn_1() -> u32 {
          const big = 3000000000;
          return u32(big);
        }"
      `);
    });

    it('aliases shared non-ephemeral fields on a comptime object and rejects them in let', () => {
      const Point = d.struct({ pos: d.vec2i, id: d.i32 });
      const comptimePoint = tgpu.comptime(() => Point({ pos: d.vec2i(1, 2), id: 3 }));
      const getSharedPair = tgpu.comptime(() => {
        const shared = d.vec2i(1, 2);
        return { first: shared, second: shared };
      });

      const constFn = () => {
        'use gpu';
        const { first, second } = getSharedPair();
        first.x = 99;
        return second.x;
      };

      const letSameKey = () => {
        'use gpu';
        let { pos: a, pos: b } = comptimePoint();
        a.x = 99;
        return b.x;
      };

      const letDifferentKeys = () => {
        'use gpu';
        let { first, second } = getSharedPair();
        first.x = 99;
        return second.x;
      };

      expect(constFn()).toBe(99);
      expect(tgpu.resolve([constFn])).toMatchInlineSnapshot(`
        "fn constFn() -> i32 {
          var first = vec2i(1, 2);
          let second = (&first);
          first.x = 99i;
          return (*second).x;
        }"
      `);
      expect(() => tgpu.resolve([letSameKey])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:letSameKey
        - fn*:letSameKey(): Cannot bind non-ephemeral field 'pos' more than once in a 'let' destructuring, because the bindings would alias. Use 'const' instead, or copy the value explicitly.]
      `);
      expect(() => tgpu.resolve([letDifferentKeys])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:letDifferentKeys
        - fn*:letDifferentKeys(): Cannot bind both 'first' and 'second' in a 'let' destructuring, because they refer to the same non-ephemeral value and would alias. Use 'const' instead, or copy the value explicitly.]
      `);
    });

    it('materializes a comptime struct accessor once and preserves aliasing semantics', () => {
      const Point = d.struct({ pos: d.vec2i, id: d.i32 });
      const pointAcc = tgpu.accessor(Point, { pos: d.vec2i(1, 2), id: 3 });

      const fn = () => {
        'use gpu';
        const { pos: a, pos: b, id } = pointAcc.$;
        a.x = 99;
        return b.x + id;
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "struct Point {
          pos: vec2i,
          id: i32,
        }

        fn fn_1() -> i32 {
          var destructured = Point(vec2i(1, 2), 3i);
          let a = (&destructured.pos);
          let b = (&destructured.pos);
          let id = destructured.id;
          (*a).x = 99i;
          return ((*b).x + id);
        }"
      `);
    });

    it('does not falsely alias comptime vector swizzles or getters returning fresh vectors', () => {
      const extVec = d.vec3i(1, 2, 3);
      let getterCalls = 0;
      const freshSource = {
        get pos() {
          getterCalls++;
          return d.vec2i(getterCalls, getterCalls);
        },
      };

      const swizzleFn = () => {
        'use gpu';
        const { xy: a, xy: b } = extVec;
        let { yz: c, yz: e } = extVec;
        a.x = 10;
        c.x = 20;
        return a.x + b.x + c.x + e.x;
      };

      const getterFn = () => {
        'use gpu';
        const { pos: a, pos: b } = freshSource;
        let { pos: c, pos: e } = freshSource;
        a.x = 10;
        c.x = 20;
        return a.x + b.x + c.x + e.x;
      };

      expect(swizzleFn()).toBe(33);
      expect(tgpu.resolve([swizzleFn])).toMatchInlineSnapshot(`
        "fn swizzleFn() -> i32 {
          var a = vec2i(1, 2);
          let b = vec2i(1, 2);
          var c = vec2i(2, 3);
          let e = vec2i(2, 3);
          a.x = 10i;
          c.x = 20i;
          return (((a.x + b.x) + c.x) + e.x);
        }"
      `);

      expect(tgpu.resolve([getterFn])).toMatchInlineSnapshot(`
        "fn getterFn() -> i32 {
          var a = vec2i(1);
          let b = vec2i(2);
          var c = vec2i(3);
          let e = vec2i(4);
          a.x = 10i;
          c.x = 20i;
          return (((a.x + b.x) + c.x) + e.x);
        }"
      `);
      expect(getterCalls).toBe(4);
    });

    it('rejects $ when destructuring a non-ref side-effecting memory expression', () => {
      const Point = d.struct({ pos: d.vec2i, id: d.i32 });
      const points = tgpu.privateVar(d.arrayOf(Point, 2));
      const calls = tgpu.privateVar(d.u32);
      const nextIndex = () => {
        'use gpu';
        const index = calls.$;
        calls.$++;
        return index % 2;
      };

      const fn = () => {
        'use gpu';
        // @ts-expect-error -- testing runtime error for missing $ property on non-ref
        const { $: whole } = points.$[nextIndex()]!;
        return whole.id;
      };

      expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:fn
        - fn*:fn(): Property '$' not found on 'points.$[nextIndex()]']
      `);
    });
  });
});
