import { describe, expect, it } from 'vitest';
import { lowerRaw, parseWgsl } from '../../src/wgsir/parseWgsl.ts';
import * as ir from '../../src/wgsir/index.ts';
import { compileJs, flattenJs, type JsOptions } from '../../src/wgsir/flattenJs.ts';

const { f32, f16, u32, i32, bool, voidType } = ir;
const v2 = [ir.vec2Kind, f32] as const;
const v3 = [ir.vec3Kind, f32] as const;
const v4 = [ir.vec4Kind, f32] as const;
const m2 = [ir.mat2x2Kind, f32] as const;
const m23 = [ir.mat2x3Kind, f32] as const;
const m32 = [ir.mat3x2Kind, f32] as const;
const lit = (value: number | boolean, type: ir.TypeNode = i32): ir.LiteralNode => [
  ir.literalKind,
  type,
  value,
];
const f = (value: number) => lit(value, f32);
const u = (value: number) => lit(value, u32);
const param = (t: ir.TypeNode, name = 'x'): ir.ParamDecl => [ir.paramKind, t, name, []];
const variable = (t: ir.TypeNode, init?: ir.Expr): ir.VarDecl => [ir.varKind, t, 'x', init];
const block = (...body: ir.Stmt[]): ir.BlockNode => [ir.blockKind, body];
const ret = (value?: ir.Expr): ir.ReturnNode => [ir.returnKind, value];
const fn = (
  name: string,
  params: ir.ParamDecl[],
  result: ir.TypeNode,
  ...body: ir.Stmt[]
): ir.FnDecl => [ir.fnKind, result, name, params, block(...body), [], []];
const call = (callee: ir.FnDecl, ...args: ir.Expr[]): ir.CallNode => [
  ir.callKind,
  callee[1],
  callee,
  args,
];
const op = (a: ir.Expr, token: ir.BinaryOperator, b: ir.Expr, type = a[1]): ir.BinaryNode => [
  ir.binaryKind,
  type,
  token,
  a,
  b,
];
const make = (type: ir.TypeNode, ...args: ir.Expr[]): ir.ConstructNode => [
  ir.constructKind,
  type,
  args,
];
const builtin = (type: ir.TypeNode, name: string, ...args: ir.Expr[]): ir.BuiltinCallNode => [
  ir.builtinCallKind,
  type,
  name,
  args,
];
const at = (type: ir.TypeNode, x: ir.Expr, i: ir.Expr): ir.IndexNode => [ir.indexKind, type, x, i];
const field = (type: ir.TypeNode, x: ir.Expr, name: string): ir.MemberNode => [
  ir.memberKind,
  type,
  x,
  name,
];
const sw = (type: ir.TypeNode, x: ir.Expr, name: string): ir.SwizzleNode => [
  ir.swizzleKind,
  type,
  x,
  name,
];
const set = (x: ir.Expr, y: ir.Expr, token: ir.AssignmentOperator = '='): ir.AssignNode => [
  ir.assignKind,
  token,
  x,
  y,
];
const mod = (...roots: ir.GlobalDecl[]): ir.Module => ({ roots, enables: [] });
const run = (func: ir.FnDecl, options?: JsOptions) => compileJs(mod(func), options).get(func);
const value = (expr: ir.Expr, options?: JsOptions) =>
  run(fn('test', [], expr[1], ret(expr)), options)();
const vec = (...numbers: number[]) => make([v2, v3, v4][numbers.length - 2]!, ...numbers.map(f));

