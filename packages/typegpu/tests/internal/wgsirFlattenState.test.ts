import { describe, expect, it } from 'vitest';
import * as ir from '../../src/wgsir/index.ts';
import { createFlattenState, flattenWith, type Printer } from '../../src/wgsir/flatten/shared.ts';
import { wgslPrinter, wgslTarget } from '../../src/wgsir/flatten/wgsl.ts';
import * as b from './wgsir/build.ts';

const flatten = (module: ir.Module, state = createFlattenState()) =>
  wgslTarget.flatten(module, state);

/** A function hinted `hint` that calls `callees` and declares a local hinted `local` */
function caller(hint: string, callees: ir.FnDecl[], local = 'result') {
  const value = b.letDecl(ir.f32, local, b.f(1));
  const calls = callees.map((callee) => b.exprStmt(b.call(ir.voidType, callee)));
  return b.fn(ir.voidType, hint, [], [value, ...calls, b.exprStmt(value)]);
}

describe('discovery', () => {
  it('flattens a chain of 10,000 calls', () => {
    let fn = b.fn(ir.voidType, 'f', [], []);
    for (let i = 0; i < 9999; i++) {
      fn = b.fn(ir.voidType, 'f', [], [b.exprStmt(b.call(ir.voidType, fn))]);
    }
    const result = flatten(b.module([fn]));
    expect(result.declarations).toHaveLength(10000);
    // Dependencies first
    expect(result.declarations[0]?.name).toBe('f');
    expect(result.declarations[9999]?.name).toBe('f_9999');
    expect(result.declarations[9999]?.code).toContain('f_9998();');
  });

  it('reports what each declaration references directly', () => {
    const s = b.struct('S', [['a', ir.f32]]);
    const v = b.privateVar(s, 'v');
    const leaf = b.fn(ir.f32, 'leaf', [], [b.ret(b.member(ir.f32, v, 'a'))]);
    const root = b.fn(ir.f32, 'root', [], [b.ret(b.call(ir.f32, leaf))]);
    const result = flatten(b.module([root]));
    expect(
      result.declarations.map((d) => [
        d.name,
        d.deps.map((dep) => result.declarations.find((x) => x.node === dep)?.name),
      ]),
    ).toStrictEqual([
      ['S', []],
      ['v', ['S']],
      ['leaf', ['v']],
      ['root', ['leaf']],
    ]);
  });

  it('reports every edge, whatever position it is reached through', () => {
    const n = b.globalConst(ir.u32, 'n', b.u(4));
    const size: ir.OverrideDecl = [ir.overrideKind, ir.u32, 'size', b.u(8), []];
    const width = b.globalConst(ir.u32, 'width', b.u(16));
    const s = b.struct('S', [['a', ir.f32, [[ir.sizeKind, width]]]]);
    const prelude: ir.RawDecl = [ir.rawDeclKind, ir.voidType, undefined, 'wgsl', ['const k = 1u;']];
    const scale = b.globalConst(ir.f32, 'scale', b.f(2));
    const arr: ir.ArrayTypeNode = [ir.arrayKind, ir.f32, n];
    const holed: ir.RawExprNode = [ir.rawExprKind, ir.f32, 'wgsl', ['2.0 * ', scale]];
    const main = b.fn(
      ir.voidType,
      'main',
      [b.param(s, 'p')],
      [[ir.useKind, prelude], b.letDecl(arr, 'a', b.construct(arr)), b.exprStmt(holed)],
      [ir.compute, [ir.workgroupSizeKind, size, 1, 1]],
    );
    const result = flatten(b.module([main]));
    const names = new Map(result.declarations.map((d) => [d.node, d.name ?? 'prelude']));
    // Tuple order: a function's attributes come after its body
    expect(result.declarations.at(-1)?.deps.map((d) => names.get(d))).toStrictEqual([
      'S',
      'prelude',
      'n',
      'scale',
      'size',
    ]);
    expect(names.get(s)).toBe('S');
    const struct = result.declarations.find((d) => d.node === s);
    expect(struct?.deps.map((d) => names.get(d))).toStrictEqual(['width']);
  });

  it('reports what a function reaches through nodes another function shares', () => {
    const rate = b.globalConst(ir.u32, 'rate', b.u(1));
    const shared = b.letDecl(ir.u32, 'value', rate);
    const x = b.param(ir.f16, 'x');
    const first = b.fn(ir.voidType, 'first', [x], [shared]);
    const second = b.fn(ir.voidType, 'second', [x], [b.letDecl(ir.i32, 'rate', b.i(0)), shared]);
    const result = flatten(b.module([first, second]));
    expect(result.declarations.map((d) => [d.name, d.deps, d.enables])).toStrictEqual([
      ['rate', [], []],
      ['first', [rate], ['f16']],
      ['second', [rate], ['f16']],
    ]);
    expect(result.declarations[2]?.code).toContain('let rate_1 = 0i;');
  });

  it('reports a cycle', () => {
    const body: ir.StmtNode[] = [];
    const fn: ir.FnDecl = [ir.fnKind, ir.voidType, 'loopy', [], [ir.blockKind, body], [], []];
    body.push(b.exprStmt(b.call(ir.voidType, fn)));
    expect(() => flatten(b.module([fn]))).toThrow(/'loopy' depends on itself/);
  });

  it('emits a declaration reached through `use`', () => {
    const declared: ir.RawDecl = [ir.rawDeclKind, ir.voidType, undefined, 'wgsl', ['// declared']];
    const result = flatten(b.module([b.fn(ir.voidType, 'main', [], [[ir.useKind, declared]])]));
    expect(result.code).toMatchInlineSnapshot(`
      "// declared

      fn main() {
      }
      "
    `);
  });
});

