import { describe, expect, it } from 'vitest';
import * as t from '@babel/types';
import * as parser from '@babel/parser';
import { functionToIR } from '../src/ir/fromJs.ts';
import { printFunction } from '../src/ir/print.ts';
import { diffAst, normalizeAst, parseExpression } from './utils/normalizeAst.ts';

function toIR(code: string) {
  const fn = parser.parseExpression(code, { plugins: ['typescript'], sourceType: 'module' });
  const ir = functionToIR(fn as t.ArrowFunctionExpression, {
    captured: () => undefined,
    capturedMember: () => undefined,
    fold: () => undefined,
    unwrapCall: () => undefined,
  });
  // It's read back from JSON by other hosts
  return { fn, ir: JSON.parse(JSON.stringify(ir)) as typeof ir };
}

function roundTrip(code: string): string | undefined {
  const { fn, ir } = toIR(code);
  const printed = printFunction(ir, (name) => name);
  return diffAst(normalizeAst(fn), normalizeAst(parseExpression(printed)));
}

describe('the IR of functions', () => {
  it('prints code that survives being saved', () => {
    const printed = printFunction(
      toIR('() => `\\ud800 \\u2028 \u{1f600}` + "\\ud800"').ir,
      (name) => name,
    );
    expect(printed.isWellFormed()).toBe(true);
    expect((0, eval)(`(${printed})()`)).toBe('\ud800 \u2028 \u{1f600}\ud800');
  });

  it.each([
    '() => [1, , 2, ,]',
    '() => [,]',
    '() => `a\\r\\nb ${c} \\` \\${d}`',
    "function () { 'worklet'; return this.x + arguments.length; }",
    "() => { 'worklet'; }",
    'function (this: Foo, a: number) { return this; }',
    '() => { for (let i = ("a" in b) ? 1 : 2; i < 3; i++) {} }',
    '() => { for (const x = ("a" in b), y = 1; ;) break; }',
    '() => ({ [a]: 1, "b-c": 2, 3: 4, get d() { return this; }, async e() {}, ...f, __proto__: g })',
    '() => ({}).a',
    '() => { ({ a, b: [c = 1, , ...d], ...e } = f); }',
    '(a?.b).c + a?.b.c + a?.b!.c + (a?.b)() + a?.[b]?.(...c)',
    '(-1) ** 2 + (a ?? b) + (a, b) + (a ? b : c ? d : e)',
    '() => { if (a) if (b) c(); else d(); }',
    '() => new (a())(b) + new a.b(c) + new (a().b)()',
    'async () => { await (a || b); (await c).d; }',
    '() => (a = b, (() => c)(), typeof (() => {}))',
    '() => - -a + +b - -1 - (a - b)',
    '() => { let x: number; const y = <T,>(z: T) => z satisfies unknown as never; type A = 1; interface B {} }',
    '() => /a\\/[/]b/gi.test("\\u2028\\"")',
    '() => 0xffn + 1e21 + 1e-7 + 0.1',
    '() => { switch (a) { case 1: { break; } case 2: default: b(); } do { c++; } while (--d); }',
    '() => { try { a(); } catch { b(); } finally { c(); } try {} catch ({ message: m }) {} }',
    '() => { for (const [a, b] of c) continue; for (d in e) {} for (f.g of h) {} for (;;) {} }',
  ])('gives back %s', (code) => {
    const fn = /^(?:async )?(?:\(\)|function)/.test(code) ? code : `() => ${code}`;
    expect(roundTrip(fn)).toBeUndefined();
  });

  it.each([
    ['() => this.a', "'this' of a function around"],
    ['() => () => arguments', "'arguments' of a function around"],
    ['() => eval("a")', 'eval()'],
    ['() => { enum A { B } }', 'Enums declared inside'],
    ["() => { 'use gpu'; }", "Functions with the 'use gpu' directive"],
  ])('rejects %s', (code, message) => {
    expect(() => toIR(code)).toThrow(message);
  });
});
