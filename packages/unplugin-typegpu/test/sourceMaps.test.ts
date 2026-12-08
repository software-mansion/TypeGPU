import { describe, expect, test, vi } from 'vitest';
import * as t from '@babel/types';
import type { Plugin } from 'rollup';
import * as parser from '@babel/parser';
import traverse, { NodePath, type TraverseOptions } from '@babel/traverse';
import MagicString, { Bundle } from 'magic-string';
import { getBabelParserOptions, getLang } from 'ast-kit';
import { createUnplugin, type UnpluginFactory } from 'unplugin';
import {
  type BabelTestPlugin,
  babelTransform,
  rollupTransform,
  webpackTransform,
} from './transform.ts';
import { getEmbeddedTypegpuMetadata } from '../src/core/embeddedMetadata.ts';
import type { MetadatableFunction } from '../src/core/common.ts';
import { embedSourceMap } from 'tinyest';
import { transpileBabelFn } from 'tinyest-for-wgsl';

// Both plugins inject a `console.log()` in the first line.
const babelPlugin: BabelTestPlugin = {
  name: 'add-log',
  visitor: {
    Program(path) {
      const logCall = t.expressionStatement(
        t.callExpression(t.memberExpression(t.identifier('console'), t.identifier('log')), []),
      );

      path.unshiftContainer('body', [logCall]);
    },
  },
};

const unpluginFactory = (() => {
  return {
    name: 'add-log',
    transform: {
      handler(this, code: string, id: string) {
        const functionVisitor: TraverseOptions<{ magicString: MagicString }> = {
          Program(_, state) {
            state.magicString.prependLeft(0, 'console.log()\n');
          },
        };

        const ast = parser.parse(
          code,
          getBabelParserOptions(getLang(id), { sourceType: 'module' }),
        );

        const magicString = new MagicString(code);
        const state = { magicString };
        traverse(ast, functionVisitor, undefined, state);

        return {
          code: magicString.toString(),
          map: magicString.generateMap({
            source: id,
            includeContent: true,
            hires: 'boundary',
          }),
        };
      },
    },
  };
}) satisfies UnpluginFactory<undefined, false>;
const unpluginPlugin = createUnplugin(unpluginFactory);
const rollupPlugin = unpluginPlugin.rollup() as Plugin;
const webpackPlugin = unpluginPlugin.webpack();

function extractEmbeddedBody(transformed: string | null | undefined) {
  const ast = parser.parse(transformed ?? '', { sourceType: 'module', plugins: ['typescript'] });
  const bodies: unknown[] = [];

  function collect(path: NodePath<MetadatableFunction>) {
    const body = getEmbeddedTypegpuMetadata(path)?.function?.ast.body;
    if (body) {
      bodies.push(body);
    }
  }

  traverse(ast, {
    ArrowFunctionExpression: collect,
    FunctionExpression: collect,
    FunctionDeclaration: collect,
  });

  expect(bodies).toHaveLength(1);
  return bodies[0];
}

function countMapped(ast: string | null | undefined) {
  if (!ast) {
    return 0;
  }
  return ast.split('[-1,').length - 1;
}

function extractFilenames(res: string | null | undefined) {
  if (!res) {
    return res;
  }
  return res.split('\n').filter((res) => res.match(/filename/));
}

/**
 * @note For simplicity, assumes that the function contains the 'use gpu' directive.
 */
function findOriginalFunction(code: string) {
  const ast = parser.parse(code, { sourceType: 'module', plugins: ['typescript'] });
  const functions: MetadatableFunction[] = [];

  function collect({ node }: NodePath<MetadatableFunction>) {
    if (
      node.body.type === 'BlockStatement' &&
      node.body.directives.some((directive) => directive.value.value === 'use gpu')
    ) {
      functions.push(node);
    }
  }

  traverse(ast, {
    ArrowFunctionExpression: collect,
    FunctionExpression: collect,
    FunctionDeclaration: collect,
  });

  expect(functions).toHaveLength(1);
  return functions[0]!;
}

/**
 * Compares source map of code and the map already present in transformed.
 * This only makes sense if transformed includes changes from other plugins (in addition to unplugin-typegpu).
 */