describe('names', () => {
  it('counts suffixes per hint, and checks each candidate', () => {
    const hinted = b.privateVar(ir.f32, 'x_1');
    const fns = [b.privateVar(ir.f32, 'x'), b.privateVar(ir.f32, 'x'), b.privateVar(ir.f32, 'x')];
    const main = b.fn(
      ir.voidType,
      'main',
      [],
      [hinted, ...fns].map((v) => b.exprStmt(v)),
    );
    const names = flatten(b.module([main])).declarations.map((d) => d.name);
    expect(names).toStrictEqual(['x_1', 'x', 'x_2', 'x_3', 'main']);
  });

  it('reserves keywords, predeclared names and identifiers spelled by the IR', () => {
    const external: ir.ExternalValueNode = [ir.externalValueKind, ir.f32, 'time'];
    const raw: ir.RawDecl = [
      ir.rawDeclKind,
      ir.voidType,
      undefined,
      'wgsl',
      ['const speed = 1.0; // ignored\n'],
    ];
    const time = b.privateVar(ir.f32, 'time');
    const speed = b.privateVar(ir.f32, 'speed');
    const ignored = b.privateVar(ir.f32, 'ignored');
    const keyword = b.privateVar(ir.f32, 'loop');
    const main = b.fn(
      ir.voidType,
      'main',
      [],
      [external, time, speed, ignored, keyword].map((e) => b.exprStmt(e)),
    );
    const names = flatten(b.module([raw, main])).declarations.map((d) => d.name);
    expect(names).toStrictEqual([undefined, 'time_1', 'speed_1', 'ignored', 'loop_1', 'main']);
  });

  it('gives the same names whatever the order of the roots', () => {
    const helperA = caller('helper', []);
    const helperB = caller('helper', []);
    const a = caller('alpha', [helperA]);
    const z = caller('zeta', [helperB]);
    expect(flatten(b.module([a, z])).code).toBe(flatten(b.module([z, a])).code);
  });

  it('renames only the locals of functions that reference a colliding global', () => {
    const fns = Array.from({ length: 100 }, (_, i) => caller(`f${i}`, []));
    const before = flatten(b.module(fns)).code;
    const result = b.privateVar(ir.f32, 'result');
    const user = b.fn(
      ir.voidType,
      'f50',
      [],
      [b.letDecl(ir.f32, 'result', result), b.exprStmt(result)],
    );
    const after = flatten(b.module([...fns.map((fn, i) => (i === 50 ? user : fn)), result])).code;
    expect(after.match(/result_1/g)).toHaveLength(1);
    // Every other function is printed the same
    const others = (code: string) =>
      code.split('\n\n').filter((d) => !d.includes('fn f50(') && !d.startsWith('var'));
    expect(others(after)).toStrictEqual(others(before));
  });

  it('names 5,000 locals with the same hint in linear time', () => {
    const run = (count: number) => {
      const values = Array.from({ length: count }, () => b.letDecl(ir.f32, 'x', b.f(1)));
      const main = b.fn(ir.voidType, 'main', [], values);
      const start = performance.now();
      const code = flatten(b.module([main])).code;
      return { time: performance.now() - start, code };
    };
    run(5000);
    expect(run(5000).code).toContain('let x_4999 = 1f;');
    // One measurement is noisy when other test files run beside this one, so the fastest of three counts
    const fastest = (count: number) => Math.min(...[0, 1, 2].map(() => run(count).time));
    // Quadratic naming would take 16 times as long
    expect(fastest(20000) / fastest(5000)).toBeLessThan(8);
  });

  it('names parameters and locals per function', () => {
    const p = b.param(ir.f32, 'x');
    const v = b.letDecl(ir.f32, 'x', p);
    const shadow = b.letDecl(ir.f32, 'x', v);
    const fn = b.fn(ir.f32, 'f', [p], [v, b.block(shadow), b.ret(v)]);
    expect(flatten(b.module([fn])).code).toMatchInlineSnapshot(`
      "fn f(x: f32) -> f32 {
        let x_1 = x;
        {
          let x_2 = x_1;
        }
        return x_1;
      }
      "
    `);
  });
});

