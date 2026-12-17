import { describe, expect, it } from 'vitest';
import * as ir from '../../src/wgsir/index.ts';
import {
  parseExpression,
  parseFunction,
  parseFunctionBody,
  parseWgsl,
} from '../../src/wgsir/parse.ts';
import { assertValidModule, forEachChild } from '../../src/wgsir/meta.ts';
import { entryPointOf } from '../../src/wgsir/entryIo.ts';
import { matOf, vecOf } from '../../src/wgsir/typeNodes.ts';
import { createFlattenState } from '../../src/wgsir/flatten/shared.ts';
import { wgslTarget } from '../../src/wgsir/flatten/wgsl.ts';
import { lowerRaw } from '../../src/wgsir/lowerRaw.ts';
import { assertSameGraph, roundTrip } from './wgsir/roundTrip.ts';
import { randomModule } from './wgsir/random.ts';
import { everything } from './wgsir/everything.ts';
import { proceduralModule } from './wgsir/procedural.ts';
import { hasNaga, nagaAll } from './wgsir/naga.ts';

const print = (m: ir.Module) => wgslTarget.flatten(m, createFlattenState()).code;
const raw = (...parts: ir.RawParts): ir.RawDecl => [
  ir.rawDeclKind,
  ir.voidType,
  undefined,
  'wgsl',
  parts,
];
const fn = (...parts: ir.RawParts): ir.FnDecl =>
  lowerRaw({ directives: [], roots: [raw(...parts)] }).roots[0] as ir.FnDecl;
const body = (source: string) => parseFunction('fn f() {' + source + '}')[4][1];
const literal = (text: string) => parseExpression(text)[2];

