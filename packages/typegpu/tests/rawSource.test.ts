import { describe, expect, it } from 'vitest';
import { d, tgpu } from 'typegpu';

const { declare, rawCodeSnippet } = tgpu['~unstable'];

describe('raw source boundaries', () => {
  it('discards the prefix and attributes and preserves the body from the first live brace', () => {
    const f = tgpu
      .fn(
        [d.u32],
        d.u32,
      )('D /* () { */ fn other(@location(0) a,) -> @location(1) u32 // {\n{ return a; }  ')
      .$uses({ D: declare('const k=1;') });
    expect(tgpu.resolve([f])).toBe('const k=1;\n\nfn f(a: u32) -> u32 { return a; }  ');
  });

  it('accepts a snippet parameter, an external count and an invisible header dependency', () => {
    const f = tgpu
      .fn(
        [d.f32, d.arrayOf(d.f32, 2)],
        d.f32,
      )('(P, a:array<f32,N>)->f32 D {return x+a[0];}')
      .$uses({ P: rawCodeSnippet('x: f32', d.f32), N: 2, D: declare('const k=1;') });
    expect(tgpu.resolve([f])).toBe(
      'const k=1;\n\nfn f(x: f32, a: array<f32, 2>) -> f32 {return x+a[0];}',
    );
  });

  it('uses bare struct aliases for parameters and a spaced return', () => {
    const T = d.struct({ x: d.u32 }).$name('Real');
    const f = tgpu.fn([T], T)('(a:$T) -> Pair {return Pair(a.x);}');
    expect(tgpu.resolve([f])).toContain('fn f(a: Real) -> Real {return Real(a.x);}');
  });

  it('binds compact return aliases and counts omitted types', () => {
    const T = d.struct({ x: d.u32 }).$name('Real');
    expect(tgpu.resolve([tgpu.fn([], T)('()->Pair{return Pair(1);}')])).toContain(
      '-> Real {return Real(1);}',
    );
    expect(tgpu.resolve([tgpu.fn([T, d.f32])('(a,b:f32){}')])).toContain('(a: Real, b: f32)');
  });

  it('keeps suffixes after the first resolvable nested property', () => {
    const value = tgpu.const(d.vec2u, d.vec2u(1)).$name('real');
    expect(
      tgpu.resolve({ template: '\na.b.c.x + a.b.c.y', externals: { a: { b: { c: value } } } }),
    ).toBe('const real = vec2u(1);\n\n\nreal.x + real.y');
  });

  it('skips comments, fields and numbers', () => {
    const template = '/* /* Pair */ Pair */ a.Pair+a. Pair+1.5e-2f // Pair';
    expect(tgpu.resolve({ template, externals: { Pair: 3, f: 4 } })).toBe(template);
  });

  it('protects parameters and local declarations, including their uses', () => {
    const f = tgpu.fn([d.u32], d.u32)('(x:u32){let y=x; return y;}').$uses({ x: 1, y: 2 });
    expect(tgpu.resolve([f])).toBe('fn f(x: u32) -> u32 {let y=x; return y;}');
  });

  it('resolves declarations and snippets with their own external maps', () => {
    const D = declare('const k=N; // N').$uses({ N: 2 });
    const S = rawCodeSnippet('k+N /* N */', d.u32).$uses({ N: 3 });
    expect(tgpu.resolve({ template: 'D\nconst v=S+N;', externals: { D, S, N: 4 } })).toBe(
      'const k=2; // N\n\n\nconst v=k+3 /* N */+4;',
    );
  });

  it('moves leading directives before generated dependencies', () => {
    const preamble =
      '/* ; */ enable f16; requires readonly_and_readwrite_storage_textures; diagnostic(off, derivative_uniformity);';
    const value = tgpu.const(d.u32, 1).$name('real');
    const source = preamble + '\nconst k=V;';
    const { code, declarations } = tgpu.resolveWithContext({
      template: source,
      externals: { V: value },
    });
    const directives = preamble
      .replace('; requires', ';\nrequires')
      .replace('; diagnostic', ';\ndiagnostic');
    expect(code).toBe(directives + '\n\nconst real = 1u;\n\n\nconst k=real;');
    expect(declarations).toHaveLength(1);
    expect(tgpu.resolve([declare(source).$uses({ V: value })])).toBe(code);
  });

  it('ignores comments and coincidental generated names when choosing entry inputs', () => {
    const c = tgpu.computeFn({ in: { idx: d.builtin.localInvocationIndex }, workgroupSize: [1] })(
      '{ // idx\n}',
    );
    expect(tgpu.resolve([c])).toContain('fn c()');
    const f = tgpu
      .computeFn({ in: { idx: d.builtin.localInvocationIndex }, workgroupSize: [1] })('{let k=v;}')
      .$uses({ v: tgpu.const(d.u32, 1).$name('idx') });
    expect(tgpu.resolve([f])).toContain('fn f() {let k=idx;}');
  });
});

