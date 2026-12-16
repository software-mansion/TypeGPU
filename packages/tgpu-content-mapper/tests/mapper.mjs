import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { transform } from '../dist/transform.js';

function checkMappings(source, { text, mappings }, encoding = 'utf-16') {
  const ranges = [];
  let last = 0;
  if (encoding === 'utf-8') {
    source = Buffer.from(source);
    text = Buffer.from(text);
  }
  for (const [dst, size, src, len, kind] of mappings) {
    assert.ok(dst >= last && size > 0 && dst + size <= text.length);
    assert.ok(src >= 0 && src + len <= source.length);
    assert.equal(kind, 0);
    assert.deepEqual(text.slice(dst, dst + size), source.slice(src, src + len));
    ranges.push([src, src + len]);
    last = dst + size;
  }
  ranges.sort(([a], [b]) => a - b);
  for (let i = 1; i < ranges.length; i++) assert.ok(ranges[i - 1][1] <= ranges[i][0]);
}

function check(source) {
  const result = transform(source);
  checkMappings(source, result);
  return result.text;
}

test('specializes broad shader parameters and maps moved spans', () => {
  const out = check(
    "const f = (a: number, x: d.f32, b: d.v2f | d.v3h) => { 'use gpu'\n return b * a; };",
  );
  assert.ok(out.includes('<T0 extends number,T1 extends d.v2f | d.v3h,>'));
  assert.ok(out.includes('a: T0, x: d.f32, b: T1'));
  assert.ok(out.includes('__tgpu.argument(a)'));
  assert.ok(!out.includes('__tgpu.argument(b)'));
  assert.ok(out.includes("return  __tgpu.materialize(__tgpu.binary(b, '*', a))"));
  for (const source of [
    'function f(x: number) { return x; }',
    "function f(x: number = 1) { 'use gpu'; return x; }",
    "function f(x: number): number { 'use gpu'; return x; }",
    "function f<T>(x: number) { 'use gpu'; return x; }",
    "function f(x?: number) { 'use gpu'; return x; }",
    "function f(...x: number[]) { 'use gpu'; return x; }",
  ])
    assert.doesNotMatch(check(source), /extends number/);
});