describe('state', () => {
  it('prints nothing the second time a module is flattened into the same state', () => {
    const state = createFlattenState();
    const module = b.module([caller('main', [caller('helper', [])])]);
    expect(flatten(module, state).declarations).toHaveLength(2);
    const second = flatten(module, state);
    expect(second.code).toBe('');
    expect(second.declarations).toHaveLength(0);
  });

  it('reuses names and reports dependencies on earlier flattenings', () => {
    const state = createFlattenState();
    const helper = caller('helper', []);
    flatten(b.module([helper]), state);
    const other = caller('helper', []);
    const second = flatten(b.module([caller('main', [helper, other])]), state);
    expect(second.declarations.map((d) => d.name)).toStrictEqual(['helper_1', 'main']);
    expect(second.declarations[1]?.deps).toStrictEqual([helper, other]);
    expect(second.declarations[1]?.code).toContain('helper();\n  helper_1();');
  });

  it('leaves the state unchanged when a flattening fails', () => {
    const helper = caller('helper', []);
    const broken: ir.RawDecl = [
      ir.rawDeclKind,
      ir.voidType,
      'broken',
      'glsl',
      ['void ', ir.rawSelf, '() {}'],
    ];
    const failing = b.module([caller('main', [helper, caller('helper', [])]), broken]);
    const next = b.module([caller('main', [caller('helper', [])])]);

    const clean = createFlattenState();
    flatten(b.module([helper]), clean);
    const expected = flatten(next, clean).code;

    const state = createFlattenState();
    flatten(b.module([helper]), state);
    expect(() => flatten(failing, state)).toThrow(/Raw glsl code/);
    expect(flatten(next, state).code).toBe(expected);
  });

  it('lets a linker commit several flattenings as one request', () => {
    const state = createFlattenState();
    const request = state.begin();
    const a = flatten(b.module([caller('a', [])]), request);
    expect(a.declarations).toHaveLength(1);
    // Dropped: nothing reaches the state
    expect(flatten(b.module([caller('a', [])]), state).declarations[0]?.name).toBe('a');

    const retry = state.begin();
    flatten(b.module([caller('a', [])]), retry);
    flatten(b.module([caller('a', [])]), retry);
    retry.commit();
    expect(flatten(b.module([caller('a', [])]), state).declarations[0]?.name).toBe('a_3');
    expect(() => retry.commit()).toThrow(/already committed/);
  });

  it('refuses a flattening started while another one into the same state is printing', () => {
    const state = createFlattenState();
    const inner = b.globalConst(ir.i32, 'item', b.i(2));
    const printer: Printer = {
      ...wgslPrinter,
      declaration(node, ctx) {
        flatten(b.module([inner]), state);
        return wgslPrinter.declaration(node, ctx);
      },
    };
    const outer = b.globalConst(ir.i32, 'item', b.i(1));
    expect(() => flattenWith(printer, b.module([outer]), state)).toThrow(/changed while/);
    // The inner flattening committed, the outer one left nothing
    expect(flatten(b.module([outer, inner]), state).code).toBe('const item_1 = 1i;\n');
  });

  it('refuses to commit a layer into a closed or changed parent', () => {
    const state = createFlattenState();
    const request = state.begin();
    const child = request.begin();
    request.commit();
    expect(() => child.commit()).toThrow(/already committed/);
    const first = state.begin();
    const second = state.begin();
    first.commit();
    expect(() => second.commit()).toThrow(/changed while/);
  });

  it('reports an earlier declaration that raw text spells by its generated name', () => {
    const state = createFlattenState();
    const value = b.globalConst(ir.i32, 'value', b.i(1));
    const name = flatten(b.module([value]), state).declarations[0]?.name as string;
    const raw: ir.RawExprNode = [ir.rawExprKind, ir.i32, 'wgsl', [`${name} + 1i`]];
    const second = flatten(b.module([b.fn(ir.i32, 'f', [], [b.ret(raw)])]), state);
    expect(second.declarations.map((d) => [d.name, d.deps])).toStrictEqual([['f', [value]]]);
  });

  it('refuses diagnostic directives that set one rule to two severities', () => {
    const off: ir.DiagnosticAttributeNode = [ir.diagnosticKind, 'off', 'derivative_uniformity'];
    const error: ir.DiagnosticAttributeNode = [ir.diagnosticKind, 'error', 'derivative_uniformity'];
    expect(() => flatten(b.module([], [off, error]))).toThrow(/already set to 'off'/);
    const state = createFlattenState();
    expect(flatten(b.module([], [off, off]), state).directives).toHaveLength(1);
    expect(flatten(b.module([], [off]), state).directives).toHaveLength(0);
    expect(() => flatten(b.module([], [error]), state)).toThrow(/already set to 'off'/);
  });

  it('prints each directive once per state, deriving enables from the code', () => {
    const state = createFlattenState();
    const half = b.privateVar(ir.f16, 'half');
    const first = flatten(
      b.module(
        [half],
        [
          [ir.enableKind, 'f16'],
          [ir.requiresKind, 'pointer_composite_access'],
        ],
      ),
      state,
    );
    expect(first.directives).toStrictEqual(['enable f16;', 'requires pointer_composite_access;']);
    expect(first.declarations[0]?.enables).toStrictEqual(['f16']);
    const second = flatten(b.module([b.privateVar(ir.f16, 'other')]), state);
    expect(second.directives).toStrictEqual([]);
    expect(second.code).toBe('var<private> other: f16;\n');
  });

  it('stages target data', () => {
    const state = createFlattenState();
    const layer = state.begin();
    layer.setData('helpers', ['a']);
    expect(layer.getData('helpers')).toStrictEqual(['a']);
    expect(state.getData('helpers')).toBeUndefined();
    layer.commit();
    expect(state.getData('helpers')).toStrictEqual(['a']);
  });
});

