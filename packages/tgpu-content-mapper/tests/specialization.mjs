// Feed the original source through TypeGPU's ordinary build transform. This
// path deliberately never sees the mapper or its virtual TypeScript.
import { createJiti } from 'jiti';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

export function resolvedBindings() {
  const load = createJiti(import.meta.url, { tryNative: false, fsCache: false });
  const { tgpu, d } = load('typegpu');
  const { unpluginFactory } = load('../../unplugin-typegpu/src/core/factory.ts');
  const plugin = unpluginFactory({}, { framework: 'unloader' });
  mkdirSync('target/resolve', { recursive: true });
  for (const name of ['flow', 'polymorphic', 'compose']) {
    const code = readFileSync(`example/${name}.tgpu`, 'utf8').replaceAll(".tgpu'", ".ts'");
    const result = plugin.transform.handler.call({ warn: console.warn }, code, `${name}.ts`);
    writeFileSync(`target/resolve/${name}.ts`, result.code);
  }
  const { variants } = load('../target/resolve/compose.ts');
  const entry = tgpu.fn([d.vec2f, d.vec3h, d.u32], d.f32)(variants);
  const wgsl = tgpu.resolve([entry], { names: 'strict' });
  writeFileSync('target/resolve/variants.wgsl', wgsl);

  // Compare each local initialized by a shader call with that callee's
  // resolved return type. Suffixes on overloaded names are compiler-owned.
  const results = new Map();
  for (const [, fn, type] of wgsl.matchAll(/fn (\w+)\([^)]*\) -> (\w+)/g)) {
    results.set(fn, type.replace(/^vec/, 'v'));
  }
  const bindings = {};
  for (const [, name, callee] of wgsl.matchAll(/let (\w+) = (\w+)\(/g)) {
    bindings[name] = results.get(callee);
  }
  assert.deepEqual(bindings, {
    pair: 'v2f',
    triple: 'v3h',
    half: 'f16',
    single: 'f32',
    integer: 'u32',
    combined: 'i32',
    squaredHalf: 'f16',
  });
  return bindings;
}