describe('raw lexical scopes', () => {
  it('reserves local names while resolving dependencies', () => {
    const T = d.struct({ x: d.u32 }).$name('Pair');
    const f = tgpu.fn([d.u32], T)('(Pair:u32)->T{return T(Pair);}');
    expect(tgpu.resolve([f])).toContain('fn f(Pair: u32) -> Pair_1 {return Pair_1(Pair);}');
  });

  it('binds only the store and element type, even if a template head shares its name', () => {
    const T = d.struct({ x: d.u32 }).$name('Real');
    const f = tgpu.fn(
      [d.ptrFn(d.arrayOf(T, 2))],
      T,
    )('(a:ptr<function,array<array,2>>)->array{var b:array<array,2>;return b[0];}');
    expect(tgpu.resolve([f])).toContain(
      '(a: ptr<function, array<Real, 2>>) -> Real {var b:array<Real,2>;return b[0];}',
    );
  });

  it('does not silently choose between two automatic types with the same spelling', () => {
    const t = tgpu.fn([d.struct({ x: d.u32 }), d.struct({ y: d.u32 })])('(p:T,q:T){}');
    expect(() => tgpu.resolve([t])).toThrow("Key 'T'");
  });

  it('leaves enum attributes and members alone, and substitutes numeric attributes', () => {
    const template =
      'struct S { @location(L) @interpolate(flat) L:u32, } fn f(L:u32)->u32{return L;}';
    expect(tgpu.resolve({ template, externals: { flat: 1, L: 3 } })).toBe(
      template.replace('(L)', '(3)'),
    );
  });

  it('uses the outer scope in initializers and restores it after a block or for loop', () => {
    const f = tgpu.fn([])('(){{let x=x;_=x;}for(var x=0u;x<1u;x++){_=x;}_=x;}').$uses({ x: 7 });
    expect(tgpu.resolve([f])).toBe('fn f() {{let x=7;_=x;}for(var x=0u;x<1u;x++){_=x;}_=7;}');
  });

  it('keeps free entry inputs reached through nested snippets', () => {
    const value = rawCodeSnippet('idx', d.u32);
    const inner = rawCodeSnippet('value', d.u32).$uses({ value });
    const c = tgpu
      .computeFn({ in: { idx: d.builtin.localInvocationIndex }, workgroupSize: [1] })('{_=inner;}')
      .$uses({ inner });
    expect(tgpu.resolve([c])).toContain('fn c(@builtin(local_invocation_index) idx: u32) {_=idx;}');
  });

  it('preserves a line boundary at a hoisted template directive', () => {
    const D = declare('// shader');
    const code = tgpu.resolve({
      template: '\nenable f16; D fn f()->f16{return 1h;}',
      externals: { D },
    });
    expect(code).toContain('// shader\n\n  fn f()');
  });

  it('keeps directives in front of a raw function and omits malformed directives from hoisting', () => {
    const f = tgpu.fn(
      [],
      d.f16,
    )('diagnostic(off,derivative_uniformity); enable f16; () {return 1h;}');
    expect(tgpu.resolve([f])).toBe(
      'enable f16;\ndiagnostic(off, derivative_uniformity);\n\nfn f() -> f16 {return 1h;}',
    );
    const V = tgpu.const(d.u32, 1).$name('real');
    expect(tgpu.resolve({ template: 'enable = V;', externals: { V } })).toBe(
      'const real = 1u;\n\nenable = real;',
    );
  });

  it('retains the compact spelling of entire compound type externals', () => {
    const A = d.arrayOf(d.f32, 2);
    const f = tgpu.fn([A])('(a:A){}').$uses({ A });
    expect(tgpu.resolve([f])).toBe('fn f(a: array<f32, 2>) {}');
  });
});

it('preserves a gap between binary and unary minus when minifying', () => {
  const f = tgpu.fn([d.i32], d.i32)('(a){ return a - /* space */ -1; }');
  expect(tgpu.resolve([f], { unstable_minify: true })).toBe('fn f(a:i32)->i32{return a- -1;}');
});

it('binds only automatic header aliases in shared nested snippets, with fresh names per caller', () => {
  const T = d.struct({ x: d.u32 }).$name('A');
  const U = d.struct({ x: d.u32 }).$name('B');
  const S = rawCodeSnippet('Alias(N)', T).$uses({ N: 1 });
  const outer = rawCodeSnippet('/* Alias */ S', T).$uses({ S });
  const a = tgpu.fn([], T)('()->Alias{return outer;}').$uses({ outer });
  const b = tgpu.fn([], U)('()->Alias{return outer;}').$uses({ outer });
  const code = tgpu.resolve([a, b]);
  expect(code).toContain('fn a() -> A {return /* Alias */ A(1);}');
  expect(code).toContain('fn b() -> B {return /* Alias */ B(1);}');
});

it('keeps literal aliases supplied by a snippet dependency out of caller scope', () => {
  const T = d.struct({ x: d.u32 }).$name('Real');
  const D = declare('alias Alias=vec2u;');
  const S = rawCodeSnippet('D Alias(2,3).x', d.u32).$uses({ D });
  const f = tgpu.fn([T], d.u32)('(p:Alias){return S+Alias(p.x).x;}').$uses({ S });
  expect(tgpu.resolve([f])).toContain('return  Alias(2,3).x+Real(p.x).x;');
});

it('counts zero-width declaration references as dependencies in a parameter list', () => {
  const D = declare('const k=1u;');
  const f = tgpu.fn([], d.u32)('(D)->u32 D {return k;}').$uses({ D });
  expect(tgpu.resolve([f])).toBe('const k=1u;\n\nfn f() -> u32 {return k;}');
});

it('binds snippet aliases using the lexical scope at each insertion', () => {
  const T = d.struct({ x: d.u32 }).$name('Real');
  const S = rawCodeSnippet('Alias', T);
  const f = tgpu.fn([], T)('()->Alias{{let Alias=1u;_=S;}return S(2);}').$uses({ S });
  expect(tgpu.resolve([f])).toContain('let Alias=1u;_=Alias;}return Real(2);');
});
