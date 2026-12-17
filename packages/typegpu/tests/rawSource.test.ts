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
      'const k=1;\n\nfn f(x: f32, a: array<f32,2>) -> f32 {return x+a[0];}',
    );
  });

  it('uses bare struct aliases for parameters and a spaced return', () => {
    const T = d.struct({ x: d.u32 }).$name('Real');
    const f = tgpu.fn([T], T)('(a:$T) -> Pair {return Pair(a.x);}');
    expect(tgpu.resolve([f])).toContain('fn f(a: Real) -> Real {return Real(a.x);}');
  });

  it('misses compact return aliases and miscounts omitted types', () => {
    const T = d.struct({ x: d.u32 }).$name('Real');
    expect(() => tgpu.resolve([tgpu.fn([], T)('()->Pair{return Pair(1);}')])).toThrow(
      'Type mismatch',
    );
    expect(() => tgpu.resolve([tgpu.fn([T, d.f32])('(a,b:f32){}')])).toThrow('Type mismatch');
  });

  it('keeps suffixes after the first resolvable nested property', () => {
    const value = tgpu.const(d.vec2u, d.vec2u(1)).$name('real');
    expect(
      tgpu.resolve({ template: '\na.b.c.x + a.b.c.y', externals: { a: { b: { c: value } } } }),
    ).toBe('const real: vec2u = vec2u(1);\nreal.x + real.y');
  });

  it('substitutes in comments and spaced fields, but skips contiguous fields and numbers', () => {
    const template = '/* /* Pair */ Pair */ a.Pair+a. Pair+1.5e-2f // Pair';
    expect(tgpu.resolve({ template, externals: { Pair: 3, f: 4 } })).toBe(
      '/* /* 3 */ 3 */ a.Pair+a. 3+1.5e-2f // 3',
    );
  });

  it('substitutes parameters and local declarations, including their uses', () => {
    const f = tgpu.fn([d.u32], d.u32)('(x:u32){let y=x; return y;}').$uses({ x: 1, y: 2 });
    expect(tgpu.resolve([f])).toBe('fn f(1: u32) -> u32 {let 2=1; return 2;}');
  });

  it('resolves declarations and snippets with their own external maps', () => {
    const D = declare('const k=N; // N').$uses({ N: 2 });
    const S = rawCodeSnippet('k+N /* N */', d.u32).$uses({ N: 3 });
    expect(tgpu.resolve({ template: 'D\nconst v=S+N;', externals: { D, S, N: 4 } })).toBe(
      'const k=2; // 2\nconst v=k+3 /* 3 */+4;',
    );
  });

  it('leaves directives in place after generated dependencies', () => {
    const preamble =
      '/* ; */ enable f16; requires readonly_and_readwrite_storage_textures; diagnostic(off, derivative_uniformity);';
    const value = tgpu.const(d.u32, 1).$name('real');
    const source = preamble + '\nconst k=V;';
    const { code, declarations } = tgpu.resolveWithContext({
      template: source,
      externals: { V: value },
    });
    expect(code).toBe('const real: u32 = 1u;' + preamble + '\nconst k=real;');
    expect(declarations).toHaveLength(1);
    expect(tgpu.resolve([declare(source).$uses({ V: value })])).toBe(
      'const real: u32 = 1u;\n\n' + preamble + '\nconst k=real;',
    );
  });

  it('detects positional entry arguments in comments and in resolved names', () => {
    const c = tgpu.computeFn({ in: { idx: d.builtin.localInvocationIndex }, workgroupSize: [1] })(
      '{ // idx\n}',
    );
    expect(tgpu.resolve([c])).toContain('idx: u32');
    const f = tgpu
      .computeFn({ in: { idx: d.builtin.localInvocationIndex }, workgroupSize: [1] })('{let k=v;}')
      .$uses({ v: tgpu.const(d.u32, 1).$name('idx') });
    expect(tgpu.resolve([f])).toContain('fn f(@builtin(local_invocation_index) idx: u32)');
  });
});
