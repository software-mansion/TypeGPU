import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { build, createServer } from 'vite';
import { emit, loadFlavors, typecheck } from 'tsflavor';
import { withServer } from './lsp.mjs';

const config = 'tsflavor/tsconfig.json';
const flavors = loadFlavors(config, JSON.parse(readFileSync(config)).contentMappers[0].options);
for (const name of ['math.tsf', 'view.tsfx']) {
  const source = readFileSync('tsflavor/' + name, 'utf8');
  const runtime = emit(source, name, flavors);
  assert.deepEqual(runtime.diagnostics, []);
  assert.doesNotMatch(runtime.text, /@@|__tgpu/);
  assert.match(runtime.text, /'use gpu'/);
  const check = typecheck(source, name, flavors);
  assert.deepEqual(check.diagnostics, []);
  assert.match(check.text, /__tgpu\./);
  for (const [pos, size, start, length] of check.mappings) {
    assert.equal(check.text.slice(pos, pos + size), source.slice(start, start + length));
  }
}
const duplicate = "@@typegpu export const f = () => { 'use gpu'; return 1; };";
assert.equal(emit(duplicate, 'test.tsf', flavors).text.match(/use gpu/g).length, 1);
for (const invalid of ['const x = 1;', 'async function f() {}', 'function* f() {}']) {
  const { diagnostics } = emit('@@typegpu ' + invalid, 'test.tsf', flavors);
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].start, 0);
}

const vite = { root: 'tsflavor', configFile: 'tsflavor/vite.config.ts', logLevel: 'error' };
const server = await createServer({
  ...vite,
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
try {
  const entry = await server.transformRequest('/main.ts');
  for (const id of ['/view.tsfx.tsx', '/math.tsf.ts']) {
    assert.ok(entry.code.includes(id));
    const { code } = await server.transformRequest(id);
    assert.match(code, /__TYPEGPU_META__/);
    assert.doesNotMatch(code, /@@typegpu|__tgpu\./);
  }
} finally {
  await server.close();
}
await build(vite);
const { label, wgsl } = await import('../target/tsflavor/demo.js');
assert.equal(label, '<output>42</output>');
assert.match(wgsl, /fn hello\(\) -> i32 \{\s+return 124i;/);
assert.match(wgsl, /fn attenuate\(x: f16\) -> f16/);
assert.match(wgsl, /fn squared\(v: vec3f\) -> vec3f/);
assert.match(wgsl, /fn twice\(x: f32\) -> f32/);
assert.match(wgsl, /let projected = \(model \* v\)/);
assert.match(wgsl, /let gain = twice\(length\(power\)\)/);
const map = JSON.parse(readFileSync('target/tsflavor/demo.js.map'));
for (const name of ['math.tsf', 'view.tsfx']) {
  assert.ok(map.sourcesContent.includes(readFileSync('tsflavor/' + name, 'utf8')));
}
console.log('Verified JSX, shader specialization and source maps in the Vite build.');

await withServer(
  'tsflavor/view.tsfx',
  async ({ uri, text, send, request, positionOf, checkHover }) => {
    for (const [token, expected] of [
      ['1.0', "(property) '1.0': d.abstractInt"],
      ['bias =', 'const bias: d.f32'],
      ['count =', 'const count: d.i32'],
      ['power =', 'const power: d.v3f'],
      ['gain =', 'const gain: d.f32'],
      ['(x) =>', '(parameter) x: d.f16'],
    ])
      await checkHover(text, token, expected, token === '(x) =>' ? 1 : 0);
    const math = pathToFileURL('tsflavor/math.tsf').href;
    const source = readFileSync('tsflavor/math.tsf', 'utf8');
    send({
      method: 'textDocument/didOpen',
      params: { textDocument: { uri: math, languageId: 'typescript', version: 1, text: source } },
    });
    await checkHover(source, 'squared', 'function squared<T extends d.vecBase>(v: T): T', 0, math);
    await checkHover(source, 'cpu =', 'const cpu: (x: number) => number', 0, math);
    await checkHover(
      source,
      'twice',
      'const twice: <T extends number>(x: T) => Concrete<T>',
      0,
      math,
    );
    const [definition] = await request('textDocument/definition', {
      textDocument: { uri },
      position: positionOf(text, 'squared(projected)'),
    });
    assert.equal(definition.uri, math);
    assert.deepEqual(definition.range.start, positionOf(source, 'squared'));
    const edited =
      text +
      `
/* 🦀 */ @@missing function bad() {}
@@typegpu const invalid = 1;
@@typegpu function mismatch(m: d.m3x3f, v: d.v2f) { return m * /* 🦀 */ v; }
function ordinary(v: d.v2f) { return v * 2; }
`;
    send({
      method: 'textDocument/didChange',
      params: { textDocument: { uri, version: 2 }, contentChanges: [{ text: edited }] },
    });
    const diagnostics = await request('textDocument/diagnostic', { textDocument: { uri } });
    const errors = diagnostics.items.filter((d) => d.severity === 1);
    assert.deepEqual(
      errors.map(({ range: { start, end } }) =>
        edited.split('\n')[start.line].slice(start.character, end.character),
      ),
      ['@@missing', '@@typegpu', 'v', 'v'],
    );
    assert.match(errors[0].message, /Unknown flavor/);
    assert.match(errors[1].message, /Expected a function/);
    assert.deepEqual(
      errors.slice(2).map((d) => d.code),
      [2769, 2362],
    );
    console.log(
      'Verified TSF/TSFX hovers, cross-file definitions and diagnostics on unsaved edits.',
    );
  },
);
