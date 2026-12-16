import { describe, expect, it } from 'vitest';
import { d, tgpu } from 'typegpu';
import { findWgslExternals, lowerRaw, lowerWgsl, wgslTarget, wgsir as ir } from 'typegpu/~internal';
import { compileJs } from '../src/wgsir/flattenJs.ts';
import { instantiateWasm } from '../src/wgsir/flattenWasm.ts';

const { declare, namespace, rawCodeSnippet, resolveToIR } = tgpu['~unstable'];
const structured = { unstable_target: { ...wgslTarget, lowerRaw: lowerWgsl } };

describe('opt-in WGSL lowering', () => {
  it('only parses when requested, and identifies the failing function', () => {
    const broken = tgpu.fn([])`() { let a = ; }`.$name('broken');
    expect(tgpu.resolve([broken])).toContain('let a = ;');
    expect(resolveToIR([broken]).roots[0]?.[0]).toBe(ir.rawDeclKind);
    expect(() => tgpu.resolve([broken], structured)).toThrow(/broken.*WGSL 1:/);
    expect(() => resolveToIR([broken], structured)).toThrow(SyntaxError);
  });

  it('exposes the same structured module to the target and resolveWithContext', () => {
    const twice = tgpu.fn([d.f32], d.f32)`(x) { return x * 2; }`;
    let received: ir.Module | undefined;
    const result = tgpu.resolveWithContext([twice], {
      unstable_target: {
        ...structured.unstable_target,
        flatten(module, state) {
          received = module;
          return wgslTarget.flatten(module, state);
        },
      },
    });
    expect(result.module).toBe(received);
    expect(result.module.roots[0]?.[0]).toBe(ir.fnKind);
    expect(result.code).toContain('return (x * 2f);');
    expect(resolveToIR([twice], structured)).toStrictEqual(result.module);
  });

  it('keeps namespace identities across resolves', () => {
    const names = namespace();
    const twice = tgpu.fn([d.f32], d.f32)`(x) { return x * 2; }`.$name('twice');
    const four = tgpu.fn([], d.f32)`() { return twice(2); }`.$uses({ twice });
    const first = tgpu.resolveWithContext([twice], { names, ...structured });
    const second = tgpu.resolveWithContext([four], { names, ...structured });
    expect(first.declarations).toHaveLength(1);
    expect(second.declarations).toHaveLength(1);
    expect(second.code).toContain('return twice(2f);');
  });

  it('lowers complete templates, including nested declarations and calls', () => {
    const constants = declare('const offset = 1f; const scale = 2f;');
    const helper = declare('constants fn twice(x: f32) -> f32 { return x * scale; }').$uses({
      constants,
    });
    const options = {
      ...structured,
      template: 'helper fn main() -> f32 { return twice(3) + offset; }',
      externals: { helper },
    };
    const module = resolveToIR(options);
    expect(module.template).toBeUndefined();
    expect(compileJs(module).functions.main!()).toBe(7);
    expect(instantiateWasm(module).exports.main!()).toBe(7);
    expect(tgpu.resolve(options)).toContain('return (twice(3f) + offset);');
  });

  it('lets targets choose whether arbitrary template fragments are legal', () => {
    const options = { template: 'vec3f(1)', externals: {} };
    expect(() => tgpu.resolve({ ...options, ...structured })).toThrow(/module declaration/);
    expect(tgpu.resolve({ ...options, unstable_target: { ...wgslTarget, lowerRaw } })).toBe(
      'vec3f(1)',
    );
  });

  it('accepts a comment-only void snippet as a statement', () => {
    const comment = rawCodeSnippet('// diagnostic', d.Void);
    const main = tgpu
      .fn(
        [],
        d.f32,
      )(() => {
        comment.$;
        return 4;
      })
      .$name('main');
    const module = resolveToIR([main], structured);
    expect(compileJs(module).functions.main!()).toBe(4);
    expect(instantiateWasm(module).exports.main!()).toBe(4);
  });

  it('emits all declarations of a shared fragment once, before their users', () => {
    const names = namespace();
    const constants = declare('const a = 1f; const b = 2f;');
    const f = tgpu.fn([], d.f32)`constants () { return a; }`.$uses({ constants });
    const g = tgpu.fn([], d.f32)`constants () { return b; }`.$uses({ constants });
    const first = tgpu.resolveWithContext([f], { names, ...structured });
    const second = tgpu.resolveWithContext([g], { names, ...structured });
    expect(first.declarations.map((d) => d.name)).toEqual(['a', 'b', 'f']);
    expect(second.declarations.map((d) => d.name)).toEqual(['g']);
    expect(second.code).toContain('return b;');
  });

  it('runs a mixed TGSL and WGSL call graph on JS and Wasm', () => {
    const twice = tgpu.fn([d.f32], d.f32)`(x) { return 2 * x; }`;
    const increment = tgpu.fn([d.f32], d.f32)((x) => twice(x) + 1);
    const main = tgpu.fn([d.f32], d.f32)`(x) { return inc(x); }`
      .$uses({ inc: increment })
      .$name('main');
    const raw = resolveToIR([main]);
    expect(() => compileJs(raw)).toThrow(/lowerRaw/);
    expect(() => instantiateWasm(raw)).toThrow(/lowerRaw/);
    expect(compileJs(raw, { lowerRaw }).functions.main!(3)).toBe(7);
    expect(instantiateWasm(lowerRaw(raw)).exports.main!(3)).toBe(7);
    expect(raw.roots[0]?.[0]).toBe(ir.rawDeclKind);
  });

  it('binds a shared expression to the correct parameter and shadowing local', () => {
    const expr = rawCodeSnippet('cos(x * 5) / 3 - x', d.f32);
    const f = tgpu.fn([d.f32], d.f32)`(x) {
      var y = expr;
      { let x = 0f; y += expr; }
      return y;
    }`
      .$uses({ expr })
      .$name('f');
    const module = resolveToIR([f], structured);
    const expected = Math.cos(5) / 3 - 1 + 1 / 3;
    expect(compileJs(module).functions.f!(1)).toBeCloseTo(expected);
    expect(instantiateWasm(module).exports.f!(1)).toBeCloseTo(expected);
    const code = tgpu.resolve([f], structured);
    expect(code).toContain('let x_1 = 0f;');
    expect(code).toContain('cos((x_1 * 5f))');
  });

  it('allows reachability by actual calls after lowering', () => {
    const f = tgpu.fn([], d.f32)`() { return 1f; }`.$name('f');
    const unused = tgpu.fn([])`() {}`.$name('unused');
    const g = tgpu.fn([], d.f32)`() { return f(); }`.$uses({ f, unused });
    const [main, callee] = resolveToIR([g, f], structured).roots;
    const ret = (main as ir.FnDecl)[4][1].at(-1) as ir.ReturnNode;
    expect((ret[1] as ir.CallNode)[2]).toBe(callee);
    expect(tgpu.resolve([g], structured)).not.toContain('unused');
  });
});

describe('finding externals in complete WGSL', () => {
  it('ignores comments, declarations, parameters, members and shadowed names', () => {
    const names = findWgslExternals(
      `struct S { member: f32 }
       fn f(p: S) -> f32 {
         // ignored
         /* also /* ignored */ */
         let local = p . member;
         { let x = local; return later(x) + gain; }
       }
       fn later(x: f32) -> f32 { return sin(x); }`,
      ['S', 'f', 'p', 'member', 'ignored', 'also', 'x', 'local', 'later', 'gain', 'sin'],
    );
    expect(names).toEqual(new Set(['gain', 'sin']));
  });

  it('looks up initializers before the declaration enters scope', () => {
    expect(findWgslExternals('fn f() { let x = x; _ = x; }', ['x'])).toEqual(new Set(['x']));
  });
});