describe('WGSL to IR', () => {
  it('resolves forward declarations in a fresh scope and expands aliases by identity', () => {
    const source = `
      fn readIt() -> f32 { let n = 1; let v = make(); return v.x; }
      fn make() -> Alias { return Alias(n); }
      alias Alias = S;
      struct S { x: f32, }
      const n = 2.0;
    `;
    roundTrip(source);
    const [read, make, alias, struct, n] = parseWgsl(source).roots as [
      ir.FnDecl,
      ir.FnDecl,
      ir.AliasDecl,
      ir.StructTypeNode,
      ir.GlobalConstDecl,
    ];
    expect(make[1]).toBe(struct);
    expect(alias[1]).toBe(struct);
    const v = read[4][1][1] as ir.LetDecl;
    expect((v[3] as ir.CallNode)[2]).toBe(make);
    expect(v[1]).toBe(struct);
    expect(((make[4][1][0] as ir.ReturnNode)[1] as ir.ConstructNode)[2][0]).toBe(n);
    expect(((read[4][1][2] as ir.ReturnNode)[1] as ir.MemberNode)[2]).toBe(v);
  });

  it('keeps comparisons separate from nested templates, including >>= and >=', () => {
    roundTrip(`
      fn f(a:u32,b:u32,c:u32) {
        var v = vec2u(a,b); let p:ptr<function,vec2<u32>>=&v;
        let m:vec2<u32>=vec2(a);
        let x = a < b && c > a;
        let y = select((a < (b >> 1u)), c > a, x);
        var z = a; z >>= 1u;
        _ = bitcast<vec2<u32>>(m);
      }`);
    expect(parseExpression('a < b && c > d')[0]).toBe(ir.binaryKind);
  });

  it('keeps for and continuing scopes and phony assignment', () => {
    const source = `fn f() {
      for (var i = 0u; i < 10u; i++) { if i == 3u {continue;} }
      loop { let x = true; continuing { break if x; } }
      _ = i;
    }`;
    roundTrip(source);
    const [loop, forever, drop] = parseFunction(source)[4][1] as [
      ir.ForNode,
      ir.LoopNode,
      ir.ExprStmtNode,
    ];
    expect((loop[3] as ir.IncDecNode)[2]).toBe(loop[1]);
    expect((forever[2]?.[1][0] as ir.BreakIfNode)[1]).toBe(forever[1][1][0]);
    expect(drop[1]).toEqual([ir.externalValueKind, ir.unresolvedType, 'i']);
  });

  it('accepts a supplied signature, local shadowing and external nodes', () => {
    const x: ir.ParamDecl = [ir.paramKind, ir.i32, 'x', []];
    const external = parseFunction('fn bump(a:i32) -> i32 { return a+1; }');
    const scope = new Map<string, ir.Node>([
      ['x', ir.f32],
      ['inc', external],
    ]);
    const block = parseFunctionBody(
      '{ { let x = 1; } return inc(x); }',
      { params: [x], returnType: ir.i32 },
      scope,
    );
    const call = (block[1][1] as ir.ReturnNode)[1] as ir.CallNode;
    expect(call[2]).toBe(external);
    expect(call[3][0]).toBe(x);
    expect(parseExpression('inc(1)', scope)[1]).toBe(ir.i32);
    expect(parseExpression('missing()')).toEqual([
      ir.callKind,
      ir.unresolvedType,
      [ir.externalNameKind, 'missing'],
      [],
    ]);
    expect(parseExpression('a.b[0] + c')[1]).toBe(ir.unresolvedType);
  });

  it('does not equate references to different declarations', () => {
    const unit = (name: string) => parseWgsl(`fn f(a:i32,b:i32)->i32{return ${name};}`);
    expect(() => assertSameGraph(unit('a'), unit('b'))).toThrow(/reference/);
  });

  it.each([
    ['vec2(1,2)', vecOf(2, ir.abstractInt)],
    ['vec3(1,vec2(1,2.0))', vecOf(3, ir.abstractFloat)],
    ['vec3(1,vec2u(3))', vecOf(3, ir.u32)],
    ['mat2x2(1,2,3,4)', matOf(2, 2, ir.abstractFloat)],
    ['mat2x3f() * vec2(1.0)', vecOf(3, ir.f32)],
    ['vec2(1,2) << vec2(1)', vecOf(2, ir.abstractInt)],
    ['max(vec2(1),vec2(1.5))', vecOf(2, ir.abstractFloat)],
    ['frexp(vec2(1)).exp', vecOf(2, ir.abstractInt)],
    ['modf(vec2h(1)).whole', vecOf(2, ir.f16)],
    ['transpose(mat2x3h())', matOf(3, 2, ir.f16)],
    ['dot(vec3(1), vec3(2))', ir.abstractInt],
    ['select(1,2.0,true)', ir.abstractFloat],
    ['mix(vec3(1),vec3(2),0.5f)', vecOf(3, ir.f32)],
    ['length(vec3(1))', ir.abstractFloat],
    ['unpack4xI8(0u)', vecOf(4, ir.i32)],
    ['array(array(1),array(2.0))[0][0]', ir.abstractFloat],
  ] as const)('types %s', (expr, type) => expect(parseExpression(expr)[1]).toBe(type));

  it('concretizes inferred declarations without retagging their initializers', () => {
    const source = `const a = array(vec2(1),vec2(2.5)); fn f(){
      let b = a; let c: f32 = 3 / 2; let d = vec2i(vec2(1.5)); let e = frexp(1.0); _ = e.fract;
    }`;
    roundTrip(source);
    const [a, f] = parseWgsl(source).roots as [ir.GlobalConstDecl, ir.FnDecl];
    const [b, c, d, , use] = f[4][1] as [
      ir.LetDecl,
      ir.LetDecl,
      ir.LetDecl,
      ir.LetDecl,
      ir.ExprStmtNode,
    ];
    expect(a[1]).toEqual([ir.arrayKind, vecOf(2, ir.abstractFloat), 2]);
    expect(b[1]).toEqual([ir.arrayKind, vecOf(2, ir.f32), 2]);
    expect(b[3]).toBe(a);
    expect(c[3][1]).toBe(ir.abstractInt);
    expect((d[3] as ir.ConstructNode)[2][0]?.[1]).toBe(vecOf(2, ir.abstractFloat));
    expect(use[1][1]).toBe(ir.f32);
  });

  it('follows pointer accesses to fields and elements', () => {
    const source = `struct S { a:array<vec2f,4> }
    fn f(p:ptr<storage,S,read_write>){let q = &(*p).a[0]; *q = vec2f(0);}`;
    roundTrip(source);
    const f = parseWgsl(source).roots[1] as ir.FnDecl;
    expect((f[4][1][0] as ir.LetDecl)[1]).toEqual([
      ir.ptrKind,
      'storage',
      vecOf(2, ir.f32),
      'read_write',
    ]);
  });

  it.each([
    ['-0.0', -0],
    ['-0', 0],
    ['0x1f', 31],
    ['0x1.8p+2', 6],
    ['0x8p-1077', Number.MIN_VALUE],
    ['0x1.fffffffffffffp1023', Number.MAX_VALUE],
    ['0x1p-24h', 2 ** -24],
    ['0x1.fffffep127f', 3.4028234663852886e38],
    ['9007199254740991', Number.MAX_SAFE_INTEGER],
    ['9007199254740992', 9007199254740992n],
    ['-0x20000000000001', -9007199254740993n],
    ['0x7fffffffffffffff', 9223372036854775807n],
    ['1.0899999737739563f', 1.090000033378601],
    ['1.00048828125000000001h', 1.0009765625],
  ] as const)('reads %s exactly', (text, expected) => {
    expect(literal(text)).toBe(expected);
    roundTrip((text.endsWith('h') ? 'enable f16; ' : '') + 'const x = ' + text + ';');
  });

  it.each([
    '9223372036854775808',
    '4294967296u',
    '2147483648i',
    '1e40f',
    '65520h',
    '1e999',
    '0x1p1024',
    '1 2',
    'x & y | z',
    'a << b + c',
    'true || false && true',
    'x /*',
    '0x',
    '-true',
  ])('rejects %s with a position', (text) => {
    expect(() => parseExpression(text)).toThrow(/WGSL 1:\d+: expected/);
  });

  it('reports the source line and column including nested comments and Unicode', () => {
    expect(() => parseWgsl('/* /* 👁 */ */\r\nconst π = ;')).toThrow(/WGSL 2:11: expected/);
    expect(() => parseWgsl('const a=b; const b=a;')).toThrow(/acyclic/);
    expect(() => parseFunctionBody('{return;}', { params: [], returnType: ir.f32 })).toThrow(
      /return value/,
    );
    expect(() => parseWgsl('const $x=1;')).toThrow(/WGSL identifier/);
    expect(() => parseWgsl('var<bad> x:f32;')).toThrow(/address space/);
    expect(() => parseWgsl('alias A = atomic<f32>;')).toThrow(/i32/);
    expect(() => parseFunction('fn a(){} fn b(){}')).toThrow(/one function/);
    expect(() => parseWgsl('fn a() {let x=2;')).toThrow(/expected }/);
  });
});