describe('JS scalars', () => {
  it('rounds each f32 operation unless disabled, and f16 even in fast mode', () => {
    const x = param(f32);
    const func = fn('cancel', [x], f32, ret(op(op(x, '+', f(1)), '-', x)));
    expect(run(func)(2 ** 24)).toBe(0);
    expect(run(func, { exactF32: false })(2 ** 24)).toBe(1);
    expect(value(lit(1.0001, f16), { exactF32: false })).toBe(1);
    expect(value(op(lit(2048, f16), '+', lit(1, f16)))).toBe(2048);
    expect(value(op(lit(7, ir.abstractInt), '/', lit(2, ir.abstractInt)))).toBe(3);
    expect(value(lit(1.000000001, ir.abstractFloat))).toBe(1.000000001);
  });

  it('wraps, reinterprets integers and clamps float conversions', () => {
    expect(value(op(lit(2147483647), '+', lit(1)))).toBe(-2147483648);
    expect(value(op(u(0), '-', u(1)))).toBe(4294967295);
    expect(value(op(u(0xffffffff), '*', u(0xffffffff)))).toBe(1);
    expect(value(op(lit(2147483647), '*', lit(2147483647)))).toBe(1);
    expect(value(make(u32, lit(-1)))).toBe(4294967295);
    expect(value(make(u32, f(-1)))).toBe(0);
    expect(value(make(i32, f(1e20)))).toBe(2147483647);
    expect(value(make(bool, f(0)))).toBe(false);
    expect(value(make(f32, lit(true, bool)), { exactF32: false })).toBe(1);
  });

  it('implements runtime integer division, remainder and masked shifts', () => {
    for (const t of [i32, u32] as const) {
      const a = param(t),
        b = param(t);
      const div = run(fn('div', [a, b], t, ret(op(a, '/', b))));
      const rem = run(fn('rem', [a, b], t, ret(op(a, '%', b))));
      expect(div(17, 0)).toBe(17);
      expect(rem(17, 0)).toBe(0);
      if (t === i32) {
        expect(div(-17, 3)).toBe(-5);
        expect(rem(-17, 3)).toBe(-2);
        expect(div(-2147483648, -1)).toBe(-2147483648);
        expect(rem(-2147483648, -1)).toBe(0);
      } else {
        expect(div(4294967295, 2)).toBe(2147483647);
      }
    }
    expect(value(op(u(0xffffffff), '>>', u(33)))).toBe(2147483647);
    expect(value(op(lit(-8), '>>', u(1)))).toBe(-4);
    expect(value(op(lit(1), '<<', u(31)))).toBe(-2147483648);
    expect(value(op(f(-5.5), '%', f(2)))).toBe(-1.5);
    expect(value(op(op(u(3), '&', u(1)), '^', u(5)))).toBe(4);
    expect(value([ir.unaryKind, u32, '~', u(0)])).toBe(4294967295);
    expect(value([ir.unaryKind, i32, '-', lit(-2147483648)])).toBe(-2147483648);
    expect(value([ir.unaryKind, bool, '!', lit(true, bool)])).toBe(false);
    expect(value(op(lit(false, bool), '|', lit(true, bool)))).toBe(true);
  });

  it('preserves side effects in short-circuit expressions, phony assignments and select', () => {
    const n: ir.GlobalVarDecl = [ir.globalVarKind, i32, 'n', 'private', undefined, undefined, []];
    const hit = fn('hit', [], bool, [ir.incrementKind, n], ret(lit(true, bool)));
    const main = fn(
      'main',
      [],
      i32,
      [ir.assignKind, '=', undefined, op(lit(false, bool), '&&', call(hit))],
      [ir.assignKind, '=', undefined, op(lit(true, bool), '||', call(hit))],
      [ir.assignKind, '=', undefined, op(lit(false, bool), '||', call(hit))],
      builtin(bool, 'select', call(hit), call(hit), lit(true, bool)),
      ret(n),
    );
    expect(run(main)()).toBe(3);
  });
});

