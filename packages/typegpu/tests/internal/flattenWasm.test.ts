import { describe, expect, it } from 'vitest';
import { lowerRaw, parseWgsl } from '../../src/wgsir/parseWgsl.ts';
import * as ir from '../../src/wgsir/index.ts';
import {
  flattenWasm,
  instantiateWasm,
  type WasmOptions,
  type WasmValue,
} from '../../src/wgsir/flattenWasm.ts';

type T = ir.TypeNode;
type E = ir.Expr;
const { f32, f16, u32, i32, bool, voidType } = ir;
const v2 = [ir.vec2Kind, f32] as const;
const v3 = [ir.vec3Kind, f32] as const;
const v4 = [ir.vec4Kind, f32] as const;
const mat3 = [ir.mat3x3Kind, f32] as const;
const lit = (n: number | boolean, t: T = ir.abstractInt): ir.LiteralNode => [ir.literalKind, t, n];
const param = (t: T): ir.ParamDecl => [ir.paramKind, t, 'x', []];
const variable = (t: T, init?: E): ir.VarDecl => [ir.varKind, t, 'x', init];
const block = (...body: ir.Stmt[]): ir.BlockNode => [ir.blockKind, body];
const ret = (value?: E): ir.ReturnNode => [ir.returnKind, value];
const fn = (name: string, type: T, params: ir.ParamDecl[], ...body: ir.Stmt[]): ir.FnDecl => [
  ir.fnKind,
  type,
  name,
  params,
  block(...body),
  [],
  [],
];
const bin = (t: T, op: ir.BinaryOperator, a: E, b: E): E => [ir.binaryKind, t, op, a, b];
const make = (t: T, ...args: E[]): E => [ir.constructKind, t, args];
const builtin = (t: T, name: string, ...args: E[]): E => [ir.builtinCallKind, t, name, args];
const call = (target: ir.FnDecl, ...args: E[]): ir.CallNode => [
  ir.callKind,
  target[1],
  target,
  args,
];
const index = (t: T, a: E, b: E): E => [ir.indexKind, t, a, b];
const member = (t: T, a: E, name: string): E => [ir.memberKind, t, a, name];
const sw = (t: T, a: E, pattern: string): E => [ir.swizzleKind, t, a, pattern];
const ptr = (t: T, space: ir.AddressSpace = 'function'): ir.PtrTypeNode => [
  ir.ptrKind,
  space,
  t,
  'read_write',
];
const addr = (a: E, space?: ir.AddressSpace): E => [ir.addressOfKind, ptr(a[1], space), a];
const globalVar = (name: string, t: T, space: ir.AddressSpace, init?: E): ir.GlobalVarDecl => [
  ir.globalVarKind,
  t,
  name,
  space,
  space === 'uniform' ? 'read' : 'read_write',
  init,
  [],
];
const moduleOf = (...roots: ir.GlobalDecl[]): ir.Module => ({ roots, enables: [] });

function run(roots: ir.GlobalDecl[], options?: WasmOptions) {
  const result = instantiateWasm(moduleOf(...roots), options);
  expect(WebAssembly.validate(result.bytes)).toBe(true);
  return result;
}

function evaluate(e: E, params: ir.ParamDecl[] = [], ...args: WasmValue[]) {
  return run([fn('test', e[1], params, ret(e))]).exports.test!(...args);
}

