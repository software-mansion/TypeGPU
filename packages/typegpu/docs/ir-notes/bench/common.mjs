import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const {
  positionals,
  values: { label },
} = parseArgs({
  allowPositionals: true,
  options: { label: { type: 'string' } },
});
if (positionals.length !== 1 || !label || !/^[\w.-]+$/.test(label)) {
  throw Error('Usage: node <script> <repo-root> --label <name>');
}
export const root = resolve(positionals[0]);
process.chdir(root);
export const here = import.meta.dirname;
export const bun = join(root, 'node_modules/.bin/bun');
const app = createRequire(join(root, 'apps/treeshake-test/package.json'));
const tsdown = createRequire(app.resolve('tsdown'));
export const esbuild = app('esbuild');
export const rolldown = await import(tsdown.resolve('rolldown'));
export const esPlugin = (await import(app.resolve('unplugin-typegpu/esbuild'))).default;
export const rdPlugin = (await import(app.resolve('unplugin-typegpu/rolldown'))).default;
export const alias = {
  'typegpu/data': join(root, 'packages/typegpu/dist/data/index.js'),
  'typegpu/std': join(root, 'packages/typegpu/dist/std/index.js'),
  typegpu: join(root, 'packages/typegpu/dist/index.js'),
  tinyest: join(root, 'packages/tinyest/dist/index.js'),
};
export const define = { 'process.env.NODE_ENV': '"production"' };
export const repeats = 3;
export function checkInput(file) {
  const relative = file.replace(root + '/', '');
  if (/^packages\/[^/]+\/(?!dist\/|node_modules\/)/.test(relative)) {
    throw Error('Unexpected workspace source: ' + file);
  }
}
const read = (file, ...args) => execFileSync(file, args, { encoding: 'utf8' }).trim();
export async function run(kind, measure) {
  const meta = {
    label,
    commit: read('git', 'rev-parse', 'HEAD'),
    changes: read('git', 'status', '--porcelain'),
    started: new Date().toISOString(),
    cpu: os.cpus()[0].model,
    cores: os.cpus().length,
    ram: os.totalmem(),
    os: os.platform() === 'darwin' ? 'macOS ' + read('sw_vers', '-productVersion') : os.version(),
    arch: os.arch(),
    node: process.version,
    bun: read(bun, '--version'),
    pnpm: read('pnpm', '-v'),
    esbuild: esbuild.version,
    rolldown: rolldown.VERSION,
    typegpu: app('typegpu/package.json').version,
    plugin: app('unplugin-typegpu/package.json').version,
  };
  execFileSync('pnpm', ['run', '--filter', 'tinyest', '--filter', 'typegpu', 'build'], {
    stdio: 'inherit',
  });
  const dir = mkdtempSync(join(here, 'work-'));
  try {
    const results = await measure(dir);
    mkdirSync(join(here, 'results'), { recursive: true });
    const path = join(here, 'results', kind + '-' + label + '.json');
    writeFileSync(path, JSON.stringify({ meta, repeats, ...results }, null, 2) + '\n');
    console.log(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