describe('JS aggregates and calls', () => {
  it('scalarizes constructors, swizzles and simultaneous updates', () => {
    const x = param(v3, 'color');
    const y = variable(v3, x);
    const main = fn(
      'paint',
      [x],
      v4,
      y,
      set(y, sw(v3, y, 'bgr')),
      set(sw(v2, y, 'xy'), sw(v2, y, 'yx')),
      set(sw(f32, y, 'z'), f(4), '*='),
      ret(make(v4, op(y, '+', make(v3, f(1))), f(0))),
    );
    const js = compileJs(mod(main));
    expect(js.functions.paint!(new Float32Array([1, 2, 3]))).toEqual([3, 4, 5, 0]);
    expect(js.declarations[0]!.code).toMatch(/color\$\d+_0, .*color\$\d+_1, .*color\$\d+_2/);
    expect(run(main, { typedArrays: true })([1, 2, 3])).toEqual(new Float32Array([3, 4, 5, 0]));
  });

  it('multiplies non-square matrices on both sides, column-major', () => {
    const a = param(m23),
      b = param(m32);
    const data = [1, 2, 3, 4, 5, 6];
    expect(run(fn('mv', [a], v3, ret(op(a, '*', vec(2, 3), v3))))(data)).toEqual([14, 19, 24]);
    expect(run(fn('vm', [a], v2, ret(op(vec(1, 2, 3), '*', a, v2))))(data)).toEqual([14, 32]);
    expect(run(fn('mm', [b, a], m2, ret(op(b, '*', a, m2))))(data, data)).toEqual([22, 28, 49, 64]);
    expect(run(fn('t', [a], m32, ret(builtin(m32, 'transpose', a))))(data)).toEqual([
      1, 4, 2, 5, 3, 6,
    ]);
    expect(value(builtin(f32, 'determinant', make(m2, vec(1, 2), vec(3, 4))))).toBe(-2);
    const m4 = [ir.mat4x4Kind, f32] as const;
    expect(
      value(
        builtin(
          f32,
          'determinant',
          make(m4, vec(2, 0, 0, 0), vec(3, 1, 0, 0), vec(4, 5, 3, 0), vec(6, 7, 2, 4)),
        ),
      ),
    ).toBe(24);
  });

  it('supports dynamic reads and writes to local vectors, matrices and arrays', () => {
    const i = param(u32);
    const m = variable(m2);
    const col = at(v2, m, i);
    const arr = variable([ir.arrayKind, v2, 3]);
    const big = variable([ir.arrayKind, i32, 1024]);
    const func = fn(
      'main',
      [i],
      v2,
      m,
      arr,
      big,
      set(col, vec(2, 3)),
      set(at(f32, col, i), f(4), '+='),
      set(at(v2, arr, i), col),
      set(at(i32, big, i), lit(2)),
      ret(op(at(v2, arr, i), '*', make(f32, at(i32, big, i)))),
    );
    expect(run(func)(0)).toEqual([12, 6]);
    expect(run(func)(1)).toEqual([4, 14]);
  });

  it('returns nested structs and arrays without aliasing the next call', () => {
    const point: ir.StructTypeNode = [
      ir.structKind,
      'Point',
      [
        ['xy', v2, []],
        ['id', u32, []],
        ['ok', bool, []],
      ],
    ];
    const pair = [ir.arrayKind, point, 2] as const;
    const input = param(pair);
    const p = variable(point, at(point, input, u(1)));
    const transform = fn(
      'transform',
      [input],
      point,
      p,
      set(field(v2, p, 'xy'), vec(1, 2), '+='),
      [ir.incrementKind, field(u32, p, 'id')],
      set(field(bool, p, 'ok'), lit(true, bool)),
      ret(p),
    );
    const a = param(pair),
      b = param(pair);
    const main = fn('pair', [a, b], pair, ret(make(pair, call(transform, a), call(transform, b))));
    const js = compileJs(mod(main));
    const one = { xy: [0, 1], id: 5, ok: false };
    const two = { xy: [4, 2], id: 0xffffffff, ok: false };
    const result = js.get(main)([one, two], [two, one]);
    js.get(transform)([two, one]);
    expect(result).toEqual([
      { xy: [5, 4], id: 0, ok: true },
      { xy: [1, 3], id: 6, ok: true },
    ]);
    expect(two.ok).toBe(false);
  });

  it('inlines small helpers and preserves identity with duplicate and reserved hints', () => {
    const x = param(v2, 'for');
    const scale = fn('class', [x], v2, ret(op(x, '*', f(2))));
    const main = fn('class', [x], v2, ret(op(call(scale, x), '+', x)));
    const other = fn('9!', [x], v2, ret(x));
    const js = compileJs(mod(main, other));
    expect(js.get(main)([1, 2])).toEqual([3, 6]);
    expect(js.get(scale)([2, 3])).toEqual([4, 6]);
    expect(Object.keys(js.functions).toSorted()).toEqual(['_9_', '_class', '_class_1']);
    expect(js.code).toBe(flattenJs(mod(main, other)).code);
  });

  it('keeps a pointer to the original element after the index changes', () => {
    const ptr = [ir.ptrKind, 'function', f32, 'read_write'] as const;
    const p = param(ptr);
    const bump = fn('bump', [p], voidType, set([ir.derefKind, f32, p], f(1), '+='), ret());
    const i = variable(u32);
    const v = variable(v2, vec(3, 4));
    const saved: ir.LetDecl = [ir.letKind, ptr, 'saved', [ir.addressOfKind, ptr, at(f32, v, i)]];
    const main = fn('main', [], v2, v, i, saved, [ir.incrementKind, i], call(bump, saved), ret(v));
    expect(run(main)()).toEqual([4, 4]);
  });
});

