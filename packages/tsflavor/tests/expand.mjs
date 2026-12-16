import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emit, loadFlavors, typecheck } from '../dist/index.js';

const flavors = new Map([
  ['inspect', { expand: (node, { mode }) => JSON.stringify([mode, node.type, node.value]) }],
  [
    'double',
    {
      expand: ({ start, end }) => [
        { start, end: start, text: '2 * (' },
        { start: end, end, text: ')' },
      ],
    },
  ],
]);

test('loads registered package subpaths and aliases relative to the project', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tsflavor-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'demo', exports: { './$tsflavor': './flavor.mjs' } }),
  );
  writeFileSync(join(dir, 'flavor.mjs'), "export default {expand() { return '42' }}");
  for (const [name, entries] of [
    ['demo', ['demo']],
    ['answer', { answer: 'demo/$tsflavor' }],
  ]) {
    const project = loadFlavors(join(dir, 'tsconfig.json'), { flavors: entries });
    assert.equal(emit('const x = @@' + name + '(1);', 'a.tsf', project).text, 'const x = 42;');
  }
});

test('different flavors can own sibling declarations and expressions in the same file', () => {
  const source = '@@inspect /* hi */ export function x() {}\nconst n = @@double 4 + 3;';
  assert.match(typecheck(source, 'a.tsf', flavors).text, /"check","ExportNamedDeclaration"/);
  const out = emit(source, 'a.tsf', flavors);
  assert.deepEqual(out.diagnostics, []);
  assert.match(out.text, /"emit","ExportNamedDeclaration"/);
  assert.ok(out.text.endsWith('2 * (4 + 3);'));
});

test('protects data, including inside the AST passed to a flavor', () => {
  const source = [
    '// @@unknown',
    "const a = '@@double'; /* @@foo */",
    'const pattern = /@@inspect/;',
    'const b = `@@test${@@double 2} @@foo`;',
    'const view = <b title="@@title">@@hello{@@double 3}</b>;',
    "const value = @@inspect '@@double';",
  ].join('\n');
  const out = emit(source, 'a.tsfx', flavors);
  assert.deepEqual(out.diagnostics, []);
  assert.equal(
    out.text,
    source
      .replace('@@double 2', ' 2 * (2)')
      .replace('@@double 3', ' 2 * (3)')
      .replace("@@inspect '@@double'", ' ["emit","Literal","@@double"]'),
  );
});

test('diagnoses unknown names, missing targets and invalid or conflicting edits', () => {
  const bad = new Map([...flavors, ['bad', { expand: () => [{ start: 0, end: 1, text: '' }] }]]);
  for (const [source, message] of [
    ['/* 🔍 */ @@oops const x = 2;', /Unknown flavor/],
    ['@@inspect', /Expected a statement/],
    ['@@bad const x = 3;', /inside the annotated node/],
    ['const x = @@inspect f(@@double 2);', /Overlapping/],
  ]) {
    const { diagnostics } = typecheck(source, 'a.tsf', bad);
    assert.equal(diagnostics.length, 1);
    assert.match(diagnostics[0].messageText, message);
    assert.ok(source.slice(diagnostics[0].start).startsWith('@@'));
  }
  const broken = 'const a = @@double (';
  assert.equal(typecheck(broken, 'a.tsf', flavors).text, broken);
  assert.equal(emit(broken, 'a.tsf', flavors).diagnostics.length, 1);
});

test('preserves copied ranges across insertion, deletion and reordering', () => {
  const source = 'const x = @@double 123;';
  const project = new Map([
    ...flavors,
    [
      'reverse',
      {
        expand() {
          return [];
        },
        project(text) {
          return {
            text: '123 const',
            mappings: [
              [0, 3, text.indexOf('123'), 3, 0],
              [4, 5, 0, 5, 0],
            ],
          };
        },
      },
    ],
  ]);
  const out = typecheck(source, 'a.tsfx', project);
  assert.equal(out.extension, '.tsx');
  assert.deepEqual(out.mappings, [
    [0, 3, source.indexOf('123'), 3, 0],
    [4, 5, 0, 5, 0],
  ]);
});
