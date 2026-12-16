import { instantiateWasm } from '../../wgsir/flattenWasm.ts';
import { compileCpu, type CpuOptions } from '../compileCpu/compileCpu.ts';
import type { AnyFn, InferImplSchema } from '../function/fnTypes.ts';
import type { TgpuFn } from '../function/tgpuFn.ts';

export interface CompileToWasmOptions extends CpuOptions {
  /** Use WebAssembly SIMD for vec4f and mat4x4f operations. Requires SIMD support.
   * @default false
   */
  simd?: boolean;
}

/**
 * **NOTE: This is an unstable API and may change in the future.**
 *
 * Compiles a typed TypeGPU function into a synchronous WebAssembly-backed function.
 * Arithmetic uses native f32 and wrapping integers. Like unstable_compileToJs, this supports
 * WGSL bodies, slots and private variables (persistent per compilation), and rejects GPU
 * resources and GPU-only operations. Vectors and matrices default to TypeGPU instances.
 * The Wasm target widens f16 arithmetic and scalar parameters and results to f32.
 * TypeGPU half vectors round their components back to f16 on return.
 *
 * Compile once and reuse the result. Compilation generates JS for the argument and result
 * conversions. Some browsers limit synchronous WebAssembly compilation on the main thread.
 * For large modules compile and run the function in a worker.
 *
 * @example
 * const swap = tgpu.fn([d.vec2f], d.vec2f)((v) => v.yx);
 * const compiled = unstable_compileToWasm(swap);
 * compiled(d.vec2f(1, 2)); // vec2f(2, 1)
 */
export function compileToWasm<ImplSchema extends AnyFn>(
  fn: TgpuFn<ImplSchema>,
  options?: CompileToWasmOptions & { vectors?: 'typegpu' },
): InferImplSchema<ImplSchema>;
export function compileToWasm(
  fn: TgpuFn,
  options: CompileToWasmOptions & { vectors: 'arrays' },
): (...args: unknown[]) => unknown;
export function compileToWasm(fn: TgpuFn, options: CompileToWasmOptions = {}): AnyFn {
  return compileCpu(fn, 'compileToWasm', options, (module, root, boundary) =>
    instantiateWasm(module, { simd: options.simd ?? false, boundary }).get(root),
  );
}