describe('JS control flow and globals', () => {
  it('updates on continue from switch, with no case fallthrough', () => {
    const i = variable(i32);
    const total = variable(i32);
    const choose: ir.SwitchNode = [
      ir.switchKind,
      i,
      [
        [[lit(0), lit(2)], block(ir.continueStmt)],
        [[lit(1)], block(set(total, lit(10), '+='))],
        [[lit(3)], block(ir.breakStmt)],
        [[undefined], block(set(total, i, '+='))],
      ],
    ];
    const main = fn(
      'main',
      [],
      i32,
      total,
      [
        ir.forKind,
        i,
        op(i, '<', lit(5), bool),
        [ir.incrementKind, i],
        block(choose, [ir.incrementKind, total]),
      ],
      ret(total),
    );
    expect(run(main)()).toBe(17);
  });

  it('runs continuing after continue with access to locals from the loop body', () => {
    const i = variable(i32);
    const n: ir.LetDecl = [ir.letKind, i32, 'n', op(i, '+', lit(1))];
    const total = variable(i32);
    const main = fn(
      'main',
      [],
      i32,
      i,
      total,
      [
        ir.loopKind,
        block(
          n,
          [ir.ifKind, op(i, '==', lit(2), bool), block(ir.continueStmt)],
          set(total, n, '+='),
        ),
        block(set(i, n), [ir.breakIfKind, op(n, '>=', lit(4), bool)]),
      ],
      [
        ir.whileKind,
        op(i, '>', lit(0), bool),
        block(
          [ir.decrementKind, i],
          [
            ir.ifKind,
            op(i, '==', lit(1), bool),
            block(ir.breakStmt),
            [ir.ifKind, op(i, '!=', lit(3), bool), block([ir.incrementKind, total])],
          ],
        ),
      ],
      ret(total),
    );
    expect(run(main)()).toBe(8);
  });

  it('shares module state across calls, isolates instances, throws on discard', () => {
    const k: ir.GlobalConstDecl = [ir.globalConstKind, v2, 'value', vec(1, 2)];
    const gain: ir.OverrideDecl = [ir.overrideKind, f32, 'gain', f(2), []];
    const v: ir.GlobalVarDecl = [ir.globalVarKind, v2, 'v', 'workgroup', undefined, undefined, []];
    const count: ir.GlobalVarDecl = [
      ir.globalVarKind,
      u32,
      'count',
      'private',
      undefined,
      u(1),
      [],
    ];
    const update = fn('update', [], voidType, set(v, op(k, '*', gain), '+='), [
      ir.incrementKind,
      count,
    ]);
    const main = fn(
      'main',
      [],
      v2,
      [ir.useKind, k],
      [ir.commentKind, 'ignored'],
      call(update),
      [ir.ifKind, op(count, '>', u(3), bool), block(ir.discardStmt)],
      ret(v),
    );
    const a = run(main, { overrides: { gain: 3 } });
    expect(a()).toEqual([3, 6]);
    expect(a()).toEqual([6, 12]);
    expect(a).toThrow(/discard/);
    expect(run(main)()).toEqual([2, 4]);
  });

  it('reads the left operand before another call mutates a global', () => {
    const g: ir.GlobalVarDecl = [ir.globalVarKind, i32, 'g', 'private', undefined, lit(4), []];
    const change = fn('change', [], i32, set(g, lit(8)), ret(g));
    expect(value(op(g, '+', call(change)))).toBe(12);
  });
});

