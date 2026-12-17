import { describe, expect, it } from 'vitest';
import * as ir from '../../src/wgsir/index.ts';
import { assertValidModule, forEachChild, LAYOUT } from '../../src/wgsir/meta.ts';
import { createFlattenState } from '../../src/wgsir/flatten/shared.ts';
import { wgslTarget } from '../../src/wgsir/flatten/wgsl.ts';
import { withSource } from '../../src/wgsir/source.ts';
import { everything } from './wgsir/everything.ts';
import { hasNaga, naga } from './wgsir/naga.ts';
import * as b from './wgsir/build.ts';

function flatten(module: ir.Module) {
  assertValidModule(module);
  return wgslTarget.flatten(module, createFlattenState()).code;
}

function kindsIn(module: ir.Module): Set<number> {
  const kinds = new Set<number>();
  const seen = new Set<unknown>();
  const stack: ir.IRNode[] = [...module.roots, ...module.directives];
  while (stack.length > 0) {
    const node = stack.pop() as ir.IRNode;
    kinds.add(ir.kindOf(node));
    if (typeof node === 'object' && !seen.has(node)) {
      seen.add(node);
      forEachChild(node, (child) => stack.push(child));
    }
  }
  return kinds;
}

describe('WGSL printer', () => {
  it('prints a module with every kind', () => {
    expect(flatten(everything)).toMatchInlineSnapshot(`
      "enable f16;
      enable dual_source_blending;
      requires pointer_composite_access;
      diagnostic(off, derivative_uniformity);

      struct Light {
        color: vec3f,
      }

      const exposure = 2.0;

      alias Color = vec3f;

      struct FsOut {
        @location(0) @blend_src(0) color: vec4f,
        @location(0) @blend_src(1) blend: vec4f,
      }

      @fragment fn fs(@location(0) @interpolate(perspective, center) uv: vec2f) -> FsOut {
        if (uv.x < 0f) {
          discard;
        }
        return FsOut(vec4f(uv, 0f, 1f), vec4f());
      }

      struct Inner {
        @size(16) a: f32,
        @align(16) b: vec3f,
        h: vec4h,
      }

      struct Particle {
        pos: vec3f,
        inner: Inner,
        weights: array<f32, 4>,
      }

      @group(0) @binding(0) var<storage, read_write> particles: array<Particle>;

      fn bump(p: ptr<function, f32>) -> f32 {
        *p += 1f;
        return *p;
      }

      const PI = 3.141592653589793;

      const SCALE: f32 = 0.5;

      var<private> counter = 0i;

      fn touch() {
        counter += 1i;
      }

      @must_use fn square(x: f32) -> f32 {
        return x * x;
      }

      fn log_1(y: f32) -> f32 {
        return y;
      }

      var<workgroup> hits: atomic<u32>;

      fn twice(a: f32) -> f32 {
        return a * 2.0;
      }

      const magic = 42u;

      @id(0) override blockSize = 64u;

      var<workgroup> tile: array<f32, blockSize>;

      override gain: f32;

      @group(0) @binding(1) var<uniform> light: Light;

      @group(1) @binding(0) var<uniform> fixed: u32;

      var<immediate> pushed: f32;

      var<private> flags: vec3<bool>;

      const BIG = 9007199254740993;

      const MIN_I64 = (-9223372036854775807 - 1);

      var<private> m: mat2x2f;

      var<private> m_1: mat2x3f;

      var<private> m_2: mat2x4f;

      var<private> m_3: mat3x2f;

      var<private> m_4: mat3x3f;

      var<private> m_5: mat3x4f;

      var<private> m_6: mat4x2f;

      var<private> m_7: mat4x3f;

      var<private> m_8: mat4x4f;

      var<private> mh: mat2x2h;

      @group(0) @binding(2) var tex: texture_1d<f32>;

      @group(0) @binding(3) var tex_1: texture_2d<f32>;

      @group(0) @binding(4) var tex_2: texture_2d_array<i32>;

      @group(0) @binding(5) var tex_3: texture_3d<u32>;

      @group(0) @binding(6) var tex_4: texture_cube<f32>;

      @group(0) @binding(7) var tex_5: texture_cube_array<f32>;

      @group(0) @binding(8) var tex_6: texture_multisampled_2d<f32>;

      @group(0) @binding(9) var tex_7: texture_depth_2d;

      @group(0) @binding(10) var tex_8: texture_depth_2d_array;

      @group(0) @binding(11) var tex_9: texture_depth_cube;

      @group(0) @binding(12) var tex_10: texture_depth_cube_array;

      @group(0) @binding(13) var tex_11: texture_depth_multisampled_2d;

      @group(0) @binding(14) var tex_12: texture_external;

      @group(0) @binding(15) var tex_13: texture_storage_1d<rgba8unorm, write>;

      @group(0) @binding(16) var tex_14: texture_storage_2d<r32float, read_write>;

      @group(0) @binding(17) var tex_15: texture_storage_2d_array<rgba8unorm, read>;

      @group(0) @binding(18) var tex_16: texture_storage_3d<rgba16float, write>;

      @group(0) @binding(19) var tex_17: sampler;

      @group(0) @binding(20) var tex_18: sampler_comparison;

      @compute @workgroup_size(blockSize) @diagnostic(off, derivative_uniformity) fn main(@builtin(local_invocation_index) li: u32, @builtin(global_invocation_id) gid: vec3u) {
        // every statement
        let a = particles[gid.x].pos.x;
        var acc: f32;
        var local = 1f;
        const k = 3;
        var n = 0i;
        acc = bump(&local);
        acc += a * PI;
        n++;
        n--;
        if (acc > 1f) {
          acc = -acc;
        } else if (acc < -1f) {} else {
          acc *= SCALE;
        }
        switch (n) {
          case 1i, 2i: {
            break;
          }
          case 3i, default: {}
        }
        loop {
          if (n > 4i) {
            break;
          }
          n += 1i;
          continuing {
            n++;
            break if n > 10i;
          }
        }
        for (var j = 0i; j < 4i; j++) {
          if (j == 2i) {
            continue;
          }
          acc += f32(j);
        }
        while (n < 20i) {
          n = n + 1i;
        }
        touch();
        _ = square(acc);
        log_1(acc);
        atomicAdd(&hits, 1u);
        _ = n + 1i;
        let bits = bitcast<u32>(acc);
        let r = frexp(acc);
        acc = r.fract;
        const_assert k > 2;
        {
          let scoped = acc;
          _ = twice(scoped);
        }
        acc = twice(acc) + f32(magic);
        acc += f32(bits);
        acc += acc * exposure;
        n = ~n;
        let v2: vec2f = vec2(1, 2);
        let arr = array(1.5, 2.0);
        let zero = mat3x3f();
        let made = Particle(vec3f(1f, 2f, 3f), Inner(0f, vec3f(), vec4h()), array<f32, 4>());
        let ints = 7i;
        n = n + ints;
        n = n - ints;
        n = n * ints;
        n = n / ints;
        n = n % ints;
        n = n & ints;
        n = n | ints;
        n = n ^ ints;
        n = n << 1u;
        n = n >> 1u;
        _ = n == ints;
        _ = n != ints;
        _ = n < ints;
        _ = n <= ints;
        _ = n > ints;
        _ = n >= ints;
        _ = n < ints && !true;
        _ = n < ints || !true;
        tile[0u] = acc * gain;
        acc += f32(0.5h);
        _ = light.color;
        _ = fixed;
        _ = pushed;
        _ = flags.x;
        _ = BIG / 4294967296;
        _ = MIN_I64 / 4294967296;
        _ = m;
        _ = m_1;
        _ = m_2;
        _ = m_3;
        _ = m_4;
        _ = m_5;
        _ = m_6;
        _ = m_7;
        _ = m_8;
        _ = mh;
        return;
      }

      @vertex fn vs(@builtin(vertex_index) vi: u32, @location(0) @interpolate(flat) id: u32) -> @builtin(position) @invariant vec4f {
        return vec4f(f32(vi), f32(id), 0f, 1f);
      }

      const_assert PI > 3;
      "
    `);
  });

  it.skipIf(!hasNaga)('prints valid WGSL for every kind', () => {
    expect(naga(flatten(everything))).toBeUndefined();
  });

  it('reaches every kind but the ones Naga can not validate', () => {
    const reached = kindsIn(everything);
    const missing = Object.keys(LAYOUT)
      .map(Number)
      .filter((kind) => !reached.has(kind));
    // `unknownType` only exists during generation, `buffer` isn't WGSL yet,
    // Naga doesn't implement `@diagnostic` on statements
    expect(missing).toStrictEqual([
      ir.unknownType,
      ir.unresolvedType,
      ir.bufferKind,
      ir.subgroupSizeKind,
      ir.attributedStmtKind,
    ]);
  });
});

