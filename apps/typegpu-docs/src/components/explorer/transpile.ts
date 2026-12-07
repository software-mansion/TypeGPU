/** Formats that naga can produce from WGSL, in the order they're offered. */
export const transpileFormats = [
  { id: 'hlsl', label: 'HLSL' },
  { id: 'metal', label: 'Metal' },
  { id: 'spirv-asm', label: 'SPIR-V' },
  { id: 'glsl', label: 'GLSL (naga)' },
] as const;

export type TranspileFormat = (typeof transpileFormats)[number]['id'];

let transpiler: Promise<typeof import('wgsl-wasm-transpiler-bundler')> | undefined;

function loadTranspiler() {
  transpiler ??= import('wgsl-wasm-transpiler-bundler').then((module) => {
    module.init();
    return module;
  });
  return transpiler;
}

/** Compiles WGSL into another shading language. Loads the wasm module on first use. */
export async function transpileWgsl(wgsl: string, format: TranspileFormat): Promise<string> {
  const { compileShader } = await loadTranspiler();
  try {
    return compileShader(wgsl, format);
  } catch (error) {
    // wasm-bindgen throws plain strings.
    throw new Error(error instanceof Error ? error.message : String(error), { cause: error });
  }
}