describe('JS buffer layout', () => {
  it('uses WGSL offsets, vec3 tail packing, explicit alignment and padded matrix columns', () => {
    const params: ir.StructTypeNode = [
      ir.structKind,
      'Params',
      [
        ['k', f32, [[ir.sizeKind, 20]]],
        ['m', m23, [[ir.alignKind, 32]]],
      ],
    ];
    const uniforms: ir.GlobalVarDecl = [
      ir.globalVarKind,
      params,
      'params',
      'uniform',
      'read',
      undefined,
      [],
    ];
    const body: ir.StructTypeNode = [
      ir.structKind,
      'Body',
      [
        ['pos', v3, []],
        ['tag', u32, []],
      ],
    ];
    const items = [ir.arrayKind, body, 0] as const;
    const store: ir.StructTypeNode = [
      ir.structKind,
      'Data',
      [
        ['n', u32, []],
        ['items', items, []],
      ],
    ];
    const data: ir.GlobalVarDecl = [
      ir.globalVarKind,
      store,
      'data',
      'storage',
      'read_write',
      undefined,
      [],
    ];
    const arr = field(items, data, 'items');
    const ptr: ir.AddressOfNode = [
      ir.addressOfKind,
      [ir.ptrKind, 'storage', items, 'read_write'],
      arr,
    ];
    const i = param(u32);
    const elem = at(body, arr, i);
    const main = fn(
      'compute',
      [i],
      voidType,
      set(field(u32, data, 'n'), builtin(u32, 'arrayLength', ptr)),
      set(field(v3, elem, 'pos'), op(field(m23, uniforms, 'm'), '*', vec(2, 3), v3)),
      set(field(v3, elem, 'pos'), field(f32, uniforms, 'k'), '*='),
      [ir.incrementKind, field(u32, elem, 'tag')],
    );
    const buffer = new ArrayBuffer(16 + 3 * 16 + 7);
    const view = new DataView(buffer);
    const paramsData = new Float32Array(16);
    paramsData[0] = 2;
    paramsData.set([1, 2, 3, 99, 4, 5, 6], 8);
    view.setUint32(44, 100, true);
    const update = run(main, { buffers: { params: paramsData, data: buffer } });
    expect(update(1)).toBeUndefined();
    expect(view.getUint32(0, true)).toBe(3);
    expect([...new Float32Array(buffer, 32, 3)]).toEqual([28, 38, 48]);
    expect(view.getUint32(44, true)).toBe(101);
    expect(view.getUint32(16, true)).toBe(0);
    expect(() => run(main)).toThrow(/Missing CPU buffer/);
  });

  it('uses the supplied subview and a padded array stride for half vectors', () => {
    const half = [ir.vec3Kind, f16] as const;
    const data: ir.GlobalVarDecl = [
      ir.globalVarKind,
      [ir.arrayKind, half, 2],
      'data',
      'storage',
      'read_write',
      undefined,
      [],
    ];
    const elem = at(half, data, u(1));
    const main = fn('write', [], half, set(elem, make(half, f(1), f(-2), f(0.5))), ret(elem));
    const buffer = new ArrayBuffer(48);
    const slice = new Uint8Array(buffer, 16, 16);
    const write = run(main, { buffers: new Map([[data, slice]]) });
    expect(write()).toEqual([1, -2, 0.5]);
    expect([...new Uint16Array(buffer, 24, 4)]).toEqual([0x3c00, 0xc000, 0x3800, 0]);
  });
});

