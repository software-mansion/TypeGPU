import { brotliCompressSync, gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import {
  run,
  repeats,
  alias,
  define,
  checkInput,
  esbuild,
  esPlugin,
  rolldown,
  rdPlugin,
} from './common.mjs';

const entries = {
  resolve: `import tgpu from 'typegpu';
import * as d from 'typegpu/data';
import * as std from 'typegpu/std';
const Surface = d.struct({ normal: d.vec3f, color: d.vec3f });
const shade = tgpu.fn([Surface], d.vec4f)((surface) => {
  'use gpu';
  const n = std.normalize(surface.normal);
  const light = std.max(0, std.dot(n, d.vec3f(0, 0.6, 0.8)));
  return d.vec4f(std.mix(surface.color * 0.1, surface.color, light), 1);
});
export const wgsl = tgpu.resolve([shade]);`,
  // The same shader through a link, for what the linker costs when it is used
  link: `import tgpu, { unstable_link } from 'typegpu';
import * as d from 'typegpu/data';
import * as std from 'typegpu/std';
const Surface = d.struct({ normal: d.vec3f, color: d.vec3f });
const shade = tgpu.fn([Surface], d.vec4f)((surface) => {
  'use gpu';
  const n = std.normalize(surface.normal);
  const light = std.max(0, std.dot(n, d.vec3f(0, 0.6, 0.8)));
  return d.vec4f(std.mix(surface.color * 0.1, surface.color, light), 1);
});
export const wgsl = unstable_link([shade]).output([shade]).code;`,
  data: `import * as d from 'typegpu/data';
export const Particle = d.struct({ position: d.vec3f, velocity: d.vec3f, age: d.f32 });`,
  all: `export * from 'typegpu';
export * as d from 'typegpu/data';
export * as std from 'typegpu/std';`,
};
function size(bytes) {
  return {
    bytes: bytes.length,
    brotli: brotliCompressSync(bytes).length,
    gzip: gzipSync(bytes, { level: 9 }).length,
  };
}
function distribution() {
  const dir = 'packages/typegpu/dist';
  const files = readdirSync(dir, { recursive: true })
    .filter((f) => /\.[cm]?js$/.test(f))
    .sort();
  const totals = { files: files.length, bytes: 0, brotli: 0, gzip: 0 };
  for (const f of files) {
    const s = size(readFileSync(join(dir, f)));
    for (const k of Object.keys(s)) totals[k] += s[k];
  }
  return totals;
}
async function bundleEs(input) {
  const result = await esbuild.build({
    entryPoints: [input],
    alias,
    define,
    plugins: [esPlugin()],
    bundle: true,
    format: 'esm',
    minify: true,
    treeShaking: true,
    write: false,
    metafile: true,
  });
  Object.keys(result.metafile.inputs).forEach(checkInput);
  return result.outputFiles[0].contents;
}
async function bundleRd(input) {
  const build = await rolldown.rolldown({
    input,
    platform: 'browser',
    resolve: { alias },
    transform: { define },
    plugins: [
      rdPlugin(),
      {
        name: 'built-only',
        load(id) {
          checkInput(id);
          return null;
        },
      },
    ],
  });
  try {
    const { output } = await build.generate({ format: 'esm', minify: true });
    if (output.length !== 1 || output[0].imports.length) throw Error('Expected self-contained ESM');
    return Buffer.from(output[0].code);
  } finally {
    await build.close();
  }
}
await run('bundle', async (dir) => {
  const dist = distribution();
  const runs = [];
  for (let i = 0; i < repeats; i++) {
    const results = {};
    for (const [name, source] of Object.entries(entries)) {
      const input = join(dir, name + '.js');
      writeFileSync(input, source);
      let expected;
      for (const [tool, build] of Object.entries({ esbuild: bundleEs, rolldown: bundleRd })) {
        const bytes = await build(input);
        const out = join(dir, tool + '-' + name + '.mjs');
        writeFileSync(out, bytes);
        const check = execFileSync(
          process.execPath,
          [
            '--input-type=module',
            '-e',
            `
          import {pathToFileURL} from 'node:url';
          const mod = await import(pathToFileURL(process.argv[1]));
          const name = process.argv[2];
          if (name==='resolve' || name==='link') {
            if (!mod.wgsl?.includes('normalize(')) throw Error('Missing transformed shader');
            console.log(mod.wgsl);
          }
          if (name==='data' && !mod.Particle || name==='all' && !(mod.tgpu && mod.std && mod.d)) throw Error('Missing exports');
        `,
            out,
            name,
          ],
          { encoding: 'utf8' },
        );
        if (expected !== undefined && expected !== check)
          throw Error('Bundlers produced different WGSL');
        expected = check;
        (results[tool] ??= {})[name] = size(bytes);
      }
    }
    runs.push(results);
    console.log(i + 1, results);
  }
  return {
    dist,
    runs,
    identicalSizes: runs.every((r) => JSON.stringify(r) === JSON.stringify(runs[0])),
  };
});