describe('round trips', () => {
  it('covers attributes, directives, switch, loop and continuing bodies', () => {
    const source = `
      enable f16, subgroup_size_control;
      requires buffer_view, atomic_vec2u_min_max;
      diagnostic(off, vendor.rule);
      alias Word = u32;
      struct Data { @align(N) @size(2*N) x: Word, }
      @group(0) @binding(N-1) var<storage> input: buffer<N*2>;
      @group(0) @binding(N) var<storage, read_write> state: atomic<vec2u>;
      var<immediate> immediateValue: Data;
      var<workgroup> scratch: array<u32, capacity>;
      const N = 16;
      @id(N) override capacity = 32u;
      const_assert N > 0;
      @must_use fn square(x: f16) -> f16 { return x*x; }
      @compute @workgroup_size(capacity, N/2, 1) @subgroup_size(N)
      fn main() @diagnostic(off, vendor.foo) {
        const_assert true;
        var<function> x = 1u;
        _ = bufferView<Word>(&input, 0);
        _ = bufferArrayView<array<Word>>(&input,0,N);
        atomicStoreMax(&state, vec2u(x));
        @diagnostic(off, vendor.foo) if true @diagnostic(off, vendor.bar) {x++;} else if false {x--;}
        switch x @diagnostic(off, vendor.switch_rule) {case 1, default: {x+=1;} }
        loop @diagnostic(off, vendor.loop_rule) { continuing @diagnostic(off, vendor.foo) { break if true; } }
      }`;
    expect(roundTrip(source)).toContain('bufferView<u32>');
  });

  it('reads entry IO and binds expression-valued attributes to declarations', () => {
    const [main, loc] = parseWgsl(
      `@fragment fn fs(@location(LOC) @interpolate(flat, either) v: u32) -> @location(LOC) u32 {return v;} const LOC=0;`,
    ).roots;
    const io = entryPointOf(main as ir.FnDecl);
    expect(io?.stage).toBe(ir.fragment);
    expect(io?.outputs[0]?.attributes).toStrictEqual([[ir.locationKind, loc]]);
    expect(io?.inputs[0]?.param).toBe((main as ir.FnDecl)[3][0]);
  });

  it('round-trips the flattener fixtures and seeded modules', () => {
    for (const m of [
      everything,
      proceduralModule(),
      ...Array.from({ length: 100 }, (_, i) => randomModule(i)),
    ])
      roundTrip(print(m));
  });

  it.skipIf(!hasNaga)(
    'checks both sides with Naga',
    async () => {
      const input = Array.from({ length: 40 }, (_, i) => print(randomModule(i + 100)));
      const output = input.map(roundTrip);
      expect((await nagaAll([...input, ...output])).filter(Boolean)).toEqual([]);
    },
    30000,
  );
});