describe('JS builtins', () => {
  it('implements vector geometry, reductions and selection', () => {
    const a = vec(1, 2, 3),
      b = vec(4, 5, 6);
    expect(value(builtin(f32, 'dot', a, b))).toBe(32);
    expect(value(builtin(v3, 'cross', a, b))).toEqual([-3, 6, -3]);
    expect(value(builtin(f32, 'length', vec(3, 4)))).toBe(5);
    expect(value(builtin(f32, 'distance', vec(1, 1), vec(4, 5)))).toBe(5);
    expect(value(builtin(v2, 'normalize', vec(3, 4)))).toEqual([
      Math.fround(0.6),
      Math.fround(0.8),
    ]);
    expect(value(builtin(v2, 'reflect', vec(1, -1), vec(0, 1)))).toEqual([1, 1]);
    expect(value(builtin(v2, 'refract', vec(0, -1), vec(0, 1), f(0.5)))).toEqual([0, -1]);
    expect(value(builtin(v2, 'refract', vec(1, 0), vec(0, 1), f(2)))).toEqual([0, 0]);
    expect(value(builtin(v2, 'faceForward', vec(1, 2), vec(0, 1), vec(0, 1)))).toEqual([-1, -2]);
    const mask = op(vec(1, 2), '<', vec(2, 1), [ir.vec2Kind, bool]);
    expect(value(builtin(bool, 'all', mask))).toBe(false);
    expect(value(builtin(bool, 'any', mask))).toBe(true);
    expect(value(builtin(v2, 'select', vec(1, 2), vec(3, 4), mask))).toEqual([3, 2]);
  });

  it('rounds ties to even and implements interpolation, exponentials and trigonometry', () => {
    expect(value(builtin(v4, 'round', vec(-2.5, -1.5, 1.5, 2.5)))).toEqual([-2, -2, 2, 2]);
    expect(value(builtin(v2, 'fract', vec(-1.25, 1.5)))).toEqual([0.75, 0.5]);
    expect(value(builtin(v2, 'step', vec(2, 2), vec(2, 1)))).toEqual([1, 0]);
    expect(value(builtin(v2, 'mix', vec(1, 2), vec(3, 6), f(0.25)))).toEqual([1.5, 3]);
    expect(value(builtin(f32, 'fma', f(2), f(3), f(4)))).toBe(10);
    expect(value(builtin(f32, 'smoothstep', f(0), f(2), f(1)))).toBe(0.5);
    expect(value(builtin(f32, 'inverseSqrt', f(16)))).toBe(0.25);
    expect(value(builtin(f32, 'exp2', f(3)))).toBe(8);
    expect(value(builtin(f32, 'ldexp', f(0.5), lit(-2)))).toBe(0.125);
    expect(value(builtin(f32, 'saturate', f(4)))).toBe(1);
    expect(value(builtin(f32, 'clamp', f(-4), f(-2), f(1)))).toBe(-2);
    expect(value(builtin(f32, 'degrees', builtin(f32, 'radians', f(30))))).toBeCloseTo(30);
    expect(value(builtin(f32, 'sin', f(0)))).toBe(0);
    expect(value(builtin(f32, 'atan2', f(1), f(0)))).toBe(Math.fround(Math.PI / 2));
    expect(value(builtin(f32, 'pow', f(2), f(4)))).toBe(16);
    expect(value(builtin(f32, 'quantizeToF16', f(1.0001)))).toBe(1);
    expect(flattenJs(mod(fn('empty', [], voidType))).code).not.toContain('$round');
  });

  it('rounds angle factors and the unfused fma product to f32', () => {
    expect(value(builtin(f32, 'degrees', f(9)))).toBe(Math.fround(9 * Math.fround(180 / Math.PI)));
    expect(value(builtin(f32, 'radians', f(27)))).toBe(
      Math.fround(27 * Math.fround(Math.PI / 180)),
    );
    expect(value(builtin(f32, 'fma', f(4097), f(4097), f(-16785408)))).toBe(0);
  });

  it('matches Wasm for signed zero and non-finite numeric inputs', () => {
    expect(value(builtin(f32, 'round', f(-0.5)))).toBe(-0);
    expect(value(builtin(f32, 'sign', f(-0)))).toBe(0);
    expect(value(builtin(f32, 'sign', f(NaN)))).toBe(0);
    expect(value(make(bool, f(NaN)))).toBe(true);
    expect(value(builtin(f32, 'ldexp', f(-0), lit(2147483647)))).toBe(-0);
  });

  it('supports intrinsic result structs', () => {
    const pair = (key: string, t: ir.TypeNode): ir.TypeNode => [
      ir.intrinsicTypeKind,
      [
        ir.structKind,
        undefined,
        [
          ['fract', v2, []],
          [key, t, []],
        ],
      ],
    ];
    expect(value(builtin(pair('whole', v2), 'modf', vec(3.25, -2.5)))).toEqual({
      fract: [0.25, -0.5],
      whole: [3, -2],
    });
    expect(value(builtin(pair('exp', [ir.vec2Kind, i32]), 'frexp', vec(12, -0.25)))).toEqual({
      fract: [0.75, -0.5],
      exp: [4, -1],
    });
    expect(value(builtin(pair('exp', [ir.vec2Kind, i32]), 'frexp', vec(Infinity, NaN)))).toEqual({
      fract: [Infinity, NaN],
      exp: [0, 0],
    });
  });

  it('handles signed bit fields, zero inputs and full-width shifts', () => {
    expect(value(builtin(u32, 'countOneBits', u(0xf00f)))).toBe(8);
    expect(value(builtin(u32, 'countLeadingZeros', u(1)))).toBe(31);
    expect(value(builtin(u32, 'countTrailingZeros', u(0)))).toBe(32);
    expect(value(builtin(u32, 'countTrailingZeros', u(24)))).toBe(3);
    expect(value(builtin(i32, 'firstLeadingBit', lit(-8)))).toBe(2);
    expect(value(builtin(i32, 'firstLeadingBit', lit(-1)))).toBe(-1);
    expect(value(builtin(u32, 'firstTrailingBit', u(0)))).toBe(4294967295);
    expect(value(builtin(u32, 'reverseBits', u(1)))).toBe(2147483648);
    expect(value(builtin(i32, 'extractBits', lit(0xf0), u(4), u(4)))).toBe(-1);
    expect(value(builtin(u32, 'extractBits', u(0xffffffff), u(32), u(5)))).toBe(0);
    expect(value(builtin(u32, 'insertBits', u(0), u(15), u(30), u(8)))).toBe(0xc0000000);
    expect(value(builtin(u32, 'insertBits', u(0), u(15), u(0), u(32)))).toBe(15);
  });

  it('packs, unpacks and bitcasts via shared views', () => {
    const packed = builtin(u32, 'pack2x16float', vec(1, -2));
    expect(value(packed)).toBe(0xc0003c00);
    expect(value(builtin(v2, 'unpack2x16float', packed))).toEqual([1, -2]);
    expect(value(builtin(u32, 'bitcast', f(1)))).toBe(0x3f800000);
    expect(value(builtin([ir.vec2Kind, f16], 'bitcast', u(0xc0003c00)))).toEqual([1, -2]);
    expect(
      value(builtin(v4, 'unpack4x8snorm', builtin(u32, 'pack4x8snorm', vec(-2, 0, 1, 1)))),
    ).toEqual([-1, 0, 1, 1]);
    const bytes = make([ir.vec4Kind, i32], lit(-200), lit(200), lit(0), lit(-1));
    expect(value(builtin(u32, 'pack4xI8Clamp', bytes))).toBe(0xff007f80);
    expect(value(builtin(i32, 'dot4I8Packed', u(0xff010203), u(0x01010101)))).toBe(5);
  });
});

