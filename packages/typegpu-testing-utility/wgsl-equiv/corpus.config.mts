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
      if (id.endsWith('/typegpu/src/tgpu.ts')) {
        code = source.replace(
          /export \{ resolve, resolveWithContext \} from (.*);/,
          `import { resolve, resolveWithContext } from $1;
           const capturedResolve = corpus.wrapResolve(resolve);
           const capturedContext = corpus.wrapResolve(resolveWithContext);
           export { capturedResolve as resolve, capturedContext as resolveWithContext };`,
        );
      } else if (id.endsWith('/typegpu/src/indexNamedExports.ts')) {
        code = source.replace(
          /export \{ link as unstable_link, linker as unstable_linker \} from (.*);/,
          `import { link, linker } from $1;
           export const unstable_link = corpus.wrapLink(link);
           export const unstable_linker = corpus.wrapLinker(linker);`,
        );
      } else if (id.endsWith('/typegpu-testing-utility/src/extendedIt.ts')) {
        code = source.replace("vi.fn(() => 'mockShaderModule')", 'vi.fn(corpus.shaderModule)');
      } else if (id.endsWith('/typegpu-gl/src/tgpuRootWebGL.ts')) {
        code = source.replace(
          'gl.shaderSource(shader, source);',
          `corpus.record(type === gl.VERTEX_SHADER ? 'vertex' : 'fragment', 'glsl', source);
           gl.shaderSource(shader, source);`,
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
      return {
        root,
        ...(config && { extends: config }),
        plugins: [instrument()],
        test:
          process.env.SHADER_CORPUS_CONTINUE === '1'
            ? { setupFiles: [resolve(import.meta.dirname, 'continue.ts')] }
            : {},
      };
    }),
  },
});
