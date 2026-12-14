// Check real workspace shaders without editing them or depending on generated fixtures.
import { conversionCases } from './conversions.mjs';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';

const dir = 'target/corpus';
mkdirSync(dir, { recursive: true });
const files = ['2d', '3d', 'jumpFlood'];
for (const name of files) {
  copyFileSync(`../typegpu-sdf/src/${name}.ts`, `${dir}/${name}.tgpu`);
}
writeFileSync(`${dir}/conversions.tgpu`, conversionCases());
writeFileSync(
  `${dir}/tsconfig.json`,
  JSON.stringify({
    extends: '../../example/tsconfig.json',
    contentMappers: [{ package: '../..' }],
    include: [...files.map((name) => `${name}.tgpu`), 'conversions.tgpu'],
  }),
);
execFileSync(process.execPath, ['node_modules/ts-native/bin/tsc', '--runExternalCode', '-p', dir], {
  stdio: 'inherit',
});