it('rejects raw WGSL, texture operations and derivatives while flattening', () => {
  const expr: ir.RawExprNode = [ir.rawExprKind, f32, ['1.0']];
  for (const root of [
    fn('x', [], f32, ret(expr)),
    fn('y', [], voidType, [ir.rawStmtKind, ['return;']]),
    [ir.rawDeclKind, voidType, undefined, []] as const,
  ]) {
    expect(() => flattenJs(mod(root))).toThrow(/WGSL parser.*lowerRaw/);
  }
  for (const name of ['textureSample', 'dpdxFine', 'dpdy', 'fwidth']) {
    expect(() => flattenJs(mod(fn('x', [], f32, ret(builtin(f32, name, f(2))))))).toThrow(
      /not available on the CPU/,
    );
  }
  expect(() =>
    flattenJs(mod([ir.globalVarKind, ir.sampler, 's', 'handle', undefined, undefined, []])),
  ).toThrow(/not available on the CPU/);
});

it('compiles parsed WGSL and optionally lowers raw nodes with holes', () => {
  const parsed = parseWgsl(`
    fn scale(v: vec2f) -> vec2f { return v * 3.0; }
    fn main(x: f32) -> f32 { return dot(scale(vec2f(x, 1.0)), vec2f(2.0, 3.0)); }
  `);
  expect(compileJs(parsed).functions.main!(4)).toBe(33);
  const x = param(f32);
  const main = fn('main', [x], f32, ret([ir.rawExprKind, f32, ['sqrt(', x, ') + 2.0']]));
  expect(run(main, { lowerRaw })(16)).toBe(6);
  const raw: ir.RawDecl = [
    ir.rawDeclKind,
    f32,
    'twice',
    ['fn twice(x: f32) -> f32 { return x * 2.0; }'],
  ];
  expect(compileJs(mod(raw), { lowerRaw }).functions.twice!(3)).toBe(6);
});