test('only elides proven scalar conversions', () => {
  const scale = check(
    "function scale(x: number) { 'use gpu'; const y = (2 * x); const z = x + y; return z; }",
  );
  assert.equal(scale.match(/\.preserving\(/g).length, 2);
  assert.ok(scale.includes('return z;'));
  assert.doesNotMatch(scale, /\.materialize/);
  const mix = check(
    "function mix(x: number, y: number) { 'use gpu'; const a = x * y; const b = x * 1.5; const c = x / 2; return c ** y; }",
  );
  assert.equal(mix.match(/\.binary\(/g).length, 4);
  assert.doesNotMatch(mix, /\.(preserving|materialize)/);
  const shadow = check(
    "function f(x: number) { 'use gpu'; { const x = vec(); return x * 2; } return 1.0; }",
  );
  assert.doesNotMatch(shadow, /\.preserving/);
  assert.ok(shadow.includes("materialize(__tgpuLiterals['1.0'])"));
});

test('generic names are local and skip bound and referenced identifiers', () => {
  const out = check(String.raw`
type T = d.f32;
function first(v: d.vecBase) { 'use gpu'; /* T */ return v; }
function second(v: d.vecBase) { 'use gpu'; const n: T = 1; return v; }
function third(T0: number, x: number) { 'use gpu'; const T2 = x; return T0 + T2; }
function fourth(v: d.vecBase) { 'use gpu'; type \u0054 = d.f16; return v; }
function T(v: d.vecBase) { 'use gpu'; return v; }
`);
  for (const text of [
    'first<T extends d.vecBase,>(v: T)',
    'second<T0 extends d.vecBase,>',
    'third<T1 extends number,T3 extends number,>',
    'fourth<T0 extends d.vecBase,>',
    'function T<T0 extends d.vecBase,>',
  ])
    assert.ok(out.includes(text), text);
});

test('stores and conditionals keep comments and original targets', () => {
  const out = check("function f() { 'use gpu'; a = flag /* ? */ ? x /* : */ : y; a /= 2; }");
  assert.ok(out.includes('.store(__tgpu.choose(flag /* ? */ , x /* : */ , y))'));
  assert.ok(out.includes("a = __tgpu.compound(a, '/',  __tgpuLiterals['2'])"));
});

test('only directives enable GPU mode and nested functions reset it', () => {
  const out = check(`const __tgpu = "use gpu";
function normal() { log(); 'use gpu'; return 1 + 1; }
const f = () => {
    'use strict'; "use gpu";
    const cpu = () => 1 + 2;
    function inner() { return 2 * 3; }
    return -1.2;
};
const after = 1 + 2;`);
  for (const text of [
    "log(); 'use gpu'; return 1 + 1",
    '() => 1 + 2',
    'inner() { return 2 * 3; }',
    "__tgpu_.unary('-', __tgpu_Literals['1.2'])",
    'const after = 1 + 2;',
  ])
    assert.ok(out.includes(text), text);
});

test('retains comments, precedence, escaped parameters and multibyte names', () => {
  const out = check(
    String.raw`function f /* ( */(\u0061 /* : */: number) { 'use gpu'; const ł = a /* + */ + b * c; return ł; }`,
  );
  assert.ok(out.includes(String.raw`f /* ( */<T extends number,>( \u0061 /* : */: T)`));
  assert.ok(
    out
      .replaceAll('  ', ' ')
      .includes("materialize(__tgpu.binary(a, /* + */ '+', __tgpu.binary(b, '*', c)))"),
  );
});

test('classifies values and preserves non-expression literals', () => {
  const out = check(
    "function f() { 'use gpu'; type T = 1; const o = { 2: [1.0, 0x20, 1_000, 1e2, 1e-2, 1e25, 1.0] }; return o[2]; }",
  );
  for (const key of ['1.0', '0x20', '1_000', '1e2']) {
    assert.equal(out.split(`'${key}': typeof __tgpu.literal.abstractInt`).length, 2);
  }
  for (const key of ['1e-2', '1e25'])
    assert.ok(out.includes(`'${key}': typeof __tgpu.literal.abstractFloat`));
  assert.equal(out.split("__tgpuLiterals['1.0']").length, 3);
  assert.ok(out.includes('type T = 1;'));
  assert.ok(out.includes('{ 2: ['));
  assert.ok(out.includes('(o)[2]'));
});

test('leaves CPU and unparseable input alone', () => {
  for (const source of ['', 'const a = 1 + 2;', "function f() { 'use gpu'; x *"])
    assert.equal(check(source), source);
});

function frame(body) {
  return `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
}
function request(method, params) {
  return frame(JSON.stringify({ jsonrpc: '2.0', id: method, method, params }));
}

for (const encoding of ['utf-8', 'utf-16']) {
  test(`serves multiple framed requests with ${encoding} offsets`, () => {
    const source =
      '// ' + 'ą😀'.repeat(16000) + "\nfunction ł(ż: number) { 'use gpu'; return ż * 1.0; }";
    const input = [
      request('initialize', { positionEncodings: [encoding] }),
      request('openProject', { projectHandle: 'p' }),
      frame('bad json'),
      frame('{"jsonrpc":"2.0","method":"notification"}'),
      request('unknown', {}),
      request('transform', {}),
      request('transform', { projectHandle: 'p', content: source }),
      request('closeProject', { projectHandle: 'p' }),
    ].join('');
    const { status, stdout, stderr } = spawnSync(process.execPath, ['dist/main.js'], { input });
    assert.equal(status, 0, stderr.toString());
    let cursor = 0;
    function read() {
      const end = stdout.indexOf('\r\n\r\n', cursor);
      const size = Number(/^Content-Length: (\d+)$/.exec(stdout.toString('ascii', cursor, end))[1]);
      cursor = end + 4 + size;
      return JSON.parse(stdout.toString('utf8', end + 4, cursor));
    }
    assert.equal(read().result.positionEncoding, encoding);
    assert.deepEqual(read().result, {});
    assert.equal(read().error.code, -32700);
    assert.equal(read().error.code, -32601);
    assert.equal(read().error.code, -32602);
    const mapped = read();
    assert.equal(mapped.id, 'transform');
    assert.equal(mapped.result.extension, '.ts');
    assert.equal(mapped.result.text, check(source));
    checkMappings(source, mapped.result, encoding);
    assert.equal(read().result, null);
    assert.equal(cursor, stdout.length);
  });
}