it('can share names across modules that choose different diagnostic settings', () => {
  const state = createFlattenState();
  const request = state.begin();
  const fn = caller('helper', []);
  flatten(
    { roots: [fn], directives: [[ir.diagnosticKind, 'off', 'derivative_uniformity']] },
    request,
  );
  request.commit({ directives: false });
  expect(state.nameOf(fn)).toBe('helper');
  expect(
    flatten(
      { roots: [fn], directives: [[ir.diagnosticKind, 'error', 'derivative_uniformity']] },
      state,
    ).directives,
  ).toEqual(['diagnostic(error, derivative_uniformity);']);
});

it('distinguishes an inferred call result from a type spelled or requested by the caller', () => {
  const s = b.struct('S', [['a', ir.f32]]);
  const callee = b.fn(s, 'fetchResult', [], [b.ret(b.construct(s, [b.f(1)]))]);
  const read = b.ret(b.member(ir.f32, b.call(s, callee), 'a'));
  const root = b.fn(ir.f32, 'fetchResult', [], [read]);
  const explicit = b.fn(ir.f32, 'explicit', [], [[ir.useKind, s], read]);
  const result = flatten(b.module([root, explicit]));
  const a = result.declarations.find((d) => d.node === root);
  // The callee is named first, the root takes the next free spelling
  expect(a?.name).toBe('fetchResult_1');
  expect(a?.deps).toEqual([s, callee]);
  expect(a?.inferredTypes?.has(s)).toBe(true);
  expect(result.declarations.find((d) => d.node === callee)?.inferredTypes?.size).toBe(0);
  expect(result.declarations.find((d) => d.node === explicit)?.inferredTypes?.has(s)).toBeFalsy();
});
