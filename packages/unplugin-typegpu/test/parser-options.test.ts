import type { UnpluginBuildContext, UnpluginContext } from 'unplugin';
import { describe, expect, it, vi } from 'vitest';
import { unpluginFactory } from '../src/core/factory.ts';
import { babelTransform, rollupTransform } from './transform.ts';

it('reports parse failures through the transform context', () => {
  const { transform } = unpluginFactory({}, { framework: 'rollup' });
  const warn = vi.fn();
  const context = { warn } as unknown as UnpluginBuildContext & UnpluginContext;

  expect(transform.handler.call(context, 'const shader =', '/shader.ts')).toBeUndefined();
  expect(warn).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(/^Failed to parse \/shader\.ts\. Cause: /),
  );
});

describe('[BABEL] parser options', () => {
  it('with no include option, import determines whether to run the plugin', () => {
    const codeWithImport = `\
      import { tgpu } from 'typegpu';
      
      const increment = tgpu.fn([])(() => {
        const x = 2+2;
      });
    `;

    expect(babelTransform(codeWithImport, { include: [/virtual:/] })).toMatchInlineSnapshot(`
      "import { tgpu } from 'typegpu';
      const increment = tgpu.fn([])(/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = () => {
        const x = 2 + 2;
      }, {
        v: 2,
        name: undefined,
        ast: {
          params: [],
          body: [0, [[13, "x", [1, [5, "2"], "+", [5, "2"]]]]]
        },
        externals: {}
      }) && $.f)({}));"
    `);

    const codeWithoutImport = `\
      const increment = tgpu.fn([])(() => {
        const x = 2+2;
      });
    `;

    expect(babelTransform(codeWithoutImport, { include: [/virtual:/] })).toMatchInlineSnapshot(`
      "const increment = tgpu.fn([])(() => {
        const x = 2 + 2;
      });"
    `);
  });
});

describe('[ROLLUP] tgpu alias gathering', async () => {
  it('with no include option, import determines whether to run the plugin', async () => {
    const codeWithImport = `\
      import { tgpu } from 'typegpu';
      
      const increment = tgpu.fn([])(() => {
      });

      console.log(increment);
  `;

    expect(await rollupTransform(codeWithImport, { include: [/virtual:/] })).toMatchInlineSnapshot(`
      "import { tgpu } from 'typegpu';

      const increment = tgpu.fn([])((/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (() => {
            }), {
          v: 2,
          name: undefined,
          ast: {"params":[],"body":[0,[]]},
          externals: {}
        }) && $.f)({})));

            console.log(increment);
      "
    `);

    const codeWithoutImport = `\
      const increment = tgpu.fn([])(() => {
        const x = 2+2;
      });

      console.log(increment);
    `;

    expect(await rollupTransform(codeWithoutImport, { include: [/virtual:/] }))
      .toMatchInlineSnapshot(`
      "const increment = tgpu.fn([])(() => {
            });

            console.log(increment);
      "
    `);
  });
});
