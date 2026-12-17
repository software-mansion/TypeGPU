import { existsSync, globSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vitest/config';

const out = process.env.SHADER_CORPUS;
if (!out || (existsSync(out) && readdirSync(out).length)) {
  throw new Error('Set SHADER_CORPUS to an empty output directory');
}
mkdirSync(out, { recursive: true });
process.env.SHADER_CORPUS = resolve(out);

function instrument(): Plugin {
  return {
    name: 'shader-corpus',
    enforce: 'pre',
    transform(source, id) {
      let code = source;
      if (id.endsWith('/core/resolve/tgpuResolve.ts')) {
        const signature = 'export function resolveWithContext(';
        const start = source.lastIndexOf(signature);
        if (start >= 0) {
          code =
            source.slice(0, start) +
            `
            export function resolveWithContext(...args) {
              const result = originalResolve(...args);
              corpus.resolved(result.code, ...args);
              return result;
            }
            function originalResolve(` +
            source.slice(start + signature.length);
        }
      } else if (id.endsWith('/typegpu-testing-utility/src/extendedIt.ts')) {
        code = source.replace("vi.fn(() => 'mockShaderModule')", 'vi.fn(corpus.shaderModule)');
      } else if (/\/core\/pipeline\/(compute|render)Pipeline\.ts$/.test(id)) {
        const root = id.endsWith('computePipeline.ts') ? 'this.root' : 'root';
        code = source.replace(
          'device.createShaderModule({',
          `corpus.createModule(device, ${root}, enableExtensions, {`,
        );
      } else if (id.endsWith('/typegpu-gl/src/tgpuRootWebGL.ts')) {
        code = source.replace(
          'gl.shaderSource(shader, source);',
          `corpus.record(type === gl.VERTEX_SHADER ? 'vertex' : 'fragment', 'glsl', source);
           gl.shaderSource(shader, source);`,
        );
      } else if (id.endsWith('/typegpu-gl/src/glslGenerator.ts')) {
        code = source.replace(
          'this.#shaderStageToEmit = shaderStageToEmit;',
          'corpus.stages.set(this, shaderStageToEmit); this.#shaderStageToEmit = shaderStageToEmit;',
        );
      } else {
        return;
      }
      if (code === source) throw new Error(`Stale corpus instrument in ${id}`);
      return `import * as corpus from '${import.meta.dirname}/capture.ts';\n${code}`;
    },
  };
}

export default defineConfig({
  test: {
    projects: globSync(['packages/*/package.json', 'apps/*/package.json']).map((manifest) => {
      const root = dirname(manifest);
      const config = globSync(`${root}/vitest.config.{ts,mts}`)[0];
      return { root, ...(config && { extends: config }), plugins: [instrument()] };
    }),
  },
});
