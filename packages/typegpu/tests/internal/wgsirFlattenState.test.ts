import { describe, expect, it } from 'vitest';
import * as ir from '../../src/wgsir/index.ts';
import { createFlattenState } from '../../src/wgsir/flatten/shared.ts';
import { wgslTarget } from '../../src/wgsir/flatten/wgsl.ts';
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
    const small = run(5000);
    const large = run(20000);
    expect(small.code).toContain('let x_4999 = 1f;');
    // Quadratic naming would take 16 times as long
    expect(large.time / small.time).toBeLessThan(8);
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
