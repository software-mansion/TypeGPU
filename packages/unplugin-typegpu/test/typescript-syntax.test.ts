import { describe, expect, test } from 'vitest';
import { babelTransform, rolldownTransform } from './transform.ts';

// NOTE: rollup plugins receive source code stripped of types

/** The output of the plugin in rolldown, before rolldown strips the types */
async function rolldownPluginOutput(code: string) {
  let output = '';
  await rolldownTransform(
    code,
    undefined,
    [],
    [
      {
        name: 'capture',
        transform(code, id) {
          if (id === 'code.ts') {
            output = code;
          }
        },
      },
    ],
  );
  return output;
}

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
      /**
      * Doubles the input
      */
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

  test('are kept for functions without "use gpu"', async () => {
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

    expect(await rolldownPluginOutput(code)).toMatchInlineSnapshot(`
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

  test('are removed in nested blocks', async () => {
    const code = `
      if (enabled) {
        const scale = 2;

        /** Scales the input */
        function scaled(t: number): number;
        function scaled(t: number) {
          'use gpu';
          return t * scale;
        }
      }
    `;

    expect(await rolldownPluginOutput(code)).toMatchInlineSnapshot(`
      "
            if (enabled) {
              /** Scales the input */
      let scaled = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function scaled(t: number) {
                'use gpu';
                return __tsover_mul(t, scale);
              }), {
          v: 2,
          name: "scaled",
          ast: {"params":[{"type":"i","name":"t"}],"body":[0,[[10,[1,"t","*","scale"]]]]},
          externals: {"scale":() => scale}
        }) && $.f)({}));

      const scale = 2;

              
              
              
            }
          "
    `);
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "if (enabled) {
        /** Scales the input */
        let scaled = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function scaled(t: number) {
          'use gpu';

          return __tsover_mul(t, scale);
        }, {
          v: 2,
          name: "scaled",
          ast: {
            params: [{
              type: "i",
              name: "t"
            }],
            body: [0, [[10, [1, "t", "*", "scale"]]]]
          },
          externals: {
            "scale": () => scale
          }
        }) && $.f)({});
        const scale = 2;
      }"
    `);
  });

  test('are removed for default exports', async () => {
    const code = `
      const scale = 2;

      /** Scales the input */
      export default function scaled(t: d.v2f): d.v2f;
      export default function scaled(t: d.vecBase): d.vecBase {
        'use gpu';
        return t * scale;
      }
    `;

    expect(await rolldownPluginOutput(code)).toMatchInlineSnapshot(`
      "
            /** Scales the input */
      let scaled = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function scaled(t: d.vecBase): d.vecBase {
              'use gpu';
              return __tsover_mul(t, scale);
            }), {
          v: 2,
          name: "scaled",
          ast: {"params":[{"type":"i","name":"t"}],"body":[0,[[10,[1,"t","*","scale"]]]]},
          externals: {"scale":() => scale}
        }) && $.f)({}));

      export { scaled as default };

      const scale = 2;

            
            
            
          "
    `);
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "/** Scales the input */
      let scaled = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function scaled(t: d.vecBase) {
        'use gpu';

        return __tsover_mul(t, scale);
      }, {
        v: 2,
        name: "scaled",
        ast: {
          params: [{
            type: "i",
            name: "t"
          }],
          body: [0, [[10, [1, "t", "*", "scale"]]]]
        },
        externals: {
          "scale": () => scale
        }
      }) && $.f)({});
      const scale = 2;
      export { scaled as default };"
    `);
  });

  test('leave a comment trailing the previous statement in place', async () => {
    const code = `
      const scale = 2; // Not a doc of \`scaled\`
      function scaled(t: number): number;
      function scaled(t: number) {
        'use gpu';
        return t * scale;
      }
    `;

    expect(await rolldownPluginOutput(code)).toMatchInlineSnapshot(`
      "
            let scaled = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function scaled(t: number) {
              'use gpu';
              return __tsover_mul(t, scale);
            }), {
          v: 2,
          name: "scaled",
          ast: {"params":[{"type":"i","name":"t"}],"body":[0,[[10,[1,"t","*","scale"]]]]},
          externals: {"scale":() => scale}
        }) && $.f)({}));

      const scale = 2; // Not a doc of \`scaled\`
            
            
          "
    `);
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "let scaled = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function scaled(t: number) {
        'use gpu';

        return __tsover_mul(t, scale);
      }, {
        v: 2,
        name: "scaled",
        ast: {
          params: [{
            type: "i",
            name: "t"
          }],
          body: [0, [[10, [1, "t", "*", "scale"]]]]
        },
        externals: {
          "scale": () => scale
        }
      }) && $.f)({});
      const scale = 2; // Not a doc of \`scaled\`"
    `);
  });
});

