import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emit, loadFlavors, typecheck } from '../dist/index.js';
import { sourceLine } from 'tsflavor/$macro';

function project(t, dependencies = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tsflavor-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'demo', dependencies }));
  return {
    load: (flavors = []) => loadFlavors(join(dir, 'tsconfig.json'), { flavors }),
    install(name, fields = {}, code = "throw new Error('untrusted module executed')") {
      const root = join(dir, 'node_modules', name);
      mkdirSync(root, { recursive: true });
      writeFileSync(
        join(root, 'package.json'),
        JSON.stringify({
          name,
          exports: { './$tsflavor': './flavor.mjs', './$macro': './flavor.mjs' },
          ...fields,
        }),
      );
      writeFileSync(join(root, 'flavor.mjs'), code);
    },
  };
}

function diagnostic(source, flavors, expected, message) {
  for (const transform of [typecheck, emit]) {
    const { diagnostics } = transform(source, 'a.tsfx', flavors);
    assert.equal(diagnostics.length, 1, source);
    const [error] = diagnostics;
    assert.equal(source.slice(error.start, error.start + error.length), expected);
    assert.match(error.messageText, message);
  }
}

test('standalone files get known hints while unrelated directives and data stay quiet', (t) => {
  const flavors = project(t).load();
  for (const [name, pkg] of [
    ['gpu', '@typegpu/content-mapper'],
    ['comptime', 'comptime'],
    ['tsover', 'tsover'],
  ]) {
    diagnostic(
      `/* 🔍 */ function f() { 'use strict'; 'use ${name}'; return 1; }`,
      flavors,
      `'use ${name}'`,
      new RegExp(pkg + '.*not installed'),
    );
  }
  const source = `'use client';
  // 'use gpu'
  const f = () => { 'use something'; log(); 'use gpu'; };
  const msg = "'use gpu'";
  const el = <div>use gpu</div>;`;
  const out = typecheck(source, 'file.tsfx', flavors);
  assert.deepEqual(out.diagnostics, []);
  assert.equal(out.text, source);
  assert.equal(out.extension, '.tsx');
});

test('direct dependency manifests are data, even when package.json is private', (t) => {
  const { install, load } = project(t, { '@lib/runtime': '*' });
  install('@lib/runtime', { tsflavor: { directives: { 'use local': '@lib/compiler' } } });
  install('transitive', { tsflavor: { directives: { 'use other': 'hidden' } } });
  const source = 'const f = () => { "use local"; };';
  diagnostic(source, load(), '"use local"', /@lib\/compiler.*not installed/);
  install('@lib/compiler');
  diagnostic(source, load(), '"use local"', /@lib\/compiler.*Enable/);
  diagnostic(
    "import {x} from '@lib/compiler/$macro';",
    load(),
    "'@lib/compiler/$macro'",
    /@lib\/compiler.*Enable/,
  );
  diagnostic(
    "import {x} from 'absent/$macro';",
    load(),
    "'absent/$macro'",
    /absent.*not installed/,
  );
  assert.deepEqual(typecheck("function f(){'use other'}", 'file.tsf', load()).diagnostics, []);
});

test('explicit registrations own function directives, reject conflicts and enforce edit bounds', (t) => {
  const { install, load } = project(t);
  const code = `export default { directives: {
    'use demo'(fn, {mode}) { return [{start:fn.end-1,end:fn.end-1,text:mode}] },
    'use bad'() { return [{start:0,end:1,text:''}] }
  }}`;
  install('a', {}, code);
  install('b', {}, code);
  assert.throws(() => load(['a', 'b']), /Conflicting.*use demo/);
  const flavors = load({ alias: 'a/$tsflavor' });
  const src = "export function f(){'use demo';}";
  assert.equal(typecheck(src, 'file.tsf', flavors).text, "export function f(){'use demo';check}");
  assert.equal(emit(src, 'file.tsf', flavors).text, "export function f(){'use demo';emit}");
  diagnostic("const f=()=>{'use bad';}", flavors, "'use bad'", /inside the function/);
});