function expectSourceMapsToMatch(code: string, transformed: string | null | undefined) {
  const reference = transpileBabelFn(findOriginalFunction(code), {
    verboseNodes: true,
    sourceMap: (n) => (n.loc ? [n.loc.start.line, n.loc.start.column] : undefined),
  });
  const referenceBody = embedSourceMap(reference.body, reference.sourceMap);
  const transformedBody = extractEmbeddedBody(transformed);

  expect(transformedBody).toStrictEqual(referenceBody);
}

describe('source maps', () => {
  describe('assigns source maps metadata', () => {
    const code = `\
      import { tgpu } from 'typegpu';

      const external = { n: 1 }

      export const fn = (argument) => {
        'use gpu';
        const variable = 3;
        return external.n + argument + variable;
      };`;

    test('[BABEL]', () => {
      const transformed = babelTransform(code, { unstable_sourceMaps: true });

      expect(countMapped(transformed)).toMatchInlineSnapshot(`10`);
      expect(transformed).toMatchInlineSnapshot(
        `
        "import { tgpu } from 'typegpu';
        const external = {
          n: 1
        };
        export const fn = /*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = argument => {
          'use gpu';

          const variable = 3;
          return __tsover_add(__tsover_add(external.n, argument), variable);
        }, {
          v: 2,
          name: "fn",
          ast: {
            params: ["argument"],
            body: [-1, 5, 38, [0, [[-1, 7, 8, [13, [-1, 7, 14, [9, "variable"]], [-1, 7, 25, [5, "3"]]]], [-1, 8, 8, [10, [-1, 8, 15, [1, [-1, 8, 15, [1, [-1, 8, 15, [9, "external.n"]], "+", [-1, 8, 28, [9, "argument"]]]], "+", [-1, 8, 39, [9, "variable"]]]]]]]]]
          },
          externals: {
            "external.n": () => external.n
          }
        }) && $.f)({});"
      `,
      );
    });

    test('[ROLLUP]', async () => {
      const transformed = await rollupTransform(code, { unstable_sourceMaps: true });

      expect(countMapped(transformed)).toMatchInlineSnapshot(`10`);
      expect(transformed).toMatchInlineSnapshot(
        `
        "import 'typegpu';

        const external = { n: 1 };

              const fn = (/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = ((argument) => {
                'use gpu';
                const variable = 3;
                return __tsover_add(__tsover_add(external.n, argument), variable);
              }), {
            v: 2,
            name: "fn",
<<<<<<< HEAD
            ast: {"params":["argument"],"body":[-1,5,38,[0,[[-1,7,8,[13,[-1,7,14,[9,"variable"]],[-1,7,25,[5,"3"]]]],[-1,8,8,[10,[-1,8,15,[1,[-1,8,15,[1,[-1,8,15,[9,"external.n"]],"+",[-1,8,28,[9,"argument"]]]],"+",[-1,8,39,[9,"variable"]]]]]]]]]},
            externals: {"external.n":() => external.n}
=======
            ast: {"params":[{"type":"i","name":"argument"}],"body":[-1,5,38,[0,[[-1,7,8,[13,[-1,7,14,[9,"variable"]],[-1,7,25,[5,"3"]]]],[-1,8,8,[10,[-1,8,15,[1,[-1,8,15,[1,[-1,8,15,[9,"external.n"]],"+",[-1,8,28,[9,"argument"]]]],"+",[-1,8,39,[9,"variable"]]]]]]]]]},
            externals: {"external.n":() => external.n},
            filename: "\\u0000virtual:code"
>>>>>>> origin/main
          }) && $.f)({}));

        export { fn };
        "
      `,
      );
    });
  });

  describe('assigns source maps for object expressions and bools', () => {
    const code = `\
      export const fn = () => {
        'use gpu';
        const a = 1;
        const b = true;
        const c = { p: 1, q: 1 };
      };`;

    test('[BABEL]', () => {
      const transformed = babelTransform(code, { unstable_sourceMaps: true });
      const body = extractEmbeddedBody(transformed);

      expect(countMapped(transformed)).toMatchInlineSnapshot(`12`);
      expect(JSON.stringify(body)).toMatchInlineSnapshot(
        `"[-1,1,30,[0,[[-1,3,8,[13,[-1,3,14,[9,"a"]],[-1,3,18,[5,"1"]]]],[-1,4,8,[13,[-1,4,14,[9,"b"]],[-1,4,18,[107,true]]]],[-1,5,8,[13,[-1,5,14,[9,"c"]],[-1,5,18,[104,{"p":[-1,5,23,[5,"1"]],"q":[-1,5,29,[5,"1"]]}]]]]]]]"`,
      );
    });

    test('[ROLLUP]', async () => {
      const transformed = await rollupTransform(code, { unstable_sourceMaps: true });
      const body = extractEmbeddedBody(transformed);

      expect(countMapped(transformed)).toMatchInlineSnapshot(`12`);
      expect(JSON.stringify(body)).toMatchInlineSnapshot(
        `"[-1,1,30,[0,[[-1,3,8,[13,[-1,3,14,[9,"a"]],[-1,3,18,[5,"1"]]]],[-1,4,8,[13,[-1,4,14,[9,"b"]],[-1,4,18,[107,true]]]],[-1,5,8,[13,[-1,5,14,[9,"c"]],[-1,5,18,[104,{"p":[-1,5,23,[5,"1"]],"q":[-1,5,29,[5,"1"]]}]]]]]]]"`,
      );
    });
  });

  describe('assigns source maps for object destructuring', () => {
    const code = `\
      export const fn = (x) => {
        'use gpu';
        const { a, b: renamed } = x;
        return a + renamed;
      };`;

    test('[BABEL]', () => {
      const transformed = babelTransform(code, { unstable_sourceMaps: true });
      const body = extractEmbeddedBody(transformed);

      expect(countMapped(transformed)).toMatchInlineSnapshot(`10`);
      expect(JSON.stringify(body)).toMatchInlineSnapshot(
        `"[-1,1,31,[0,[[-1,3,8,[13,[-1,3,14,[108,[["a",[-1,3,16,[9,"a"]]],["b",[-1,3,22,[9,"renamed"]]]]]],[-1,3,34,[9,"x"]]]],[-1,4,8,[10,[-1,4,15,[1,[-1,4,15,[9,"a"]],"+",[-1,4,19,[9,"renamed"]]]]]]]]]"`,
      );
    });

    test('[ROLLUP]', async () => {
      const transformed = await rollupTransform(code, { unstable_sourceMaps: true });
      const body = extractEmbeddedBody(transformed);

      expect(countMapped(transformed)).toMatchInlineSnapshot(`10`);
      expect(JSON.stringify(body)).toMatchInlineSnapshot(
        `"[-1,1,31,[0,[[-1,3,8,[13,[-1,3,14,[108,[["a",[-1,3,16,[9,"a"]]],["b",[-1,3,22,[9,"renamed"]]]]]],[-1,3,34,[9,"x"]]]],[-1,4,8,[10,[-1,4,15,[1,[-1,4,15,[9,"a"]],"+",[-1,4,19,[9,"renamed"]]]]]]]]]"`,
      );
    });
  });

  describe('assigns source maps for body-less functions', () => {
    const code = `\
      import { tgpu, d } from 'typegpu';

      export const fn = tgpu.fn([], d.u32)(() => 42)`;

    test('[BABEL]', () => {
      const transformed = babelTransform(code, { unstable_sourceMaps: true });
      const body = extractEmbeddedBody(transformed);

      expect(countMapped(transformed)).toMatchInlineSnapshot(`1`);
      expect(JSON.stringify(body)).toMatchInlineSnapshot(`"[0,[[10,[-1,3,49,[5,"42"]]]]]"`);
    });

    test('[ROLLUP]', async () => {
      const transformed = await rollupTransform(code, { unstable_sourceMaps: true });
      const body = extractEmbeddedBody(transformed);

      expect(countMapped(transformed)).toMatchInlineSnapshot(`1`);
      expect(JSON.stringify(body)).toMatchInlineSnapshot(`"[0,[[10,[-1,3,49,[5,"42"]]]]]"`);
    });
  });

  describe('multiple plugins', () => {
    const code = `\
      export const fn = () => {
        'use gpu';
        return 1;
      };`;

    describe('retains original source maps when run second', () => {
      test('[BABEL]', () => {
        const transformed = babelTransform(code, { unstable_sourceMaps: true }, [babelPlugin]);
        const body = extractEmbeddedBody(transformed);

        expect(transformed?.startsWith('console.log')).toBe(true);
        expect(countMapped(transformed)).toMatchInlineSnapshot(`3`);
        expect(JSON.stringify(body)).toMatchInlineSnapshot(
          `"[-1,1,30,[0,[[-1,3,8,[10,[-1,3,15,[5,"1"]]]]]]]"`,
        );
        expectSourceMapsToMatch(code, transformed);
      });

      test('[ROLLUP]', async () => {
        const transformed = await rollupTransform(code, { unstable_sourceMaps: true }, [
          rollupPlugin,
        ]);
        const body = extractEmbeddedBody(transformed);

        expect(transformed?.startsWith('console.log')).toBe(true);
        expect(countMapped(transformed)).toMatchInlineSnapshot(`3`);
        expect(JSON.stringify(body)).toMatchInlineSnapshot(
          `"[-1,1,30,[0,[[-1,3,8,[10,[-1,3,15,[5,"1"]]]]]]]"`,
        );
        expectSourceMapsToMatch(code, transformed);
      });
    });

    test('[WEBPACK] works and warns when plugin does not expose `getCombinedSourcemap`', async () => {
      // The warn is module-scoped, so we need to reset the module before testing it.
      vi.resetModules();
      const { webpackTransform } = await import('./transform.ts');
      using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const transformed = await webpackTransform(code, { unstable_sourceMaps: true });
      const body = extractEmbeddedBody(transformed);

      expect(countMapped(transformed)).toMatchInlineSnapshot(`3`);
      expect(JSON.stringify(body)).toMatchInlineSnapshot(
        `"[-1,1,30,[0,[[-1,3,8,[10,[-1,3,15,[5,"1"]]]]]]]"`,
      );

      expect(consoleWarnSpy).toHaveBeenCalledTimes(1);
      expect(consoleWarnSpy.mock.calls[0]).toMatchInlineSnapshot(`
        [
          "[unplugin-typegpu] The current bundler does not provide combined source maps (getCombinedSourcemap).
        If another plugin modifies the code, source maps may point to modified locations.",
        ]
      `);
    });

    test('[WEBPACK] falls back to node position when run second and plugin does not expose `getCombinedSourcemap`', async () => {
      const transformed = await webpackTransform(code, { unstable_sourceMaps: true }, [
        webpackPlugin,
      ]);
      const body = extractEmbeddedBody(transformed);

      expect(transformed).toContain('console.log');
      expect(countMapped(transformed)).toMatchInlineSnapshot(`3`);
      expect(JSON.stringify(body)).toMatchInlineSnapshot(
        `"[-1,2,30,[0,[[-1,4,8,[10,[-1,4,15,[5,"1"]]]]]]]"`,
      );
    });

    test('[WEBPACK] warns only once', async () => {
      vi.resetModules();
      const { webpackTransform } = await import('./transform.ts');
      using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      await webpackTransform(code, { unstable_sourceMaps: true }, [webpackPlugin]);
      await webpackTransform(code, { unstable_sourceMaps: true }, [webpackPlugin]);

      expect(consoleWarnSpy).toHaveBeenCalledTimes(1);
    });

    test('[WEBPACK] does not warn when source maps are disabled', async () => {
      vi.resetModules();
      const { webpackTransform } = await import('./transform.ts');
      using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      await webpackTransform(code, { unstable_sourceMaps: false }, [webpackPlugin]);

      expect(consoleWarnSpy).toHaveBeenCalledTimes(0);
    });

    test('[BABEL] retains original source maps when given `inputSourceMap`', () => {
      const magicString = new MagicString(code);
      magicString.prependLeft(0, 'console.log()\n');

      const transformed = babelTransform(
        magicString.toString(),
        { unstable_sourceMaps: true },
        [],
        [],
        {
          inputSourceMap: magicString.generateMap({ hires: 'boundary' }),
        },
      );
      const body = extractEmbeddedBody(transformed);

      expect(countMapped(transformed)).toMatchInlineSnapshot(`3`);
      expect(JSON.stringify(body)).toMatchInlineSnapshot(
        `"[-1,1,30,[0,[[-1,3,8,[10,[-1,3,15,[5,"1"]]]]]]]"`,
      );
      expectSourceMapsToMatch(code, transformed);
    });

    describe('retains original source maps when multiple plugins run before', () => {
      test('[BABEL]', () => {
        const transformed = babelTransform(
          code,
          { unstable_sourceMaps: true },
          [babelPlugin, babelPlugin, babelPlugin],
          [babelPlugin],
        );
        const body = extractEmbeddedBody(transformed);

        expect(transformed?.startsWith('console.log')).toBe(true);
        expect(countMapped(transformed)).toMatchInlineSnapshot(`3`);
        expect(JSON.stringify(body)).toMatchInlineSnapshot(
          `"[-1,1,30,[0,[[-1,3,8,[10,[-1,3,15,[5,"1"]]]]]]]"`,
        );
        expectSourceMapsToMatch(code, transformed);
      });

      test('[ROLLUP]', async () => {
        const transformed = await rollupTransform(
          code,
          { unstable_sourceMaps: true },
          [rollupPlugin, rollupPlugin, rollupPlugin],
          [rollupPlugin],
        );
        const body = extractEmbeddedBody(transformed);

        expect(transformed?.startsWith('console.log')).toBe(true);
        expect(countMapped(transformed)).toMatchInlineSnapshot(`3`);
        expect(JSON.stringify(body)).toMatchInlineSnapshot(
          `"[-1,1,30,[0,[[-1,3,8,[10,[-1,3,15,[5,"1"]]]]]]]"`,
        );
        expectSourceMapsToMatch(code, transformed);
      });
    });
  });

  describe('file name', () => {
    const code = `const fn = () => { 'use gpu'; return 1; }; console.log(fn)`;

    describe('is included when source maps are enabled', () => {
      test('[BABEL]', () => {
        const transformed = babelTransform(code, { unstable_sourceMaps: true }, [], [], {
          filename: 'test.ts',
        });
        expect(extractFilenames(transformed)).toMatchInlineSnapshot(`
          [
            "  filename: "/test.ts"",
          ]
        `);
      });

      test('[ROLLUP]', async () => {
        const transformed = await rollupTransform(code, { unstable_sourceMaps: true });
        expect(extractFilenames(transformed)).toMatchInlineSnapshot(`
          [
            "    filename: "\\u0000virtual:code"",
          ]
        `);
      });
    });

    describe('is omitted when source maps are disabled', () => {
      test('[BABEL]', () => {
        const transformed = babelTransform(code, { unstable_sourceMaps: false }, [], [], {
          filename: 'test.ts',
        });
        expect(transformed).not.toContain('filename:');
      });

      test('[ROLLUP]', async () => {
        const transformed = await rollupTransform(code, { unstable_sourceMaps: false });
        expect(transformed).not.toContain('filename:');
      });
    });

    describe('uses original file names instead of the merged one', () => {
      const bundle = new Bundle();
      bundle.addSource({
        filename: '/first.ts',
        content: new MagicString(
          `const first = () => { 'use gpu'; return 1; }; console.log(first);`,
        ),
      });
      bundle.addSource({
        filename: '/second.ts',
        content: new MagicString(
          `const second = () => { 'use gpu'; return 2; }; console.log(second);`,
        ),
      });
      const mergedCode = bundle.toString();
      const mergedMap = { ...bundle.generateMap(), sourcesContent: [] };

      test('[BABEL]', () => {
        const transformed = babelTransform(mergedCode, { unstable_sourceMaps: true }, [], [], {
          filename: 'merged.ts',
          inputSourceMap: mergedMap,
        });

        expect(extractFilenames(transformed)).toMatchInlineSnapshot(`
          [
            "  filename: "/first.ts"",
            "  filename: "/second.ts"",
          ]
        `);
      });

      test('[ROLLUP]', async () => {
        const mergedFilesPlugin: Plugin = {
          name: 'merged-files',
          load: {
            order: 'pre',
            handler: () => ({ code: mergedCode, map: mergedMap }),
          },
        };

        const transformed = await rollupTransform(mergedCode, { unstable_sourceMaps: true }, [
          mergedFilesPlugin,
        ]);

        expect(extractFilenames(transformed)).toMatchInlineSnapshot(`
          [
            "    filename: "/first.ts"",
            "    filename: "/second.ts"",
          ]
        `);
      });
    });
  });
});
