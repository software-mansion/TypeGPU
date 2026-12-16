import { compileJs } from '../../wgsir/flattenJs.ts';
import { compileCpu, type CpuOptions } from '../compileCpu/compileCpu.ts';
import type { AnyFn, InferImplSchema } from '../function/fnTypes.ts';
import type { TgpuFn } from '../function/tgpuFn.ts';

export interface CompileToJsOptions extends CpuOptions {
  /**
   * Rounds the result of every `f32` operation to 32 bits, the way the GPU computes.
   * With `false`, `f32` arithmetic runs on JS doubles (faster, but results can differ from
   * the GPU's in the last bits). Integer arithmetic always wraps like it does in WGSL.
   * @default true
   */
  exactF32?: boolean;
}

/**
 * **NOTE: This is an unstable API and may change in the future.**
 *
 * Compiles a TypeGPU function into a plain JS function, with the semantics of WGSL: `f32`
 * arithmetic rounds to 32 bits, integers wrap, `i32` and `u32` division truncates, and so on.
 * The result has the same call signature as the TypeGPU function, but unlike calling the
 * TypeGPU function directly, it doesn't allocate a vector for every intermediate result.
 *
 * Functions implemented in WGSL, functions they call, constants, slots and private variables are
 * all supported. Textures, samplers, derivatives, barriers, atomics and buffers aren't, and
 * functions using them are rejected with an error that names them.
 *
 * Private variables keep their values between calls of the same compiled function.
 *
 * @example
 * const lerp = tgpu.fn([d.vec3f, d.vec3f, d.f32], d.vec3f)((a, b, t) => std.mix(a, b, t));
 * const lerpJs = unstable_compileToJs(lerp);
 * lerpJs(d.vec3f(0), d.vec3f(2), 0.5); // vec3f(1, 1, 1)
 */
export function compileToJs<ImplSchema extends AnyFn>(
  fn: TgpuFn<ImplSchema>,
  options?: CompileToJsOptions & { vectors?: 'typegpu' },
): InferImplSchema<ImplSchema>;
export function compileToJs(
  fn: TgpuFn,
  options: CompileToJsOptions & { vectors: 'arrays' },
): (...args: unknown[]) => unknown;
export function compileToJs(fn: TgpuFn, options: CompileToJsOptions = {}) {
  return compileCpu(fn, 'compileToJs', options, (module, root, boundary) =>
    compileJs(module, { exactF32: options.exactF32 ?? true, boundary }).get(root),
  );
}
