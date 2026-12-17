import type { TgpuComputeFn } from './core/function/tgpuComputeFn.ts';
import type { TgpuVertexFn } from './core/function/tgpuVertexFn.ts';
import type { TgpuFragmentFn } from './core/function/tgpuFragmentFn.ts';
import { generateModule } from './resolutionCtx.ts';
import { compileJs, type JsOptions } from './wgsir/js/compile.ts';

export type { JsOptions };

/**
 * Compile a trusted tgpu.fn or entry point for synchronous execution using new Function.
 * Entry points take an object of input fields and return an object (a single unnamed
 * result uses the key "value"). A discarded fragment returns undefined.
 * Private globals belong to this compiled instance.
 */
export function compileToJs<F extends (...args: never[]) => unknown>(
  fn: F,
  options?: JsOptions,
): (...args: Parameters<F>) => ReturnType<F>;
export function compileToJs(
  fn: TgpuFragmentFn,
  options?: JsOptions,
): (input: Record<string, unknown>) => Record<string, unknown> | undefined;
export function compileToJs(
  fn: TgpuComputeFn | TgpuVertexFn,
  options?: JsOptions,
): (input: Record<string, unknown>) => Record<string, unknown>;
export function compileToJs(fn: unknown, options?: JsOptions): unknown {
  const { module } = generateModule([fn], { languageKey: 'js' });
  const { names, functions } = compileJs(module, options);
  const root = module.roots[0];
  const name = root && names.get(root);
  if (!name || typeof functions[name] !== 'function') throw new Error('Expected a shader function');
  return functions[name];
}
