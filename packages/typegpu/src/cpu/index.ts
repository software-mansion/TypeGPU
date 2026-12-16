// NOTE: This is a barrel file, internal files should not import things from this file

// The CPU compilers live in their own entry point, since they bring in the WGSL parser and their
// respective targets. Bundles that import everything from 'typegpu' don't have to carry them.
export {
  compileToJs as unstable_compileToJs,
  type CompileToJsOptions,
} from '../core/compileToJs/tgpuCompileToJs.ts';
export {
  compileToWasm as unstable_compileToWasm,
  type CompileToWasmOptions,
} from '../core/compileToWasm/tgpuCompileToWasm.ts';