/** Prints `e` as the initializer of a `let` in a function with the given parameters */
function printExpr(e: ir.ExprNode, params: ir.ParamDecl[] = [], validate = true) {
  // A let takes the concrete type, only a const keeps an abstract one
  const abstract = e[1] === ir.abstractInt || e[1] === ir.abstractFloat;
  const value = (abstract ? b.constDecl : b.letDecl)(e[1], 'v', e);
  const m = b.module([b.fn(ir.voidType, 'f', params, [value])]);
  const code = validate ? flatten(m) : wgslTarget.flatten(m, createFlattenState()).code;
  return /(?:let|const) v(?:: [^=]+)? = (.*);/.exec(code)?.[1];
}

describe('literals', () => {
  const cases: [ir.LiteralNode, string][] = [
    [b.i(-2147483648), 'i32(-2147483648)'],
    [b.i(2147483647), '2147483647i'],
    [b.i(-5), '-5i'],
    [b.u(4294967295), '4294967295u'],
    [b.ai(-(2n ** 63n)), '(-9223372036854775807 - 1)'],
    [b.ai(2n ** 63n - 1n), '9223372036854775807'],
    [b.ai(9007199254740993n), '9007199254740993'],
    [b.ai(-3), '-3'],
    [b.af(2), '2.0'],
    [b.af(-0.5), '-0.5'],
    [b.af(1e21), '1e+21'],
    [b.f(1.5), '1.5f'],
    [b.f(-0), '-0f'],
    [b.f(1e-7), '1e-7f'],
    [b.f(123456789), '123456789f'],
    [b.f(3.4028234663852886e38), '3.4028234663852886e+38f'],
    [b.lit(ir.f16, 65504), '65504h'],
    [b.lit(ir.f16, -0.25), '-0.25h'],
    [b.lit(ir.bool, false), 'false'],
  ];

  it.each(cases.map(([node, expected]) => [expected, node] as const))(
    'prints %s',
    (expected, node) => {
      expect(printExpr(node)).toBe(expected);
    },
  );

  it.skipIf(!hasNaga)('prints valid WGSL for each of them', () => {
    const body = cases.map(([node], i) =>
      b.exprStmt(
        node[1] === ir.abstractInt ? b.bin(ir.abstractInt, '/', node, b.ai(4294967296)) : node,
      ),
    );
    const code = flatten(b.module([b.fn(ir.voidType, 'f', [], body)]));
    expect(naga(code)).toBeUndefined();
  });

  it('negates negative values without forming `--`', () => {
    expect(printExpr(b.un(ir.i32, '-', b.i(-5)))).toBe('-(-5i)');
    const x = b.param(ir.i32, 'x');
    expect(printExpr(b.un(ir.i32, '-', b.un(ir.i32, '-', x)), [x])).toBe('-(-x)');
    expect(printExpr(b.bin(ir.i32, '-', x, b.i(-5)), [x])).toBe('x - -5i');
    expect(printExpr(b.bin(ir.i32, '-', x, b.i(-2147483648)), [x])).toBe('x - i32(-2147483648)');
  });

  it('refuses values WGSL can not represent', () => {
    // The validator doesn't check these ranges
    expect(() => printExpr(b.f(Number.NaN), [], false)).toThrow(/Finite Math Assumption/);
    expect(() => printExpr(b.f(1e39), [], false)).toThrow(/out of range for f32/);
    expect(() => printExpr(b.lit(ir.f16, 70000), [], false)).toThrow(/out of range for f16/);
    expect(() => printExpr(b.ai(2n ** 63n), [], false)).toThrow(/doesn't fit an AbstractInt/);
  });
});

describe('parentheses', () => {
  const [x, y, z] = ['x', 'y', 'z'].map((name) => b.param(ir.i32, name)) as [
    ir.ParamDecl,
    ir.ParamDecl,
    ir.ParamDecl,
  ];
  const p = b.param(ir.bool, 'p');
  const q = b.param(ir.bool, 'q');
  const params = [x, y, z, p, q];
  const i32 = ir.i32;
  const bool = ir.bool;
  const cases: [ir.ExprNode, string][] = [
    [b.bin(i32, '*', b.bin(i32, '+', x, y), z), '(x + y) * z'],
    [b.bin(i32, '+', b.bin(i32, '*', x, y), z), 'x * y + z'],
    [b.bin(i32, '-', x, b.bin(i32, '-', y, z)), 'x - (y - z)'],
    [b.bin(i32, '-', b.bin(i32, '-', x, y), z), 'x - y - z'],
    [b.bin(i32, '/', x, b.bin(i32, '*', y, z)), 'x / (y * z)'],
    [b.bin(i32, '<<', b.bin(i32, '+', x, y), b.u(1)), '(x + y) << 1u'],
    [b.bin(i32, '+', b.bin(i32, '<<', x, b.u(1)), y), '(x << 1u) + y'],
    [b.bin(i32, '&', b.bin(i32, '&', x, y), z), 'x & y & z'],
    [b.bin(i32, '&', x, b.bin(i32, '&', y, z)), 'x & (y & z)'],
    [b.bin(i32, '|', b.bin(i32, '&', x, y), z), '(x & y) | z'],
    [b.bin(i32, '&', b.bin(i32, '+', x, y), z), '(x + y) & z'],
    [b.bin(bool, '==', b.bin(i32, '&', x, y), z), '(x & y) == z'],
    [b.bin(bool, '<', b.bin(i32, '<<', x, b.u(1)), y), 'x << 1u < y'],
    [b.bin(bool, '==', b.bin(bool, '<', x, y), p), '(x < y) == p'],
    [b.bin(bool, '||', b.bin(bool, '&&', p, q), p), '(p && q) || p'],
    [b.bin(bool, '&&', b.bin(bool, '&&', p, q), p), 'p && q && p'],
    [b.bin(bool, '&&', p, b.bin(bool, '<', x, y)), 'p && x < y'],
    [b.bin(bool, '&', p, q), 'p & q'],
    [b.un(bool, '!', b.bin(bool, '&&', p, q)), '!(p && q)'],
    [b.un(i32, '-', b.bin(i32, '+', x, y)), '-(x + y)'],
    [b.bin(i32, '*', x, b.un(i32, '-', y)), 'x * -y'],
    [b.un(i32, '~', b.un(i32, '-', x)), '~-x'],
    [b.swizzle(i32, b.construct(b.vec2i, [x, y]), 'x'), 'vec2i(x, y).x'],
    [b.builtin(bool, 'select', [p, q, b.bin(bool, '<', x, y)]), 'select(p, q, x < y)'],
    [
      b.builtin(i32, 'select', [
        x,
        y,
        b.bin(bool, '&&', b.bin(bool, '<', x, y), b.bin(bool, '>', z, x)),
      ]),
      'select(x, y, x < y && z > x)',
    ],
  ];

  it.each(cases.map(([node, expected]) => [expected, node] as const))(
    'prints %s',
    (expected, node) => {
      expect(printExpr(node, params)).toBe(expected);
    },
  );

  it('breaks up what WGSL would read as a template list', () => {
    const h = b.fn(bool, 'h', [b.param(bool, 'a'), b.param(bool, 'b')], [b.ret(b.yes)]);
    const e = b.call(bool, h, [b.bin(bool, '<', x, y), b.bin(bool, '>', z, x)]);
    expect(printExpr(e, params)).toBe('h((x < y), z > x)');
    const g = b.fn(bool, 'g', [b.param(bool, 'a'), b.param(ir.i32, 'b')], [b.ret(b.yes)]);
    const shifted = b.call(bool, g, [b.bin(bool, '<', x, y), b.bin(i32, '>>', z, b.u(1))]);
    expect(printExpr(shifted, params)).toBe('g((x < y), z >> 1u)');
    expect(printExpr(b.bin(bool, '<', x, b.bin(i32, '>>', y, b.u(1))), params)).toBe(
      'x < (y >> 1u)',
    );
    // `<=` never starts a template list
    const atMost = b.call(bool, h, [b.bin(bool, '<=', x, y), b.bin(bool, '>=', z, x)]);
    expect(printExpr(atMost, params)).toBe('h(x <= y, z >= x)');
  });

  it('dereferences before accessing a member', () => {
    const s = b.struct('S', [['a', i32]]);
    const ptr = b.param([ir.ptrKind, 'function', s, 'read_write'], 'ptr');
    // `ptr` is a predeclared name
    expect(printExpr(b.member(i32, b.un(s, '*', ptr), 'a'), [ptr])).toBe('(*ptr_1).a');
  });

  it.skipIf(!hasNaga)('prints valid WGSL for each of them', () => {
    const h = b.fn(bool, 'h', [b.param(bool, 'a'), b.param(bool, 'b')], [b.ret(b.yes)]);
    const body: ir.StmtNode[] = cases.map(([node]) => b.exprStmt(node));
    body.push(b.exprStmt(b.call(bool, h, [b.bin(bool, '<', x, y), b.bin(bool, '>', z, x)])));
    body.push(b.exprStmt(b.call(bool, h, [b.bin(bool, '<', x, y), b.bin(bool, '>=', z, x)])));
    body.push(b.exprStmt(b.bin(bool, '<', x, b.bin(i32, '>>', y, b.u(1)))));
    expect(naga(flatten(b.module([b.fn(ir.voidType, 'f', params, body)])))).toBeUndefined();
  });
});

describe('lexical boundaries', () => {
  const valid = (roots: ir.RootNode[]) => {
    const code = flatten(b.module(roots));
    if (hasNaga) expect(naga(code), code).toBeUndefined();
    return code;
  };
  const x = b.param(ir.i32, 'x');
  const y = b.param(ir.i32, 'y');

  it('parenthesizes a template argument that holds a shift or a comparison', () => {
    const shifted: ir.ArrayTypeNode = [ir.arrayKind, ir.i32, b.bin(ir.u32, '<<', b.u(1), b.u(2))];
    const ored: ir.ArrayTypeNode = [ir.arrayKind, ir.i32, b.bin(ir.u32, '|', b.u(1), b.u(2))];
    const raw: ir.ArrayTypeNode = [
      ir.arrayKind,
      ir.i32,
      [ir.rawExprKind, ir.u32, 'wgsl', ['8u>>1u']],
    ];
    const code = valid([
      [ir.aliasKind, shifted, 'A'],
      [ir.aliasKind, ored, 'B'],
      [ir.aliasKind, raw, 'C'],
    ]);
    expect(code).toContain('array<i32, (1u << 2u)>');
    expect(code).toContain('array<i32, 1u | 2u>');
    expect(code).toContain('array<i32, (8u>>1u)>');
  });

  it('parenthesizes an argument with raw text that may hold a `<`, unless it is the last one', () => {
    const lt: ir.RawExprNode = [ir.rawExprKind, ir.bool, 'wgsl', [x, '<', y]];
    const pair = (first: ir.ExprNode, second: ir.ExprNode) =>
      b.exprStmt(b.construct([ir.vec2Kind, ir.bool], [first, second]));
    const code = valid([
      b.fn(
        ir.voidType,
        'f',
        [x, y],
        [
          pair(lt, b.bin(ir.bool, '>', x, y)),
          pair(b.bin(ir.bool, '&&', b.yes, lt), b.bin(ir.bool, '>', x, y)),
          pair(b.bin(ir.bool, '>', x, y), lt),
        ],
      ),
    ]);
    expect(code).toContain('vec2<bool>((x<y), x > y)');
    expect(code).toContain('vec2<bool>((true && (x<y)), x > y)');
    expect(code).toContain('vec2<bool>(x > y, x<y)');
  });

  it('parenthesizes a negative hole in raw text', () => {
    const minus = (t: ir.TypeNode, value: number) =>
      b.exprStmt([ir.rawExprKind, t, 'wgsl', ['0-', b.lit(t, value)]]);
    const code = valid([
      b.fn(
        ir.voidType,
        'f',
        [],
        [
          minus(ir.i32, -2147483648),
          minus(ir.i32, -1),
          minus(ir.f32, -2147483648),
          minus(ir.u32, 0),
        ],
      ),
    ]);
    expect(code).toContain('_ = 0-i32(-2147483648);');
    expect(code).toContain('_ = 0-(-1i);');
    expect(code).toContain('_ = 0-(-2147483648f);');
  });

  it('ends a comment at every WGSL line break', () => {
    const text = 'a\r\nreturn;\vreturn;\freturn;\rreturn;\u0085return;\u2028return;\u2029return;';
    const code = valid([b.fn(ir.i32, 'f', [], [[ir.commentKind, text], b.ret(b.i(1))])]);
    expect(code.match(/\/\/ return;/g)).toHaveLength(7);
  });

  it('ends the line after raw text that ends in a line comment', () => {
    const one: ir.RawExprNode = [ir.rawExprKind, ir.i32, 'wgsl', ['1i // one']];
    const commented: ir.RawExprNode = [ir.rawExprKind, ir.i32, 'wgsl', ['2i /* // */']];
    const code = valid([
      b.fn(ir.i32, 'f', [], [b.ret(b.builtin(ir.i32, 'max', [one, commented]))]),
    ]);
    expect(code).toContain('max((1i // one\n), 2i /* // */)');
  });

  it('refuses raw text that ends inside a block comment, also one spanning a hole', () => {
    const open: ir.RawExprNode = [ir.rawExprKind, ir.i32, 'wgsl', ['1i /* one']];
    expect(() => flatten(b.module([b.fn(ir.i32, 'f', [], [b.ret(open)])]))).toThrow(
      /ends inside a block comment/,
    );
    const spanning: ir.RawExprNode = [ir.rawExprKind, ir.i32, 'wgsl', ['1i /* ', x, ' */']];
    expect(valid([b.fn(ir.i32, 'g', [x], [b.ret(spanning)])])).toContain('1i /* x */');
  });

  it('calls a raw expression without a value bare', () => {
    const proc = b.fn(ir.voidType, 'proc', [], []);
    const call: ir.RawExprNode = [ir.rawExprKind, ir.voidType, 'wgsl', [proc, '()']];
    expect(valid([b.fn(ir.voidType, 'f', [], [b.exprStmt(call)])])).toContain('  proc();');
  });

  it('reserves identifiers in raw text the way WGSL lexes them', () => {
    const raw = (text: string): ir.RawDecl => [
      ir.rawDeclKind,
      ir.voidType,
      undefined,
      'wgsl',
      [text],
    ];
    const code = valid([
      raw('fn 𝒙() {}'),
      raw('// note\u2028fn fixed() {}'),
      raw('const hex = 1u+0xe+tax; const tax = 1u;'),
      raw('/* /* nested */ fn hidden() {} */'),
      b.fn(ir.voidType, '𝒙', [], []),
      b.fn(ir.voidType, 'fixed', [], []),
      b.fn(ir.voidType, 'tax', [], []),
      b.fn(ir.voidType, 'hidden', [], []),
    ]);
    expect(code).toContain('fn 𝒙_1()');
    expect(code).toContain('fn fixed_1()');
    expect(code).toContain('fn tax_1()');
    expect(code).toContain('fn hidden()');
  });
});

describe('statements and declarations Naga can not check', () => {
  it('prints @diagnostic on a statement', () => {
    const x = b.param(ir.f32, 'x');
    const attributed: ir.AttributedStmtNode = [
      ir.attributedStmtKind,
      [[ir.diagnosticKind, 'off', 'derivative_uniformity']],
      [ir.ifKind, b.bin(ir.bool, '>', x, b.f(0)), b.block(), undefined],
    ];
    expect(flatten(b.module([b.fn(ir.voidType, 'f', [x], [attributed])]))).toMatchInlineSnapshot(`
      "fn f(x: f32) {
        @diagnostic(off, derivative_uniformity) if (x > 0f) {}
      }
      "
    `);
  });

  it('prints buffers', () => {
    const bytes: ir.GlobalVarDecl = [
      ir.globalVarKind,
      [ir.bufferKind, 16],
      'bytes',
      undefined,
      [
        [ir.groupKind, 0],
        [ir.bindingKind, 0],
      ],
      'storage',
      'read',
    ];
    expect(flatten(b.module([bytes]))).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<storage, read> bytes: buffer<16>;
      "
    `);
  });
});

describe('errors', () => {
  const frexpResult: ir.IntrinsicTypeNode = [
    ir.intrinsicTypeKind,
    b.struct('__frexp_result_f32', [
      ['fract', ir.f32],
      ['exp', ir.i32],
    ]),
  ];

  it('refuses to spell an intrinsic type, naming where it came from', () => {
    const x = b.param(ir.f32, 'x');
    const r = withSource(b.varDecl(frexpResult, 'r'), { label: 'r in shade.ts' });
    expect(() =>
      flatten(b.module([b.fn(ir.voidType, 'shade', [x], [r])])),
    ).toThrowErrorMatchingInlineSnapshot(
      `[Error: The type '__frexp_result_f32' can't be spelled out in WGSL, it can only be inferred (e.g. 'let r = frexp(x);'), in 'shade' (r in shade.ts)]`,
    );
  });

  it('refuses raw code in another language', () => {
    const raw: ir.RawDecl = [ir.rawDeclKind, ir.voidType, undefined, 'glsl', ['float x;']];
    expect(() => flatten(b.module([raw]))).toThrow(/Raw glsl code can't be printed as WGSL/);
  });

  it('refuses a missing binding index', () => {
    const v: ir.GlobalVarDecl = [
      ir.globalVarKind,
      ir.u32,
      'v',
      undefined,
      [
        [ir.groupKind, undefined],
        [ir.bindingKind, 0],
      ],
      'uniform',
      undefined,
    ];
    expect(() => wgslTarget.flatten(b.module([v]), createFlattenState())).toThrow(
      /The module has no index for @group of 'v'/,
    );
  });

  it('refuses a call to a raw declaration that does not spell its name', () => {
    const raw: ir.RawDecl = [
      ir.rawDeclKind,
      ir.f32,
      'g',
      'wgsl',
      ['fn g() -> f32 { return 1.0; }'],
    ];
    const main = b.fn(ir.voidType, 'main', [], [b.exprStmt(b.call(ir.f32, raw))]);
    expect(() => flatten(b.module([main]))).toThrow(/'g' has no name to be referenced by/);
  });
});
