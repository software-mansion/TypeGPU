import { describe, expect, test } from 'vitest';
import { babelTransform, rolldownTransform } from './transform.ts';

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
  test('are removed for transformed function declarations', async () => {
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
        return half(t);
      }
    `;

    expect(await rolldownTransform(code)).toMatchInlineSnapshot(`
      "//#region code.ts
      let half = /*#__PURE__*/ (($) => (globalThis.__TYPEGPU_META__ ??= /* @__PURE__ */ new WeakMap()).set($.f = (function half(t) {
      	"use gpu";
      	return __tsover_div(t, 2);
      }), {
      	v: 2,
      	name: "half",
      	ast: {
      		"params": [{
      			"type": "i",
      			"name": "t"
      		}],
      		"body": [0, [[10, [
      			1,
      			"t",
      			"/",
      			[5, "2"]
      		]]]]
      	},
      	externals: {}
      }) && $.f)({});
      /**
      * Doubles the input
      */
      let double = /*#__PURE__*/ (($) => (globalThis.__TYPEGPU_META__ ??= /* @__PURE__ */ new WeakMap()).set($.f = (function double(t) {
      	"use gpu";
      	return __tsover_mul(t, 2);
      }), {
      	v: 2,
      	name: "double",
      	ast: {
      		"params": [{
      			"type": "i",
      			"name": "t"
      		}],
      		"body": [0, [[10, [
      			1,
      			"t",
      			"*",
      			[5, "2"]
      		]]]]
      	},
      	externals: {}
      }) && $.f)({});
      function untouched(t) {
      	return half(t);
      }
      //#endregion
      export { double, untouched };
      "
    `);
  });

  test('carry their docs over to the hoisted declaration', async () => {
    const code = `
      const scale = 2;

      /**
       * Scales a 2D vector
       */
      export function scaled(t: d.v2f): d.v2f;
      /**
       * Scales a 3D vector
       */
      export function scaled(t: d.v3f): d.v3f;
      // Implementation
      export function scaled(t: d.vecBase): d.vecBase {
        'use gpu';
        return t * scale;
      }

      /** Not a doc of \`scaled\` */
      console.log(scaled);
    `;

    expect(await rolldownTransform(code)).toMatchInlineSnapshot(`
      "//#region code.ts
      /**
      * Scales a 2D vector
      */
      /**
      * Scales a 3D vector
      */
      let scaled = /*#__PURE__*/ (($) => (globalThis.__TYPEGPU_META__ ??= /* @__PURE__ */ new WeakMap()).set($.f = (function scaled(t) {
      	"use gpu";
      	return __tsover_mul(t, scale);
      }), {
      	v: 2,
      	name: "scaled",
      	ast: {
      		"params": [{
      			"type": "i",
      			"name": "t"
      		}],
      		"body": [0, [[10, [
      			1,
      			"t",
      			"*",
      			"scale"
      		]]]]
      	},
      	externals: { "scale": () => scale }
      }) && $.f)({});
      const scale = 2;
      /** Not a doc of \`scaled\` */
      console.log(scaled);
      //#endregion
      export { scaled };
      "
    `);
  });

  test('of other functions are left untouched by rolldown', async () => {
    const code = `
      function half(t: number): number;
      function half(t: number) {
        'use gpu';
        return t / 2;
      }

      export function untouched(t: number): number;
      export function untouched(t: number) {
        return half(t);
      }
    `;

    // Capturing the output of the plugin, before rolldown strips the types
    let transformed = '';
    await rolldownTransform(
      code,
      undefined,
      [],
      [
        {
          name: 'capture',
          transform(code, id) {
            if (id === 'code.ts') {
              transformed = code;
            }
          },
        },
      ],
    );

    expect(transformed).toMatchInlineSnapshot(`
      "
            let half = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function half(t: number) {
              'use gpu';
              return __tsover_div(t, 2);
            }), {
          v: 2,
          name: "half",
          ast: {"params":[{"type":"i","name":"t"}],"body":[0,[[10,[1,"t","/",[5,"2"]]]]]},
          externals: {}
        }) && $.f)({}));


            

            export function untouched(t: number): number;
            export function untouched(t: number) {
              return half(t);
            }
          "
    `);
  });

  test('are removed by the babel plugin', () => {
    const code = `
      /**
       * Doubles the input
       */
      export function double(t: d.v2f): d.v2f;
      // Implementation
      export function double(t: d.vecBase): d.vecBase {
        'use gpu';
        return t * 2;
      }

      export function untouched(t: number): number;
      export function untouched(t: number) {
        return double(t);
      }
    `;

    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "/**
       * Doubles the input
       */
      // Implementation
      let double = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function double(t: d.vecBase) {
        'use gpu';

        return __tsover_mul(t, 2);
      }, {
        v: 2,
        name: "double",
        ast: {
          params: [{
            type: "i",
            name: "t"
          }],
          body: [0, [[10, [1, "t", "*", [5, "2"]]]]]
        },
        externals: {}
      }) && $.f)({});
      export { double };
      export function untouched(t: number): number;
      export function untouched(t: number) {
        return double(t);
      }"
    `);
  });
});
