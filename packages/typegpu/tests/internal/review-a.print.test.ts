import { expect, it } from 'vitest';
import * as ir from '../../src/wgsir/index.ts';
import { assertValidModule } from '../../src/wgsir/meta.ts';
import { createFlattenState } from '../../src/wgsir/flatten/shared.ts';
import { wgslTarget } from '../../src/wgsir/flatten/wgsl.ts';
import * as b from './wgsir/build.ts';
import { hasNaga, naga } from './wgsir/naga.ts';

function check(roots: ir.RootNode[], control: string) {
  const module = b.module(roots);
  assertValidModule(module);
  expect(naga(control), control).toBeUndefined();
  const { code } = wgslTarget.flatten(module, createFlattenState());
  expect(naga(code), code).toBeUndefined();
}

const test = it.skipIf(!hasNaga);

test('P01 A right shift in an array count closes the template too early', () => {
  const count = b.bin(ir.u32, '>>', b.u(4), b.u(1));
  check([[ir.aliasKind, [ir.arrayKind, ir.i32, count], 'A']], 'alias A = array<i32, (4u >> 1u)>;');
});

test('P02 A raw comparison can open a template across two call arguments', () => {
  const x = b.param(ir.i32, 'x');
  const y = b.param(ir.i32, 'y');
  const first: ir.RawExprNode = [ir.rawExprKind, ir.bool, 'wgsl', [x, ' < ', y]];
  const pair = b.construct([ir.vec2Kind, ir.bool], [first, b.bin(ir.bool, '>', x, y)]);
  check(
    [b.fn(ir.voidType, 'pair', [x, y], [b.exprStmt(pair)])],
    'fn pair(x:i32, y:i32) { _ = vec2<bool>((x < y), x > y); }',
  );
});

test('P03 The i32 minimum spelling exception creates -- for a negative f32 in a hole', () => {
  const diff: ir.RawExprNode = [ir.rawExprKind, ir.f32, 'wgsl', ['0.0-', b.f(-2147483648)]];
  check(
    [b.fn(ir.f32, 'diff', [], [b.ret(diff)])],
    'fn diff() -> f32 { return 0.0-(-2147483648f); }',
  );
});

test('P04 A carriage return turns comment text into executable WGSL', () => {
  check(
    [b.fn(ir.voidType, 'f', [], [[ir.commentKind, 'note\rreturn 1i;']])],
    'fn f() { // note\n// return 1i;\n}',
  );
});

test('P05 A void raw call gets a phony assignment despite having no result', () => {
  const proc = b.fn(ir.voidType, 'proc', [], []);
  const call: ir.RawExprNode = [ir.rawExprKind, ir.voidType, 'wgsl', [proc, '()']];
  check([b.fn(ir.voidType, 'f', [], [b.exprStmt(call)])], 'fn proc() {} fn f() { proc(); }');
});

test('P06 A non-BMP identifier in raw code collides with a generated global', () => {
  const decl: ir.RawDecl = [ir.rawDeclKind, ir.voidType, undefined, 'wgsl', ['fn 𝒙() {}']];
  check([decl, b.fn(ir.voidType, '𝒙', [], [])], 'fn 𝒙() {} fn 𝒙_1() {}');
});

test('P07 A raw line comment hides fixed names after a CR from discovery', () => {
  const decl: ir.RawDecl = [
    ir.rawDeclKind,
    ir.voidType,
    undefined,
    'wgsl',
    ['// note\rfn fixed() {}'],
  ];
  check([decl, b.fn(ir.voidType, 'fixed', [], [])], '// note\rfn fixed() {} fn fixed_1() {}');
});

test('P08 A hex integer ending in e absorbs the next identifier during name reservation', () => {
  const decl: ir.RawDecl = [ir.rawDeclKind, ir.voidType, undefined, 'wgsl', ['const tax = 1u;']];
  const sum: ir.RawExprNode = [ir.rawExprKind, ir.u32, 'wgsl', ['1u+0xe+tax']];
  const local = b.letDecl(ir.i32, 'tax', b.i(0));
  check(
    [decl, b.fn(ir.u32, 'f', [], [local, b.ret(sum)])],
    'const tax = 1u; fn f() -> u32 { let tax_1 = 0i; return 1u+0xe+tax; }',
  );
});

test('P09 Sharing a local initializer across functions loses global shadow protection', () => {
  const global = b.globalConst(ir.u32, 'rate', b.u(1));
  const shared = b.letDecl(ir.u32, 'value', global);
  const local = b.letDecl(ir.i32, 'rate', b.i(0));
  check(
    [b.fn(ir.voidType, 'a', [], [shared]), b.fn(ir.u32, 'b', [], [local, shared, b.ret(shared)])],
    'const rate = 1u; fn a() { let value = rate; } fn b() -> u32 { let rate_1 = 0i; let value = rate; return value; }',
  );
});
