import { describe, expect, test } from 'vitest';
import { babelTransform } from './transform.ts';

// NOTE: rollup plugins receive source code stripped of types

describe('as type', () => {
  test('babel', () => {
    const code = `
    const hello = (a: number, b: number | undefined) => {
      'use gpu';
      return a + (b as number);
    };
  `;

    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "const hello = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (a: number, b: number | undefined) => {
        'use gpu';

        return __tsover_add(a, b as number);
      }, {
        v: 2,
        name: "hello",
        ast: {
          params: [{
            type: "i",
            name: "a"
          }, {
            type: "i",
            name: "b"
          }],
          body: [0, [[10, [1, "a", "+", "b"]]]]
        },
        externals: {}
      }) && $.f)({});"
    `);
  });
});

describe('overloaded function statement', () => {
  test('babel', () => {
    const code = `
    console.log(double(2));

    export function double(a: number): number;
    export function double(a: number) {
      'use gpu';
      return a * 2;
    }
  `;

    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "var _double_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(double, {
        v: 2,
        name: "double",
        ast: {
          params: [{
            type: "i",
            name: "a"
          }],
          body: [0, [[10, [1, "a", "*", [5, "2"]]]]]
        },
        externals: {}
      }))();
      console.log(double(2));
      export function double(a: number): number;
      export function double(a: number) {
        'use gpu';

        if (_double_meta === null) throw 0;
        return __tsover_mul(a, 2);
      }"
    `);
  });
});

describe('function statement inside a namespace', () => {
  test('babel', () => {
    const code = `
    namespace Shaders {
      console.log(double(2));

      export function double(a: number) {
        'use gpu';
        return a * 2;
      }
    }
  `;

    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "namespace Shaders {
        var _double_meta = /*#__PURE__*/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(double, {
          v: 2,
          name: "double",
          ast: {
            params: [{
              type: "i",
              name: "a"
            }],
            body: [0, [[10, [1, "a", "*", [5, "2"]]]]]
          },
          externals: {}
        }))();
        console.log(double(2));
        export function double(a: number) {
          'use gpu';

          if (_double_meta === null) throw 0;
          return __tsover_mul(a, 2);
        }
      }"
    `);
  });
});