describe('lowerRaw', () => {
  it('leaves other languages and structured modules alone', () => {
    const glsl: ir.RawDecl = [
      ir.rawDeclKind,
      ir.voidType,
      'g',
      'glsl',
      ['void ', ir.rawSelf, '() {}'],
    ];
    const m: ir.Module = { directives: [], roots: [glsl, parseFunction('fn f(){}')] };
    expect(lowerRaw(m)).toBe(m);
    expect(lowerRaw({ ...m, roots: [glsl, raw('fn f(){}')] }).roots[0]).toBe(glsl);
  });

  it('resolves sibling units before use, including through structured externals', () => {
    const m: ir.Module = {
      directives: [],
      roots: [
        raw('fn f()->u32 {return loadS().x;}'),
        raw('enable f16; struct S { x:u32 } fn loadS()->S {return S(n);} const n=1u;'),
        [ir.globalVarKind, [ir.externalNameKind, 'S'], 's', undefined, [], 'private', undefined],
        [ir.globalConstKind, ir.u32, 'val', [ir.externalValueKind, ir.u32, 'n']],
      ],
    };
    const lowered = lowerRaw(m);
    assertValidModule(lowered);
    expect(lowered.directives).toEqual([[ir.enableKind, 'f16']]);
    const [f, s, get, n, v, val] = lowered.roots as [
      ir.FnDecl,
      ir.StructTypeNode,
      ir.FnDecl,
      ir.GlobalConstDecl,
      ir.GlobalVarDecl,
      ir.GlobalConstDecl,
    ];
    const member = (f[4][1][0] as ir.ReturnNode)[1] as ir.MemberNode;
    expect(member[1]).toBe(ir.u32);
    expect((member[2] as ir.CallNode)[2]).toBe(get);
    expect(v[1]).toBe(s);
    expect(val[3]).toBe(n);
    expect(lowerRaw(lowered)).toBe(lowered);
  });

  it('parses void snippets as statements and lets nested snippets see locals', () => {
    const assignment: ir.RawExprNode = [ir.rawExprKind, ir.voidType, 'wgsl', ['x = 2u']];
    const twice: ir.RawExprNode = [ir.rawExprKind, ir.u32, 'wgsl', ['x+x']];
    const f = fn(
      'fn f(){var x = 1u; ',
      assignment,
      '; _ = ',
      twice,
      '; {let x=2u; _ = ',
      twice,
      ';}}',
    );
    const [x, set, a, block] = f[4][1] as [
      ir.VarDecl,
      ir.AssignNode,
      ir.ExprStmtNode,
      ir.BlockNode,
    ];
    expect(set[2]).toBe(x);
    expect((a[1] as ir.BinaryNode)[3]).toBe(x);
    expect(((block[1][1] as ir.ExprStmtNode)[1] as ir.BinaryNode)[3]).toBe(block[1][0]);
    const source = parseFunction('fn caller(){}');
    const caller: ir.FnDecl = [
      ir.fnKind,
      ir.voidType,
      'caller',
      [],
      [
        ir.blockKind,
        [[ir.exprStmtKind, [ir.rawExprKind, ir.voidType, 'wgsl', ['return // trailing']]]],
      ],
      [],
      [],
    ];
    const m = lowerRaw({ directives: [], roots: [source, caller] });
    expect(m.roots[0]).toBe(source);
    expect((m.roots[1] as ir.FnDecl)[4][1]).toEqual(body('return;'));
  });

  it('expands dependencies, binds rawSelf and preserves identity for other modules', () => {
    const group: ir.GroupAttributeNode = [ir.groupKind, undefined];
    const binding: ir.BindingAttributeNode = [ir.bindingKind, undefined];
    const resource: ir.GlobalVarDecl = [
      ir.globalVarKind,
      ir.u32,
      'uniforms',
      undefined,
      [group, binding],
      'uniform',
      undefined,
    ];
    const deps = raw('const n=0u;const m=1u;');
    const callee: ir.RawDecl = [
      ir.rawDeclKind,
      ir.u32,
      'readIt',
      'wgsl',
      [[ir.useKind, deps], 'fn ', ir.rawSelf, '()->u32{return ', resource, '+n;}'],
    ];
    const caller: ir.FnDecl = [
      ir.fnKind,
      ir.u32,
      'caller',
      [],
      [
        ir.blockKind,
        [
          [ir.rawStmtKind, 'wgsl', ['_ = ', resource, ';']],
          [ir.returnKind, [ir.callKind, ir.u32, callee, []]],
        ],
      ],
      [],
      [],
    ];
    const original: ir.Module = {
      directives: [],
      roots: [caller, callee],
      bindings: new Map<ir.GroupAttributeNode | ir.BindingAttributeNode, number>([
        [group, 1],
        [binding, 2],
      ]),
    };
    const freeze = (node: ir.Node) => {
      if (typeof node === 'object') {
        Object.freeze(node);
        forEachChild(node, freeze);
      }
    };
    original.roots.forEach(freeze);
    for (const i of [1, 3]) {
      const bindings = new Map(original.bindings).set(group, i);
      const lowered = lowerRaw({ ...original, bindings });
      assertValidModule(lowered);
      const [a, b] = lowered.roots as [ir.FnDecl, ir.FnDecl];
      expect(a).not.toBe(caller);
      expect(((a[4][1][1] as ir.ReturnNode)[1] as ir.CallNode)[2]).toBe(b);
      expect((a[4][1][0] as ir.ExprStmtNode)[1]).toBe(resource);
      expect(b[2]).toBe('readIt');
      expect(b[4][1][0]).toMatchObject({ 0: ir.useKind });
      expect(lowered.bindings).toBe(bindings);
      expect(print(lowered)).toContain('@group(' + i + ') @binding(2)');
    }
    expect(print(original)).toContain('fn readIt()');
    expect(original.roots[1]).toBe(callee);
    expect(callee[4][2]).toBe(ir.rawSelf);
  });

  it('shares a block scope across raw statement fragments', () => {
    const f: ir.FnDecl = [
      ir.fnKind,
      ir.voidType,
      'f',
      [],
      [
        ir.blockKind,
        [
          [ir.rawStmtKind, 'wgsl', ['let a=1; let b=a;']],
          [ir.rawStmtKind, 'wgsl', ['_ = b;']],
        ],
      ],
      [],
      [],
    ];
    const out = lowerRaw({ roots: [f], directives: [] }).roots[0] as ir.FnDecl;
    const stmts = out[4][1];
    expect((stmts[2] as ir.ExprStmtNode)[1]).toBe(stmts[1]);
  });

  it('binds parameter holes by identity and accepts an external declaration', () => {
    const key: ir.GlobalConstDecl = [
      ir.globalConstKind,
      ir.u32,
      'arg',
      [ir.literalKind, ir.u32, 0],
    ];
    const f = fn('fn f(', key, ':u32)->u32{return ', key, ';}');
    expect((f[4][1][0] as ir.ReturnNode)[1]).toBe(f[3][0]);
    const external: ir.RawDecl = [
      ir.rawDeclKind,
      ir.u32,
      'externalFn',
      'wgsl',
      ['fn ', ir.rawSelf, '()->u32{return 0u;}'],
    ];
    const linked = lowerRaw(
      { roots: [raw('fn f()->u32{return helper();}')], directives: [] },
      new Map([['helper', external]]),
    );
    const caller = linked.roots[0] as ir.FnDecl;
    const call = (caller[4][1][0] as ir.ReturnNode)[1] as ir.CallNode;
    expect(call[2][0]).toBe(ir.fnKind);
  });

  it('walks deep structured operands iteratively', () => {
    let expr: ir.ExprNode = [ir.rawExprKind, ir.i32, 'wgsl', ['0i']];
    const one: ir.LiteralNode = [ir.literalKind, ir.i32, 1];
    for (let i = 0; i < 6000; i++) expr = [ir.builtinCallKind, ir.i32, 'max', [expr, one]];
    const lowered = lowerRaw({
      directives: [],
      roots: [[ir.globalConstKind, ir.i32, 'big', expr]],
    });
    expect(lowerRaw(lowered)).toBe(lowered);
  });
});
