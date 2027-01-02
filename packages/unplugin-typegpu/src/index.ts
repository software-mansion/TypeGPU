import { createUnplugin, type UnpluginInstance } from 'unplugin';
import type { Options } from './core/common.ts';
import { unpluginFactory } from './core/factory.ts';

// `rspack`, `farm` and `unloader` types come from optional peer dependencies, which declaration
// emit can't resolve here. Annotating keeps them as references into `unplugin`.
type Instance = UnpluginInstance<Options | undefined, boolean>;

const typegpu = /*#__PURE__*/ createUnplugin(unpluginFactory);

export type { Options } from './core/common.ts';

export default typegpu;

export const vitePlugin = typegpu.vite;
export const rollupPlugin = typegpu.rollup;
export const rolldownPlugin = typegpu.rolldown;
export const webpackPlugin = typegpu.webpack;
export const rspackPlugin: Instance['rspack'] = typegpu.rspack;
export const esbuildPlugin = typegpu.esbuild;
export const farmPlugin: Instance['farm'] = typegpu.farm;
export const unloaderPlugin: Instance['unloader'] = typegpu.unloader;

export { default as babelPlugin } from './babel.ts';
export { default as bunPlugin } from './bun.ts';
export { default as rolldownBrowserPlugin } from './rolldown-browser.ts';
