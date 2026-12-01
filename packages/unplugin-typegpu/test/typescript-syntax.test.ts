import { describe, expect, test } from 'vitest';
import { unpluginFactory } from '../src/core/factory.ts';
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

describe('overload signatures', () => {
  // Rolldown runs plugins before stripping types, so the signatures would redeclare the `let`
  // that the implementation turns into
  const transform = (code: string) =>
    unpluginFactory({ include: [/\.ts$/], autoNamingEnabled: false }, {
      framework: 'rolldown',
    } as never).transform.handler.call({ warn() {} } as never, code, 'file.ts')?.code;

  test('removes the signatures of a transformed function declaration', () => {
    const code = `
      /**
       * Doubles the input
       */
      export function double(t: d.v2f): d.v2f;
      export function double(t: d.v3f): d.v3f;
      export function double(t: d.vecBase): d.vecBase {
        'use gpu';
        return t * 2;
      }

      function half(t: number): number;
      function half(t: number) {
        'use gpu';
        return t / 2;
      }

      export function untouched(t: number): number;
      export function untouched(t: number) {
        return t;
      }
    `;

    const result = transform(code) ?? '';
    // Signatures end with `;` instead of a body
    expect(result).not.toMatch(/function (double|half)\([^)]*\): [\w.]+;/);
    expect(result).toMatch(/export function untouched\(t: number\): number;/);
    expect(result).toMatchInlineSnapshot(`
      "
            /**
             * Doubles the input
             */
            let half = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function half(t: number) {
              'use gpu';
              return __tsover_div(t, 2);
            }), {
          v: 2,
          name: "half",
          ast: {"params":[{"type":"i","name":"t"}],"body":[0,[[10,[1,"t","/",[5,"2"]]]]]},
          externals: {}
        }) && $.f)({}));

      export let double = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function double(t: d.vecBase): d.vecBase {
              'use gpu';
              return __tsover_mul(t, 2);
            }), {
          v: 2,
          name: "double",
          ast: {"params":[{"type":"i","name":"t"}],"body":[0,[[10,[1,"t","*",[5,"2"]]]]]},
          externals: {}
        }) && $.f)({}));


            
            

            
            

            export function untouched(t: number): number;
            export function untouched(t: number) {
              return t;
            }
          "
    `);
  });
});