describe('Wasm scalar ABI', () => {
  it.each([
    [i32, '+', 2147483647, 1, -2147483648],
    [u32, '-', 0, 1, 4294967295],
    [u32, '*', 4294967295, 2, 4294967294],
    [u32, '/', 4294967295, 2, 2147483647],
    [i32, '/', -13, 5, -2],
    [i32, '/', -2147483648, -1, -2147483648],
    [i32, '/', -7, 0, -7],
    [u32, '/', 4000000000, 0, 4000000000],
    [i32, '%', -2147483648, -1, 0],
    [i32, '%', -13, 5, -3],
    [u32, '%', 10, 0, 0],
    [i32, '>>', -1, 33, -1],
    [u32, '>>', 4294967295, 31, 1],
    [i32, '<<', 1, 31, -2147483648],
    [i32, '&', -1, 123, 123],
    [i32, '|', 2, 5, 7],
    [i32, '^', 3, 5, 6],
    [f32, '+', 16777216, 1, 16777216],
    [f32, '%', -7.5, 2, -1.5],
    [f16, '/', 1, 3, Math.fround(1 / 3)],
  ] as const)('type %i: %s(%d, %d)', (t, op, x, y, expected) => {
    const a = param(t),
      b = param(t);
    expect(evaluate(bin(t, op, a, b), [a, b], x, y)).toBe(expected);
  });

  it('distinguishes signed comparisons, booleans and numeric conversions', () => {
    const x = param(u32);
    expect(evaluate(bin(bool, '>', x, lit(2)), [x], 0xffffffff)).toBe(true);
    expect(evaluate([ir.unaryKind, bool, '!', bin(bool, '<=', x, lit(2))], [x], 2)).toBe(false);
    expect(evaluate([ir.unaryKind, i32, '~', lit(1, i32)])).toBe(-2);
    expect(evaluate([ir.unaryKind, f32, '-', lit(0.25, ir.abstractFloat)])).toBe(-0.25);
    expect(evaluate(make(f32, x), [x], 0xffffffff)).toBe(4294967296);
    expect(evaluate(make(u32, lit(-12.4, f32)))).toBe(0);
    expect(evaluate(make(i32, lit(1e20, f32)))).toBe(2147483647);
    expect(evaluate(make(bool, lit(-0.25, f32)))).toBe(true);
  });

  it('uses the surrounding concrete type for literals and broadcasts', () => {
    const v = param(v2);
    const scale = fn('scale', v2, [v], ret(bin(v2, '*', lit(3), v)));
    expect(evaluate(call(scale, make(v2, lit(2), lit(1.5, ir.abstractFloat))))).toEqual([6, 4.5]);
    const vI = [ir.vec3Kind, i32] as const;
    expect(evaluate(bin(vI, '/', make(vI, lit(12)), make(vI, lit(0), lit(-5), lit(3))))).toEqual([
      12, -2, 4,
    ]);
  });

  it('short circuits both logical operators without dropping side effects', () => {
    const n = globalVar('n', i32, 'private', lit(1));
    const bump = fn('bump', bool, [], [ir.incrementKind, n], ret(lit(true, bool)));
    const x = param(bool);
    const test = fn(
      'test',
      i32,
      [x],
      [ir.assignKind, '=', undefined, bin(bool, '&&', x, call(bump))],
      [ir.assignKind, '=', undefined, bin(bool, '||', x, call(bump))],
      ret(n),
    );
    const m = run([test]);
    expect(m.exports.test!(true)).toBe(2);
    expect(m.exports.test!(false)).toBe(3);
  });
});

