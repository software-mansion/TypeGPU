import { expect, it } from 'vitest';
import * as ir from '../../src/wgsir/index.ts';
import { assertValidModule } from '../../src/wgsir/meta.ts';
import { createFlattenState } from '../../src/wgsir/flatten/shared.ts';
import { wgslTarget } from '../../src/wgsir/flatten/wgsl.ts';
import { typesEqual } from '../../src/wgsir/typing.ts';
import * as b from './wgsir/build.ts';
import { hasNaga, naga } from './wgsir/naga.ts';

function frexpResult(abstract: boolean): ir.IntrinsicTypeNode {
  const name = abstract ? '__frexp_result_abstract' : '__frexp_result_f32';
  return [
    ir.intrinsicTypeKind,
    b.struct(name, [
      ['fract', abstract ? ir.abstractFloat : ir.f32],
      ['exp', abstract ? ir.abstractInt : ir.i32],
    ]),
  ];
}

it.skipIf(!hasNaga)(
  'I01 The printer disagrees with typing on separately allocated intrinsic types',
  () => {
    const declared = frexpResult(false);
    const result = frexpResult(false);
    expect(typesEqual(declared, result)).toBe(true);
    const x = b.letDecl(declared, 'x', b.builtin(result, 'frexp', [b.f(1)]));
    const module = b.module([b.fn(ir.voidType, 'f', [], [x])]);
    assertValidModule(module);
    expect(naga('fn f() { let x = frexp(1f); }')).toBeUndefined();
    expect(naga(wgslTarget.flatten(module, createFlattenState()).code)).toBeUndefined();
  },
);

it.skipIf(!hasNaga)(
  'I02 A let that concretizes an abstract intrinsic result tries to spell its type',
  () => {
    const x = b.letDecl(frexpResult(false), 'x', b.builtin(frexpResult(true), 'frexp', [b.af(1)]));
    const module = b.module([b.fn(ir.voidType, 'f', [], [x])]);
    assertValidModule(module);
    expect(naga('fn f() { let x = frexp(1.0); }')).toBeUndefined();
    expect(naga(wgslTarget.flatten(module, createFlattenState()).code)).toBeUndefined();
  },
);

it.skipIf(!hasNaga)(
  'I03 A trailing line comment in a raw expression swallows its terminator',
  () => {
    const value: ir.RawExprNode = [ir.rawExprKind, ir.i32, 'wgsl', ['1i // one']];
    const module = b.module([b.fn(ir.i32, 'f', [], [b.ret(value)])]);
    assertValidModule(module);
    expect(naga('fn f() -> i32 { return 1i // one\n; }')).toBeUndefined();
    const { code } = wgslTarget.flatten(module, createFlattenState());
    expect(naga(code), code).toBeUndefined();
  },
);

it.skipIf(!hasNaga)(
  'I04 Individually valid diagnostic directives conflict across a shared state',
  () => {
    const state = createFlattenState();
    const first = b.module([], [[ir.diagnosticKind, 'off', 'derivative_uniformity']]);
    const second = b.module([], [[ir.diagnosticKind, 'error', 'derivative_uniformity']]);
    assertValidModule(first);
    assertValidModule(second);
    const a = wgslTarget.flatten(first, state).code;
    expect(naga(a)).toBeUndefined();
    const standalone = wgslTarget.flatten(second, createFlattenState()).code;
    expect(naga(standalone)).toBeUndefined();
    expect(naga(a + standalone)).toMatch(/conflicting/);
    expect(() => wgslTarget.flatten(second, state)).toThrow();
  },
);

it('I05 Validation overflows on an acyclic chain the flattener supports', () => {
  let fn = b.fn(ir.voidType, 'f', [], []);
  for (let i = 1; i < 10000; i++) {
    fn = b.fn(ir.voidType, 'f', [], [b.exprStmt(b.call(ir.voidType, fn))]);
  }
  const module = b.module([fn]);
  expect(wgslTarget.flatten(module, createFlattenState()).declarations).toHaveLength(10000);
  assertValidModule(module);
});