describe('hoisted declarations', () => {
  test('go below the comments of the first statement, as they may be a header', async () => {
    const code = `// @ts-nocheck

      /** Docs of \`first\` */
      export function first(t: number) {
        'use gpu';
        return t;
      }

      /** Docs of \`second\` */
      export function second(t: number) {
        'use gpu';
        return t;
      }
    `;

    expect(await rolldownPluginOutput(code)).toMatchInlineSnapshot(`
      "// @ts-nocheck

            /** Docs of \`first\` */
            /** Docs of \`second\` */
      export let second = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function second(t: number) {
              'use gpu';
              return t;
            }), {
          v: 2,
          name: "second",
          ast: {"params":[{"type":"i","name":"t"}],"body":[0,[[10,"t"]]]},
          externals: {}
        }) && $.f)({}));

      export let first = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function first(t: number) {
              'use gpu';
              return t;
            }), {
          v: 2,
          name: "first",
          ast: {"params":[{"type":"i","name":"t"}],"body":[0,[[10,"t"]]]},
          externals: {}
        }) && $.f)({}));



            
            
          "
    `);
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "// @ts-nocheck
      /** Docs of \`first\` */
      /** Docs of \`second\` */
      let second = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function second(t: number) {
        'use gpu';

        return t;
      }, {
        v: 2,
        name: "second",
        ast: {
          params: [{
            type: "i",
            name: "t"
          }],
          body: [0, [[10, "t"]]]
        },
        externals: {}
      }) && $.f)({});
      let first = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function first(t: number) {
        'use gpu';

        return t;
      }, {
        v: 2,
        name: "first",
        ast: {
          params: [{
            type: "i",
            name: "t"
          }],
          body: [0, [[10, "t"]]]
        },
        externals: {}
      }) && $.f)({});
      export { first };
      export { second };"
    `);
  });

  test('go below pragmas, so that tools still read them', async () => {
    const code = `/** @jsxImportSource preact */
      const scale = 2;

      function scaled(t: number) {
        'use gpu';
        return t * scale;
      }

      export const app = <div>{scaled(2)}</div>;
    `;

    expect(await rolldownTransform(code, undefined, [], [], 'code.tsx')).toMatchInlineSnapshot(`
      "import { jsx } from "preact/jsx-runtime";
      //#region code.tsx
      /** @jsxImportSource preact */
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
      const app = /* @__PURE__ */ jsx("div", { children: scaled(2) });
      //#endregion
      export { app };
      "
    `);
  });

  test('keep a section comment with the function it precedes', async () => {
    const code = `
      const scale = 2;

      // ---- Section A ----

      /** Docs of \`first\` */
      function first(t: number) {
        'use gpu';
        return t * scale;
      }

      /** Docs of \`second\` */
      function second(t: number) {
        'use gpu';
        return t * scale;
      }
    `;

    expect(await rolldownPluginOutput(code)).toMatchInlineSnapshot(`
      "
            /** Docs of \`second\` */
      let second = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function second(t: number) {
              'use gpu';
              return __tsover_mul(t, scale);
            }), {
          v: 2,
          name: "second",
          ast: {"params":[{"type":"i","name":"t"}],"body":[0,[[10,[1,"t","*","scale"]]]]},
          externals: {"scale":() => scale}
        }) && $.f)({}));

      // ---- Section A ----
      /** Docs of \`first\` */
      let first = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function first(t: number) {
              'use gpu';
              return __tsover_mul(t, scale);
            }), {
          v: 2,
          name: "first",
          ast: {"params":[{"type":"i","name":"t"}],"body":[0,[[10,[1,"t","*","scale"]]]]},
          externals: {"scale":() => scale}
        }) && $.f)({}));

      const scale = 2;

            

            
            

            
            
          "
    `);
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "/** Docs of \`second\` */
      let second = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function second(t: number) {
        'use gpu';

        return __tsover_mul(t, scale);
      }, {
        v: 2,
        name: "second",
        ast: {
          params: [{
            type: "i",
            name: "t"
          }],
          body: [0, [[10, [1, "t", "*", "scale"]]]]
        },
        externals: {
          "scale": () => scale
        }
      }) && $.f)({});
      // ---- Section A ----
      /** Docs of \`first\` */
      let first = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function first(t: number) {
        'use gpu';

        return __tsover_mul(t, scale);
      }, {
        v: 2,
        name: "first",
        ast: {
          params: [{
            type: "i",
            name: "t"
          }],
          body: [0, [[10, [1, "t", "*", "scale"]]]]
        },
        externals: {
          "scale": () => scale
        }
      }) && $.f)({});
      const scale = 2;"
    `);
  });

  test('go to the top of a namespace', async () => {
    const code = `
      namespace N {
        console.log(f());

        export function f() {
          'use gpu';
          return 1;
        }
      }
    `;

    expect(await rolldownPluginOutput(code)).toMatchInlineSnapshot(`
      "
            namespace N {
              export let f = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (function f() {
                'use gpu';
                return 1;
              }), {
          v: 2,
          name: "f",
          ast: {"params":[],"body":[0,[[10,[5,"1"]]]]},
          externals: {}
        }) && $.f)({}));

      console.log(f());

              
            }
          "
    `);
    expect(babelTransform(code)).toMatchInlineSnapshot(`
      "namespace N {
        let f = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = function f() {
          'use gpu';

          return 1;
        }, {
          v: 2,
          name: "f",
          ast: {
            params: [],
            body: [0, [[10, [5, "1"]]]]
          },
          externals: {}
        }) && $.f)({});
        console.log(f());
        export { f };
      }"
    `);
  });
});