test('ambiguous advertisements need an explicit owner', (t) => {
  const { install, load } = project(t, { a: '*', b: '*' });
  for (const name of ['a', 'b']) {
    install(
      name,
      { tsflavor: { directives: { 'use demo': name } } },
      "export default { directives: { 'use demo'() {} } }",
    );
  }
  const source = "function f(){ 'use demo' }";
  diagnostic(source, load(), "'use demo'", /Multiple packages.*a, b/);
  assert.deepEqual(typecheck(source, 'a.tsf', load(['b'])).diagnostics, []);
});

const flavors = loadFlavors('tsconfig.json', { flavors: ['tsflavor'] });
const header = "import { sourceLine as line } from 'tsflavor/$macro';";
test('macro imports are preserved for checking and expanded by binding for emit', () => {
  const source = [
    header,
    'function f(line: () => number) { return line(); }',
    '{ const line = () => 1; line(); }',
    'const a = obj.line(); // line()',
    'const b = <div>{line()}</div>;',
    'const c = () => line() + line();',
  ].join('\r\n');
  const check = typecheck(source, 'a.tsfx', flavors);
  assert.deepEqual(check.diagnostics, []);
  assert.equal(check.text, source);
  const out = emit(source, 'a.tsfx', flavors);
  assert.deepEqual(out.diagnostics, []);
  assert.equal(
    out.text,
    source.replace(header, '').replace('{line()}', '{(5)}').replace('line() + line()', '(6) + (6)'),
  );
  assert.throws(() => sourceLine(), /not expanded/);
});

test('parenthesized expansions preserve semicolon-free statement boundaries', () => {
  const source = header + '\nrun()\nline()\nif (ok) line()\nelse line()';
  const result = emit(source, 'a.tsf', flavors);
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.text, '\nrun()\n;(3)\nif (ok) (4)\nelse (5)');
});

test('nested calls fail at the inner call during checking and build', (t) => {
  const { install, load } = project(t);
  install('a', {}, 'export default { macros: { m() { return "1" } } }');
  diagnostic("import {m} from 'a/$macro'; m(m());", load(['a']), 'm()', /Nested/);
});

test('unsupported macros and non-call references never silently reach runtime', () => {
  for (const value of [
    'line',
    '{line}',
    'line?.()',
    'list.map(line)',
    'new line()',
    'line.call(null)',
  ]) {
    diagnostic(header + 'const result=' + value + ';', flavors, 'line', /directly/);
  }
  diagnostic(header + 'export {line};', flavors, 'line', /directly/);
  diagnostic("export * from 'tsflavor/$macro';", flavors, "'tsflavor/$macro'", /re-exported/);
  diagnostic("import('tsflavor/$macro')", flavors, "'tsflavor/$macro'", /static named/);
  diagnostic("import {missing} from 'tsflavor/$macro';", flavors, 'missing', /Unknown macro/);
  diagnostic("import * as tools from 'tsflavor/$macro';", flavors, '* as tools', /named/);
  diagnostic("import {foo} from './evil/$macro';", flavors, "'./evil/$macro'", /package name/);
  assert.match(
    emit(header + 'line(1);', 'a.tsf', flavors).diagnostics[0].messageText,
    /no arguments/,
  );
});

test('preserves copied ranges across insertion and reordering', (t) => {
  const { install, load } = project(t);
  install(
    'move',
    {},
    `export default {
    directives:{'use move'(fn){ return [{start:fn.start,end:fn.start,text:' '}] }},
    project(text){return {text:'123 function',mappings:[[0,3,text.indexOf('123'),3,0],[4,8,text.indexOf('function'),8,0]]}}
  }`,
  );
  const source = "function f(){'use move';return 123;}";
  const out = typecheck(source, 'a.tsf', load(['move']));
  assert.deepEqual(out.mappings, [
    [0, 3, source.indexOf('123'), 3, 0],
    [4, 8, 0, 8, 0],
  ]);
});
