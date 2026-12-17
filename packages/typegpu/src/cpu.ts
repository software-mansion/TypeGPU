import type { TgpuComputeFn } from './core/function/tgpuComputeFn.ts';
import type { TgpuVertexFn } from './core/function/tgpuVertexFn.ts';
import type { TgpuFragmentFn } from './core/function/tgpuFragmentFn.ts';
import { generateModule } from './resolutionCtx.ts';
import { compileJs, type JsOptions } from './wgsir/js/compile.ts';

export type { JsOptions };

/**
 * Compile a trusted tgpu.fn or entry point for synchronous execution using new Function.
 * Entry points take an object of input fields and return an object (a single unnamed
 * result uses the key "value"). Private globals belong to this compiled instance.
 */
export function compileToJs<F extends (...args: never[]) => unknown>(
  fn: F,
  options?: JsOptions,
): (...args: Parameters<F>) => ReturnType<F>;
export function compileToJs(
  fn: TgpuComputeFn | TgpuVertexFn | TgpuFragmentFn,
  options?: JsOptions,
): (input: Record<string, unknown>) => Record<string, unknown>;
export function compileToJs(fn: unknown, options?: JsOptions): unknown {
  const { module } = generateModule([fn], { languageKey: 'js' });
  const { names, functions } = compileJs(module, options);
  const name = names.get(module.roots[0]!);
  if (!name || typeof functions[name] !== 'function') throw new Error('Expected a shader function');
  return functions[name];
}