describe('Wasm composites and calls', () => {
  it.each([false, true])('captures every RHS lane before a swizzle store (simd=%s)', (simd) => {
    const x = param(v4);
    const v = variable(v4, x);
    const swap = fn(
      'swap',
      v4,
      [x],
      v,
      [ir.assignKind, '=', sw(v2, v, 'xy'), sw(v2, v, 'yx')],
      [ir.assignKind, '+=', sw(v2, v, 'ar'), sw(v2, v, 'ra')],
      [ir.assignKind, '*=', sw(v2, v, 'yz'), lit(2)],
      ret(v),
    );
    expect(run([swap], { simd }).get(swap)([1, 2, 3, 4])).toEqual([6, 2, 6, 6]);
  });

  it('evaluates a swizzle index and RHS once, retaining other writes to the same vector', () => {
    const values = globalVar('values', [ir.arrayKind, v4, 1], 'private');
    const v = index(v4, values, lit(0));
    const tick = fn('tick', i32, [], [ir.assignKind, '+=', sw(f32, v, 'w'), lit(1)], ret(lit(0)));
    const rhs = fn(
      'rhs',
      v2,
      [],
      [ir.assignKind, '+=', sw(f32, v, 'z'), lit(10)],
      ret(sw(v2, v, 'xy')),
    );
    const test = fn(
      'test',
      v4,
      [],
      [ir.assignKind, '=', v, make(v4, lit(1), lit(2), lit(3), lit(4))],
      [ir.assignKind, '=', sw(v2, index(v4, values, call(tick)), 'yx'), call(rhs)],
      ret(v),
    );
    expect(run([test]).exports.test!()).toEqual([2, 1, 13, 5]);
  });

  it('uses custom matrix reads and builds with unpadded lanes, also inside records', () => {
    const record: T = [ir.structKind, 'Record', [['m', mat3, []]]];
    const x = param(record);
    const root = fn('root', record, [x], ret(x));
    const { exports } = run([root], {
      boundary: {
        host: { stride: 4 },
        read: (_, arg) =>
          Array.from(
            { length: 9 },
            (_, j) => `${arg}[${Math.floor(j / 3)} * $host.stride + ${j % 3}]`,
          ),
        build: (_, lanes) => `({values: [${lanes.join(', ')}]})`,
      },
    });
    expect(exports.root!({ m: [1, 2, 3, 0, 4, 5, 6, 0, 7, 8, 9, 0] })).toEqual({
      m: { values: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
    });
  });

  it('preserves nested matrix input, validates widths and boxes a single-result struct', () => {
    const m = param(mat3);
    const record: T = [ir.structKind, 'Record', [['flag', bool, []]]];
    const test = fn(
      'test',
      record,
      [m],
      ret(make(record, bin(bool, '==', sw(f32, index(v3, m, lit(1)), 'z'), lit(6)))),
    );
    const runTest = run([test]).get(test);
    expect(
      runTest([
        [1, 2, 3],
        [4, 5, 6],
        [7, 8, 9],
      ]),
    ).toEqual({ flag: true });
    expect(() =>
      runTest([
        [1, 2],
        [4, 5, 6],
        [7, 8, 9],
      ]),
    ).toThrow(/Expected 3 components/);
    expect(() => runTest([1, 2, 3])).toThrow(/Expected 9 components/);
  });

  it('exports only roots, handles collisions and makes vector calls once', () => {
    const n = globalVar('n', u32, 'workgroup');
    const x = param(v2);
    const bump = fn('twice', v2, [x], [ir.incrementKind, n], ret(bin(v2, '*', x, lit(2))));
    const reverse = fn('twice', v4, [x], ret(sw(v4, call(bump, x), 'grrg')));
    const count = fn('twice', u32, [], ret(n));
    const m = run([reverse, count, reverse]);
    expect(Object.keys(m.exports)).toEqual(['twice', 'twice_1']);
    expect(m.exports.twice!([2, 5])).toEqual([10, 4, 4, 10]);
    expect(m.exports.twice_1!()).toBe(1);
    expect((m.instance.exports.twice as CallableFunction)(3, 4)).toEqual([8, 6, 6, 8]);
  });

  it('uses column-major products and transposes non-square matrices', () => {
    const m = param([ir.mat2x3Kind, f32]);
    const n = param([ir.mat3x2Kind, f32]);
    const a = [1, 2, 3, 4, 5, 6],
      b = [2, 1, 1, 0, 3, -1];
    expect(evaluate(bin(v3, '*', m, make(v2, lit(3), lit(2))), [m], a)).toEqual([11, 16, 21]);
    expect(evaluate(bin(v2, '*', make(v3, lit(1)), m), [m], a)).toEqual([6, 15]);
    expect(evaluate(bin(mat3, '*', m, n), [m, n], a, b)).toEqual([6, 9, 12, 1, 2, 3, -1, 1, 3]);
    expect(evaluate(builtin(n[1], 'transpose', m), [m], a)).toEqual([1, 4, 2, 5, 3, 6]);
    expect(evaluate(index(v3, m, lit(1)), [m], a)).toEqual([4, 5, 6]);
    const m3 = make(mat3, ...[1, 2, 3, 4, 5, 6, 7, 8, 10].map((n) => lit(n)));
    expect(evaluate(builtin(f32, 'determinant', m3))).toBe(-3);
  });

  it('scalarizes nested structs and performs parallel assignment', () => {
    const inner: T = [
      ir.structKind,
      'Inner',
      [
        ['p', v2, []],
        ['tag', u32, []],
      ],
    ];
    const record: T = [
      ir.structKind,
      'Outer',
      [
        ['inner', inner, []],
        ['ok', bool, []],
      ],
    ];
    const p = param(record),
      copy = variable(record, p);
    const pos = member(v2, member(inner, copy, 'inner'), 'p');
    const swap = fn(
      'swap',
      record,
      [p],
      copy,
      [ir.assignKind, '=', pos, sw(v2, pos, 'yx')],
      [ir.assignKind, '+=', sw(f32, pos, 'y'), lit(1)],
      ret(copy),
    );
    const id = fn('id', record, [p], ret(call(swap, p)));
    expect(run([id]).exports.id!({ inner: { p: [2, 7], tag: 0xffffffff }, ok: true })).toEqual({
      inner: { p: [7, 3], tag: 0xffffffff },
      ok: true,
    });
  });
});

describe('Wasm structured control flow', () => {
  it('targets the right loop through a switch, if and nested while', () => {
    const i = variable(i32, lit(0)),
      j = variable(i32),
      total = variable(i32);
    const add = (n: number): ir.AssignNode => [ir.assignKind, '+=', total, lit(n)];
    const main = fn(
      'test',
      i32,
      [],
      total,
      [
        ir.forKind,
        i,
        bin(bool, '<', i, lit(6)),
        [ir.incrementKind, i],
        block(
          [
            ir.switchKind,
            i,
            [
              [[lit(0), lit(2)], block(ir.continueStmt)],
              [[lit(1)], block(add(4), ir.breakStmt)],
              [[lit(3)], block(add(7))],
              [[undefined], block(add(1))],
            ],
          ],
          j,
          [
            ir.whileKind,
            bin(bool, '<', j, lit(5)),
            block(
              [ir.incrementKind, j],
              [
                ir.ifKind,
                bin(bool, '==', j, lit(1)),
                block(ir.continueStmt),
                [ir.ifKind, bin(bool, '==', j, lit(4)), block(ir.breakStmt)],
              ],
              add(10),
            ),
          ],
        ),
      ],
      ret(total),
    );
    const m = run([main]);
    expect(m.exports.test!()).toBe(93);
    expect(m.bytes).toContain(0x0e);
  });

  it('handles sparse cases and loop continuing with break-if', () => {
    const i = variable(i32, lit(4)),
      n = variable(i32);
    const main = fn(
      'test',
      i32,
      [],
      i,
      n,
      [
        ir.loopKind,
        block([
          ir.switchKind,
          i,
          [
            [[lit(-200), lit(3)], block(ir.continueStmt)],
            [[undefined], block([ir.assignKind, '+=', n, i])],
          ],
        ]),
        block([ir.decrementKind, i], [ir.breakIfKind, bin(bool, '==', i, lit(0))]),
      ],
      ret(n),
    );
    expect(run([main]).exports.test!()).toBe(7);
  });
});

describe('Wasm memory', () => {
  it('spills address-taken locals and keeps aliases live across direct calls', () => {
    const p = param(ptr(f32));
    const value: E = [ir.derefKind, f32, p];
    const factor: ir.GlobalConstDecl = [ir.globalConstKind, f32, 'factor', lit(3)];
    const multiply = fn('multiply', voidType, [p], [ir.assignKind, '*=', value, factor], ret());
    const x = variable(v2, make(v2, lit(4), lit(7)));
    const ref: ir.LetDecl = [ir.letKind, ptr(f32), 'ref', addr(sw(f32, x, 'y'))];
    const scalar = variable(f32, lit(2));
    const test = fn(
      'test',
      v2,
      [],
      x,
      ref,
      scalar,
      call(multiply, ref),
      call(multiply, addr(scalar)),
      [ir.assignKind, '+=', sw(f32, x, 'x'), scalar],
      ret(x),
    );
    const m = run([test]);
    expect(m.exports.test!()).toEqual([10, 21]);
    expect(m.exports.test!()).toEqual([10, 21]);
  });

  it('indexes temporary vectors, array parameters, locals and matrices dynamically', () => {
    const array: T = [ir.arrayKind, v3, 3];
    const i = param(u32),
      a = param(array);
    const copy = variable(array, a),
      m = variable(mat3);
    const test = fn(
      'test',
      v3,
      [a, i],
      copy,
      m,
      [ir.assignKind, '=', index(v3, m, i), index(v3, copy, i)],
      [
        ir.assignKind,
        '+=',
        index(f32, index(v3, m, i), i),
        index(f32, make(v3, lit(4), lit(5), lit(6)), i),
      ],
      ret(index(v3, m, i)),
    );
    const mod = run([test]);
    const input = [
      [1, 2, 3],
      [4, 5, 6],
      [7, 8, 9],
    ];
    expect(mod.exports.test!(input, 1)).toEqual([4, 10, 6]);
    expect(() => mod.exports.test!(input, 3)).toThrow(WebAssembly.RuntimeError);
    expect(mod.exports.test!(input, 2)).toEqual([7, 8, 15]);
  });

  it('unwinds a spilled frame after a discard and on early return', () => {
    const go = param(bool);
    const arr = variable([ir.arrayKind, u32, 10]);
    const test = fn('test', voidType, [go], [ir.ifKind, go, block(ret())], arr, ir.discardStmt);
    const m = run([test]);
    const stack = m.instance.exports.__stack as WebAssembly.Global;
    const start = stack.value;
    (m.instance.exports.test as CallableFunction)(1);
    expect(stack.value).toBe(start);
    expect(() => m.exports.test!(false)).toThrow(WebAssembly.RuntimeError);
    expect(stack.value).toBe(start);
  });

  it('lays out aligned members, padded columns and half floats in shared bytes', () => {
    const data: T = [
      ir.structKind,
      'Data',
      [
        ['id', u32, [[ir.sizeKind, 16]]],
        ['axis', v3, [[ir.alignKind, 32]]],
        ['w', f32, []],
        ['basis', mat3, []],
        ['weights', [ir.arrayKind, f16, 3], []],
      ],
    ];
    const input = globalVar('input', data, 'uniform');
    const output = globalVar('output', data, 'storage');
    const item = member([ir.arrayKind, f16, 3], output, 'weights');
    const main = fn(
      'test',
      v3,
      [],
      [ir.assignKind, '=', output, input],
      [ir.assignKind, '=', index(f16, item, lit(1)), lit(1.5, ir.abstractFloat)],
      ret(index(v3, member(mat3, output, 'basis'), lit(2))),
    );
    const m = run([main]);
    const src = m.buffers.input!,
      dst = m.buffers.output!;
    expect(src.size).toBe(128);
    expect(dst.offset % 32).toBe(0);
    expect(dst.layout.fields!.map((x) => x.offset)).toEqual([0, 32, 44, 48, 96]);
    const view = new DataView(m.memory.buffer);
    view.setUint32(src.offset, 42, true);
    view.setUint16(src.offset + 96, 0x0001, true);
    view.setUint16(src.offset + 100, 0x8000, true);
    new Float32Array(m.memory.buffer, src.offset + 80, 3).set([7, 8, 9]);
    expect(m.exports.test!()).toEqual([7, 8, 9]);
    expect(view.getUint32(dst.offset, true)).toBe(42);
    expect(view.getUint16(dst.offset + 96, true)).toBe(1);
    expect(view.getUint16(dst.offset + 98, true)).toBe(0x3e00);
    expect(view.getUint16(dst.offset + 100, true)).toBe(0x8000);
  });

  it('looks up runtime array lengths through pointer parameters without clobbering a struct header', () => {
    const arr: T = [ir.arrayKind, v3, 0];
    const record: T = [
      ir.structKind,
      'Record',
      [
        ['stamp', v4, []],
        ['items', arr, []],
      ],
    ];
    const first = globalVar('first', record, 'storage');
    const second = globalVar('second', arr, 'storage');
    const items = member(arr, first, 'items');
    const p = param(ptr(arr, 'storage'));
    const size = fn('size', u32, [p], ret(builtin(u32, 'arrayLength', p)));
    const length = call(size, addr(items, 'storage'));
    const last = index(v3, items, bin(u32, '-', length, lit(1)));
    const main = fn(
      'test',
      u32,
      [],
      [ir.assignKind, '+=', last, make(v3, lit(1))],
      ret(bin(u32, '+', length, call(size, addr(second, 'storage')))),
    );
    const m = run([main], { lengths: { first: 4, second: 2 } });
    const a = m.buffers.first!;
    expect(a.size).toBe(80);
    expect(m.buffers.second!.size).toBe(32);
    const values = new Float32Array(m.memory.buffer, a.offset, 20);
    values[3] = 9;
    values.set([1, 2, 3], 16);
    expect(m.exports.test!()).toBe(6);
    expect(values.slice(16, 19)).toEqual(new Float32Array([2, 3, 4]));
    new DataView(m.memory.buffer).setUint32(a.lengthOffset!, 1, true);
    expect(m.exports.test!()).toBe(3);
    expect(values[3]).toBe(9);
    expect(values[4]).toBe(1);
    expect(() => flattenWasm(moduleOf(first))).toThrow(/lengths/);
  });

  it('supports overrides and zeroes function arrays on each loop iteration', () => {
    const n: ir.OverrideDecl = [ir.overrideKind, u32, 'n', lit(2), []];
    const a = variable([ir.arrayExprKind, u32, n]);
    const i = variable(u32),
      total = variable(u32);
    const item = index(u32, a, i);
    const test = fn(
      'test',
      u32,
      [],
      total,
      [
        ir.forKind,
        i,
        bin(bool, '<', i, n),
        [ir.incrementKind, i],
        block(
          a,
          [ir.assignKind, '+=', total, item],
          [ir.assignKind, '=', index(u32, a, lit(2)), lit(42)],
        ),
      ],
      ret(total),
    );
    expect(run([test], { overrides: { n: 4 } }).exports.test!()).toBe(0);
  });
});

describe('Wasm builtins', () => {
  it('imports only used Math functions, deduplicated across definitions', () => {
    const x = param(f32);
    const sin = fn('sin', f32, [x], ret(builtin(f32, 'sin', x)));
    const test = fn(
      'test',
      f32,
      [x],
      ret(builtin(f32, 'atan2', call(sin, x), builtin(f32, 'sin', x))),
    );
    const m = run([test]);
    expect(
      WebAssembly.Module.imports(new WebAssembly.Module(m.bytes))
        .map((x) => x.name)
        .toSorted(),
    ).toEqual(['atan2', 'sin']);
    expect(m.exports.test!(1)).toBeCloseTo(Math.PI / 4, 6);
  });

  it.each([
    ['abs', -2, 2],
    ['ceil', 1.25, 2],
    ['floor', -1.25, -2],
    ['round', 2.5, 2],
    ['round', 3.5, 4],
    ['trunc', -1.5, -1],
    ['sqrt', 4, 2],
    ['inverseSqrt', 16, 0.25],
    ['sin', 1, Math.sin(1)],
    ['cos', 1, Math.cos(1)],
    ['tan', 1, Math.tan(1)],
    ['log', 2, Math.log(2)],
    ['exp', 1, Math.E],
    ['exp2', 3, 8],
    ['degrees', Math.PI, 180],
    ['radians', 90, Math.PI / 2],
    ['sign', -5, -1],
    ['fract', -1.25, 0.75],
    ['saturate', 1.5, 1],
  ] as const)('%s(%d)', (name, x, y) => {
    expect(evaluate(builtin(f32, name, lit(x, f32)))).toBeCloseTo(y, 5);
  });

  it('uses absolute value for scalar lengths and distances without squaring', () => {
    expect(evaluate(builtin(f32, 'length', lit(-(2 ** -149), f32)))).toBe(2 ** -149);
    expect(evaluate(builtin(f32, 'distance', lit(0, f32), lit(2 ** 100, f32)))).toBe(2 ** 100);
  });

  it('materializes abstract arithmetic only after evaluating the expression', () => {
    const module = parseWgsl(`
      fn test() -> vec4f {
        const x = vec2(5, -3) / vec2(2);
        return vec4f(x, 16777217.0 - 16777216.0, f32((~3) & 7));
      }
    `);
    expect(instantiateWasm(module).exports.test!()).toEqual([2, -1, 1, 4]);
  });

  it('uses integer opcodes for abstract builtin results and signed shifts', () => {
    const module = parseWgsl(`
      fn test() -> vec2f { return vec2f(min(3, 5) / 2, (-4) >> (1u + 0u)); }
    `);
    expect(instantiateWasm(module).exports.test!()).toEqual([1, -2]);
  });

  it('compares vector and scalar builtin results with JS references', () => {
    const a = make(v3, lit(1), lit(2), lit(2)),
      b = make(v3, lit(0), lit(1), lit(0));
    const flag = bin([ir.vec3Kind, bool], '>', a, lit(1));
    expect(evaluate(builtin(bool, 'any', flag))).toBe(true);
    expect(evaluate(builtin(bool, 'all', flag))).toBe(false);
    expect(evaluate(builtin(v3, 'select', a, b, flag))).toEqual([1, 1, 0]);
    expect(evaluate(builtin(f32, 'dot', a, b))).toEqual(2);
    expect(evaluate(builtin(v3, 'cross', a, b))).toEqual([-2, 0, 1]);
    expect(evaluate(builtin(f32, 'length', a))).toBe(3);
    expect(evaluate(builtin(f32, 'distance', a, b))).toBeCloseTo(Math.sqrt(6));
    expect(evaluate(builtin(v3, 'normalize', a))).toEqual([1 / 3, 2 / 3, 2 / 3].map(Math.fround));
    expect(evaluate(builtin(v3, 'reflect', a, b))).toEqual([1, -2, 2]);
    expect(evaluate(builtin(v3, 'refract', a, b, lit(1)))).toEqual([1, -2, 2]);
    expect(evaluate(builtin(v3, 'faceForward', a, b, a))).toEqual([-1, -2, -2]);
    expect(evaluate(builtin(v3, 'mix', a, b, lit(0.5, ir.abstractFloat)))).toEqual([0.5, 1.5, 1]);
    expect(evaluate(builtin(v3, 'fma', a, b, a))).toEqual([1, 4, 2]);
    expect(evaluate(builtin(f32, 'step', lit(2), lit(2)))).toBe(1);
    expect(evaluate(builtin(f32, 'smoothstep', lit(0), lit(2), lit(1)))).toBe(0.5);
    expect(evaluate(builtin(i32, 'clamp', lit(-10, i32), lit(-3), lit(4)))).toBe(-3);
    expect(evaluate(builtin(f32, 'pow', lit(2), lit(3)))).toBe(8);
    expect(evaluate(builtin(f32, 'copysign', lit(1), lit(-1)))).toBe(-1);
  });

  it('handles signed bit fields, clamped counts and bit reinterpretation', () => {
    const bits = (name: string, x: number, ...args: number[]) =>
      evaluate(builtin(u32, name, lit(x, u32), ...args.map((n) => lit(n, u32))));
    expect(bits('countLeadingZeros', 0)).toBe(32);
    expect(bits('countTrailingZeros', 16)).toBe(4);
    expect(bits('countOneBits', 0xdeadbeef)).toBe(24);
    expect(bits('reverseBits', 0x13)).toBe(0xc8000000);
    expect(bits('firstLeadingBit', 0)).toBe(0xffffffff);
    expect(bits('firstTrailingBit', 0)).toBe(0xffffffff);
    expect(evaluate(builtin(i32, 'firstLeadingBit', lit(-9, i32)))).toBe(3);
    expect(evaluate(builtin(i32, 'extractBits', lit(0xe0, i32), lit(4), lit(4)))).toBe(-2);
    expect(bits('extractBits', 0xffffffff, 33, 1)).toBe(0);
    expect(bits('extractBits', 0xffffffff, 30, 40)).toBe(3);
    expect(bits('insertBits', 0xf00f, 0x42, 4, 8)).toBe(0xf42f);
    expect(bits('insertBits', 0x12, 0xff, 35, 3)).toBe(0x12);
    expect(bits('insertBits', 0, 0xdeadbeef, 0, 32)).toBe(0xdeadbeef);
    expect(evaluate(builtin(u32, 'bitcast', lit(-1, f32)))).toBe(0xbf800000);
    expect(evaluate(builtin(f32, 'bitcast', lit(0x40000000, u32)))).toBe(2);
    const halfPair = builtin([ir.vec2Kind, f16], 'bitcast', lit(0xc0003c00, u32));
    expect(evaluate(halfPair)).toEqual([1, -2]);
    expect(evaluate(builtin(u32, 'bitcast', halfPair))).toBe(0xc0003c00);
  });
});

it('rejects raw WGSL, texture operations and derivatives at flatten time', () => {
  for (const root of [
    [ir.rawDeclKind, voidType, 'raw', ['fn raw() {}']],
    fn('test', voidType, [], [ir.rawStmtKind, ['return;']]),
    fn('test', f32, [], ret([ir.rawExprKind, f32, ['1.0']])),
  ] satisfies ir.GlobalDecl[]) {
    expect(() => flattenWasm(moduleOf(root))).toThrow(/WGSL parser/);
  }
  for (const name of ['textureLoad', 'dpdx', 'fwidth']) {
    expect(() =>
      flattenWasm(moduleOf(fn('test', f32, [], ret(builtin(f32, name, lit(1, f32)))))),
    ).toThrow(/not available on the CPU/);
  }
});

it('runs WGSL text after lowering raw declarations', () => {
  const raw: ir.RawDecl = [
    ir.rawDeclKind,
    v2,
    'rotate',
    ['fn rotate(p: vec2f) -> vec2f { return vec2f(-p.y, p.x) * 2.0; }'],
  ];
  const m = instantiateWasm(lowerRaw(moduleOf(raw)));
  expect(WebAssembly.validate(m.bytes)).toBe(true);
  expect(m.exports.rotate!([2, 4])).toEqual([-8, 4]);
});

it('keeps the scalar ABI for packed vec4f and mat4x4f expressions', () => {
  const mat = [ir.mat4x4Kind, f32] as const;
  const matrix = globalVar('matrix', mat, 'uniform');
  const output = globalVar('out', v4, 'storage');
  const x = param(v4);
  const a = variable(mat, matrix);
  const v = variable(v4, bin(v4, '+', bin(v4, '*', a, x), make(v4, lit(1))));
  const test = fn(
    'test',
    v4,
    [x],
    a,
    v,
    [ir.assignKind, '*=', sw(f32, v, 'x'), lit(2)],
    [ir.assignKind, '=', index(f32, v, lit(2)), lit(5)],
    [ir.assignKind, '=', output, bin(v4, '/', bin(v4, '-', v, x), lit(2))],
    ret(output),
  );
  for (const simd of [false, true]) {
    const m = run([test], { simd });
    new Float32Array(m.memory.buffer, m.buffers.matrix!.offset, 16).set([
      2, 0, 0, 0, 0, 3, 0, 0, 0, 0, 4, 0, 0, 0, 0, 5,
    ]);
    expect(m.exports.test!([1, 2, 3, 4])).toEqual([2.5, 2.5, 1, 8.5]);
    expect([...new Float32Array(m.memory.buffer, m.buffers.out!.offset, 4)]).toEqual([
      2.5, 2.5, 1, 8.5,
    ]);
    if (simd) expect(m.bytes).toContain(0xfd);
  }
});

it('separates local assertions, contextual constants and dynamically indexed swizzles', () => {
  const k: ir.ConstDecl = [ir.constKind, ir.abstractInt, 'k', lit(3)];
  const p = param(v3),
    n = param(u32);
  const test = fn(
    'test',
    f32,
    [p, n],
    k,
    [ir.constAssertKind, bin(bool, '==', k, lit(3))],
    ir.blankLineStmt,
    ret(bin(f32, '+', index(f32, sw(v2, p, 'zy'), n), k)),
  );
  expect(run([test]).exports.test!([4, 5, 6], 0)).toEqual(9);
  expect(() => run([[ir.constAssertKind, lit(false, bool)]])).toThrow(WebAssembly.RuntimeError);
});

it('handles multi-field numeric builtins and signed packed integer dot products', () => {
  const x = make(v2, lit(-7.5, f32), lit(2 ** -149, f32));
  const parts: T = [
    ir.intrinsicTypeKind,
    [
      ir.structKind,
      'frexp',
      [
        ['fract', v2, []],
        ['exp', [ir.vec2Kind, i32], []],
      ],
    ],
  ];
  expect(evaluate(builtin(parts, 'frexp', x))).toEqual({ fract: [-0.9375, 0.5], exp: [3, -148] });
  expect(evaluate(builtin(parts, 'frexp', make(v2, lit(Infinity, f32), lit(NaN, f32))))).toEqual({
    fract: [Infinity, NaN],
    exp: [0, 0],
  });
  expect(evaluate(builtin(f32, 'ldexp', lit(0.5, f32), lit(-148)))).toBe(2 ** -149);
  expect(evaluate(builtin(f32, 'ldexp', lit(-0.75, f32), lit(3)))).toBe(-6);
  const split: T = [
    ir.intrinsicTypeKind,
    [
      ir.structKind,
      'modf',
      [
        ['fract', f32, []],
        ['whole', f32, []],
      ],
    ],
  ];
  expect(evaluate(builtin(split, 'modf', lit(-3.75, f32)))).toEqual({ fract: -0.75, whole: -3 });
  expect(evaluate(builtin(split, 'modf', lit(-1, f32)))).toEqual({ fract: 0, whole: -1 });
  expect(evaluate(builtin(i32, 'dot4I8Packed', lit(0x0102ff00, u32), lit(0x01020304, u32)))).toBe(
    2,
  );
  expect(evaluate(builtin(u32, 'dot4U8Packed', lit(0x0102ff00, u32), lit(0x01020304, u32)))).toBe(
    770,
  );
});

it('copies and clears large fixed arrays without expanding them into locals', () => {
  const size = 65536;
  const array: T = [ir.arrayKind, u32, size];
  const input = globalVar('input', array, 'storage');
  const output = globalVar('output', array, 'storage');
  const local = variable(array, input);
  const test = fn(
    'copy',
    voidType,
    [],
    local,
    [ir.assignKind, '=', input, make(array)],
    [ir.assignKind, '=', output, local],
  );
  const m = run([test]);
  const src = new Uint32Array(m.memory.buffer, m.buffers.input!.offset, size);
  const dst = new Uint32Array(m.memory.buffer, m.buffers.output!.offset, size);
  src[size - 1] = 42;
  m.exports.copy!();
  expect(src[size - 1]).toBe(0);
  expect(dst[size - 1]).toBe(42);
  expect(m.bytes.length).toBeLessThan(512);
});
