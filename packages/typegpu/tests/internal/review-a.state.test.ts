import { expect, it } from 'vitest';
import * as ir from '../../src/wgsir/index.ts';
import { assertValidModule } from '../../src/wgsir/meta.ts';
import { createFlattenState, flattenWith } from '../../src/wgsir/flatten/shared.ts';
import { wgslPrinter, wgslTarget } from '../../src/wgsir/flatten/wgsl.ts';
import * as b from './wgsir/build.ts';
import { hasNaga, naga } from './wgsir/naga.ts';

function flatten(roots: ir.RootNode[], state = createFlattenState()) {
  const module = b.module(roots);
  assertValidModule(module);
  return wgslTarget.flatten(module, state);
}

// The review allowed serializing, isolating or rejecting reentry. The flattener rejects it: a layer
// commits only if its parent didn't change while it was open. The nested flattening commits first,
// so the outer one throws instead of committing a second `item`, and the state keeps only `item`.
it.skipIf(!hasNaga)('S01 Reentrant printing is rejected instead of committing a name twice', () => {
  const state = createFlattenState();
  const a = b.globalConst(ir.i32, 'item', b.i(1));
  const bNode = b.globalConst(ir.i32, 'item', b.i(2));
  let nested = '';
  expect(() =>
    flattenWith(
      {
        ...wgslPrinter,
        declaration(node, ctx) {
          nested = flatten([bNode], state).code;
          return wgslPrinter.declaration(node, ctx);
        },
      },
      b.module([a]),
      state,
    ),
  ).toThrow(/changed while this layer was open/);
  const code = nested + flatten([a], state).code;
  expect(code).toBe('const item = 2i;\nconst item_1 = 1i;\n');
  expect(naga(code), code).toBeUndefined();
});

it('S02 A child can commit into an already committed parent and silently lose target data', () => {
  const root = createFlattenState();
  const request = root.begin();
  const child = request.begin();
  child.setData('helpers', ['a']);
  request.commit();
  expect(() => child.commit()).toThrow();
});

it('S03 A use node pulls a declaration into the output but drops the linker dependency', () => {
  const prelude: ir.RawDecl = [ir.rawDeclKind, ir.voidType, undefined, 'wgsl', ['const n = 1i;']];
  const f = b.fn(
    ir.i32,
    'f',
    [],
    [[ir.useKind, prelude], b.ret([ir.externalValueKind, ir.i32, 'n'])],
  );
  const result = flatten([f]);
  expect(result.declarations.at(-1)?.deps).toStrictEqual([prelude]);
});

it('S04 A raw reference to an earlier generated name is missing from deps', () => {
  const state = createFlattenState();
  const a = b.globalConst(ir.i32, 'value', b.i(1));
  const name = flatten([a], state).declarations[0]?.name as string;
  const f = b.fn(ir.i32, 'f', [], [b.ret([ir.rawExprKind, ir.i32, 'wgsl', [name]])]);
  expect(flatten([f], state).declarations[0]?.deps).toStrictEqual([a]);
});

it('S05 Binary dependencies are returned in right-to-left order', () => {
  const x = b.globalConst(ir.i32, 'x', b.i(1));
  const y = b.globalConst(ir.i32, 'y', b.i(2));
  const diff = b.globalConst(ir.i32, 'diff', b.bin(ir.i32, '-', x, y));
  expect(flatten([diff]).declarations.at(-1)?.deps).toStrictEqual([x, y]);
});

it('S06 A shared parameter loses the second declaration’s required enable', () => {
  const x = b.param(ir.f16, 'x');
  const a = b.fn(ir.voidType, 'a', [x], []);
  const other = b.fn(ir.voidType, 'other', [x], []);
  expect(flatten([a, other]).declarations[1]?.enables).toContain('f16');
});

it('S07 A large run of named roots overflows the JS argument limit while sorting', () => {
  const f = b.fn(ir.voidType, 'f', [], []);
  const roots = Array<ir.RootNode>(200000).fill(f);
  expect(flatten(roots).declarations).toHaveLength(1);
});