it('indexes a storage pointer passed to a parsed helper, including arrayLength', () => {
  const parsed = parseWgsl(`
    @group(0) @binding(0) var<storage, read_write> data: array<i32>;
    fn update(p: ptr<storage, array<i32>, read_write>) {
      let i = arrayLength(p) - 1u;
      (*p)[i] += 5;
    }
    fn main() { update(&data); }
  `);
  const data = new Int32Array([1, 2, 3]);
  compileJs(parsed, { buffers: { data } }).functions.main!();
  expect([...data]).toEqual([1, 2, 8]);
});

it('traps out-of-bounds indices before reading or writing a different element', () => {
  const { functions } = compileJs(
    parseWgsl(`
    fn read(i: i32) -> i32 { return vec2i(1, 2)[i]; }
    fn write(i: i32) { var a: array<i32, 70>; a[i] = 1; }
  `),
  );
  expect(() => functions.read!(-1)).toThrow(RangeError);
  expect(() => functions.write!(70)).toThrow(RangeError);
  expect(functions.read!(1)).toBe(2);
});

it('keeps abstract shifts wider than 32 bits until conversion', () => {
  const module = parseWgsl('fn test() -> f32 { return f32(1 << 32u); }');
  expect(compileJs(module).functions.test!()).toBe(2 ** 32);
});

it('preserves index evaluation order when a compound assignment calls a function', () => {
  const i: ir.GlobalVarDecl = [ir.globalVarKind, u32, 'i', 'private', undefined, u(0), []];
  const next = fn('next', [], u32, [ir.incrementKind, i], ret(i));
  const arr = variable(v3, vec(1, 2, 3));
  const main = fn(
    'main',
    [],
    v3,
    arr,
    ir.blankLineStmt,
    set(at(f32, arr, call(next)), make(f32, call(next)), '+='),
    ret(arr),
  );
  expect(run(main)()).toEqual([1, 4, 3]);
});

it('materializes abstract operands and keeps full precision across calls in fast mode', () => {
  expect(value(op(f(0.1), '==', lit(0.1, ir.abstractFloat), bool))).toBe(true);
  expect(value(builtin(u32, 'bitcast', lit(1, ir.abstractFloat)))).toBe(0x3f800000);
  const x = param(v2);
  const y = variable(v2, x);
  const helper = fn(
    'increment',
    [x],
    v2,
    y,
    set(y, vec(1, 1), '+='),
    set(y, vec(0, 0), '+='),
    set(y, vec(0, 0), '+='),
    ret(y),
  );
  const main = fn('test', [x], v2, ret(op(call(helper, x), '-', x)));
  expect(run(main)([2 ** 24, 0])).toEqual([0, 1]);
  expect(run(main, { exactF32: false })([2 ** 24, 0])).toEqual([1, 1]);
});
