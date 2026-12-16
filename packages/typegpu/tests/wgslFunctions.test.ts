import { describe, expect, it } from 'vitest';
import { d, tgpu } from 'typegpu';
import {
  createFlattenState,
  findWgslExternals,
  lowerRaw,
  lowerWgsl,
  wgslTarget,
  wgsir as ir,
} from 'typegpu/~internal';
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

  it('keeps binding indices when reusing and re-lowering a mixed graph', () => {
    const layout = tgpu.bindGroupLayout({ value: { uniform: d.u32 } });
    const read = tgpu.fn([], d.u32)(() => layout.$.value);
    const main = tgpu.fn([], d.u32)`() { return read(); }`.$uses({ read });
    const options = { names: namespace(), ...structured };
    resolveToIR([main], options);
    const first = tgpu.resolve([main], options);
    const reused = resolveToIR([main], options);
    const again = lowerWgsl(reused);
    expect(again).toBe(reused);
    expect(first).toContain('@group(0) @binding(0)');
    expect(compileJs(again, { buffers: { value: new Uint32Array([42]) } }).functions.main!()).toBe(
      42,
    );
    expect(wgslTarget.flatten(again, createFlattenState('strict')).code).toBe(first);
    expect(tgpu.resolve([read], { names: options.names })).toBe('');
    expect(tgpu.resolve([main], { names: options.names })).toBe('');
  });

  it('reuses structured dependencies emitted before opting into lowering', () => {
    const layout = tgpu.bindGroupLayout({ value: { uniform: d.u32 } });
    const read = tgpu
      .fn(
        [],
        d.u32,
      )(() => layout.$.value)
      .$name('readUniform');
    const main = tgpu.fn([], d.u32)`() { return read(); }`.$uses({ read });
    const names = namespace();
    expect(tgpu.resolve([read], { names })).toContain('@group(0) @binding(0)');
    const result = tgpu.resolveWithContext([main], { names, ...structured });
    expect(result.declarations).toHaveLength(1);
    expect(result.code).toContain('return readUniform();');
    const other = namespace();
    tgpu.resolve([main], { names: other });
    expect(tgpu.resolve([main], { names: other, ...structured })).toBe('');
  });

  it.each([true, false])(
    'shares a multi-declaration fragment with lowering first = %s',
    (first) => {
      const constants = declare('const a = 1u; const b = 2u;');
      const f = tgpu.fn([], d.u32)`constants () { return a; }`.$uses({ constants });
      const g = tgpu.fn([], d.u32)`constants () { return b; }`.$uses({ constants });
      const names = namespace();
      tgpu.resolve([f], { names, ...(first ? structured : {}) });
      const result = tgpu.resolveWithContext([g], { names, ...(first ? {} : structured) });
      expect(result.declarations).toHaveLength(1);
      expect(result.code).toContain('return b;');
    },
  );

  it.each([true, false])('emits an imported declaration once with lowering first = %s', (first) => {
    const a = declare('const x = 1u;');
    const b = declare('a const z = x;').$uses({ a });
    const names = namespace();
    expect(tgpu.resolve([a], { names, ...(first ? structured : {}) })).toContain('const x');
    const next = tgpu.resolve([b], { names, ...(first ? {} : structured) });
    expect(next).toMatch(/const z(: u32)? = x;/);
    expect(next).not.toContain('const x');
  });

  it.each([true, false])(
    'links a sibling constant in standalone lowering (forward = %s)',
    (forward) => {
      const a = declare('const x = 1u;');
      const f = tgpu.fn([], d.u32)`() { return x; }`.$name('f');
      const module = lowerRaw(resolveToIR(forward ? [f, a] : [a, f]));
      const { code } = wgslTarget.flatten(module, createFlattenState('random'));
      expect(code).toMatch(/const (\w+): u32 = 1u;.*return \1;/s);
      expect(compileJs(module).functions.f!()).toBe(1);
    },
  );

  it.each([true, false])('infers the type of a sibling constant (forward = %s)', (forward) => {
    const a = declare('const x = 1u;');
    const y = declare('const y = x;');
    const { code, module } = tgpu.resolveWithContext(forward ? [y, a] : [a, y], structured);
    expect(code).toContain('const y: u32 = x;');
    expect((module.roots[forward ? 0 : 1] as ir.GlobalConstDecl)[3]).toBe(
      module.roots[forward ? 1 : 0],
    );
  });

  it('resolves a literal name in an imported fragment back to its parent', () => {
    const y = declare('const y = x;');
    const parent = declare('y const x = 1u;').$uses({ y });
    expect(tgpu.resolve([parent], structured)).toContain('const y: u32 = x;');
  });

  it('still rejects a void initializer from a sibling function', () => {
    const a = declare('fn noop() {}');
    const y = declare('const y = noop();');
    expect(() => tgpu.resolve([a, y], structured)).toThrow('void has no representation in WGSL');
  });

  it.each([
    'enable f16;',
    'enable f16; diagnostic(off, derivative_uniformity);',
    'enable f16; const S = 2h;',
  ])('replays %s for standalone modules and emits it once per namespace', (source) => {
    const dep = declare(source);
    const f = tgpu.fn([], d.f16)`dep () { return 1h; }`.$uses({ dep });
    const names = namespace();
    const options = { names, ...structured };
    resolveToIR([f], options);
    const first = tgpu.resolve([f], options);
    expect(first).toMatch(/^enable f16;/);
    const again = resolveToIR([f], options);
    expect(wgslTarget.flatten(again, createFlattenState('strict')).code).toBe(first);
    expect(tgpu.resolve([f], options)).toBe('');
    expect(tgpu.resolve([dep], { names })).toBe('');
  });

  it('distinguishes previously emitted raw enables from caller-supplied extensions', () => {
    const dep = declare('enable f16;');
    const names = namespace();
    expect(tgpu.resolve([dep], { names })).toBe('enable f16;');
    expect(tgpu.resolve([dep], { names, ...structured })).toBe('');
    expect(tgpu.resolve([dep], { names, ...structured, enableExtensions: ['f16'] })).toBe(
      'enable f16;\n\n',
    );
  });

  it('does not repeat an enable from another lowered fragment after a declaration', () => {
    const options = { names: namespace(), ...structured };
    const a = declare('enable f16; const x = 1h;');
    const b = declare('enable f16; const y = 2h;');
    expect(tgpu.resolve([a], options)).toMatch(/^enable f16;/);
    expect(tgpu.resolve([b], options)).toBe('const y: f16 = 2h;');
    expect(tgpu.resolve([b], { names: options.names })).toBe('');
  });

  it.each([true, false])(
    'keeps literal names in nested fragments with inner lowering = %s',
    (inner) => {
      const names = namespace({ names: 'random' });
      const a = declare('const x = 1u; const y = 2u;');
      let prefix = '';
      const nested = tgpu.comptime(() => {
        prefix = tgpu.resolve({
          names,
          externals: { a },
          template: '\na fn sub() -> u32 { return x + y; }',
          ...(inner ? structured : {}),
        });
      });
      const outer = () => {
        'use gpu';
        a.$;
        nested();
        return 5;
      };
      const result = tgpu.resolve([outer], { names, ...(inner ? {} : structured) });
      // The nested resolve completes first and emits the fragment, the outer one finds it emitted
      expect(prefix).toContain('x + y');
      expect(prefix).toMatch(/const x\b.*const y\b/s);
      expect(result).not.toContain('const x');
    },
  );

  it('keeps lowered declaration names visible to a later raw template', () => {
    const names = namespace({ names: 'random' });
    const a = declare('const x = 1u;');
    expect(tgpu.resolve([a], { names, ...structured })).toContain('const x:');
    const code = tgpu.resolve({ names, externals: { a }, template: 'a fn sub()->u32{return x;}' });
    expect(code.trim()).toBe('fn sub()->u32{return x;}');
  });

  it.each([false, true])(
    'keeps literal template names in a fresh state (cached = %s)',
    (cached) => {
      const a = declare('alias T = u32; const x = 1u;');
      const b = declare('a const y = x;').$uses({ a });
      const generated = tgpu.const(d.u32, 2).$name('x');
      const names = namespace({ names: 'random' });
      const unstable_target = { ...wgslTarget, lowerRaw };
      if (cached) tgpu.resolve([b], { names, unstable_target });
      const module = resolveToIR({
        names,
        unstable_target,
        externals: { b, generated },
        template: '\nb fn read() -> T { return x + y + generated; }',
      });
      const { code } = wgslTarget.flatten(module, createFlattenState('random'));
      expect(code).toContain('alias T = u32;');
      expect(code).toContain('const x: u32 = 1u;');
      expect(code).toContain('const y: u32 = x;');
      expect(code).toContain('const x_0: u32 = 2u;');
      expect(code).toContain('fn read() -> T { return x + y + x_0; }');
    },
  );

  it('keeps a raw template bound when lowering without a namespace', () => {
    const a = declare('const x = 1u;');
    const input = resolveToIR({ externals: { a }, template: '\na fn read()->u32{return x;}' });
    const module = lowerRaw(input);
    expect(wgslTarget.flatten(module, createFlattenState('random')).code).toContain('const x:');
  });

  it('keeps names when replaying a declaration and a later raw template into one fresh state', () => {
    const a = declare('const x = 1u;');
    const names = namespace({ names: 'random' });
    const first = tgpu.resolveWithContext([a], { names, ...structured });
    const second = resolveToIR({
      names,
      unstable_target: { ...wgslTarget, lowerRaw },
      externals: { a },
      template: '\na fn read()->u32{return x;}',
    });
    const state = createFlattenState('random');
    expect(wgslTarget.flatten(first.module, state).code).toBe(first.code);
    expect(wgslTarget.flatten(second, state).code.trim()).toBe('fn read()->u32{return x;}');
  });

  it('reserves literal names before allocating generated names and rolls back conflicts', () => {
    const names = namespace({ names: 'random' });
    const options = { names, ...structured };
    const x = tgpu.const(d.u32, 1).$name('x');
    const a = declare('const x_0 = 2u;');
    const first = tgpu.resolve([x, a], options);
    expect(first).toContain('const x_1: u32 = 1u;');
    expect(first).toContain('const x_0: u32 = 2u;');
    const b = declare('enable f16; const y = 2h;');
    const conflict = declare('const x_0 = 3u;');
    expect(() => tgpu.resolve([b, conflict], options)).toThrow(/x_0.*already taken/);
    expect(tgpu.resolve([b], options)).toBe('enable f16;\n\nconst y: f16 = 2h;');
  });

  it('reserves a raw name when a later lowered module first sees it', () => {
    const names = namespace({ names: 'random' });
    const a = declare('diagnostic(off, derivative_uniformity); const x_0 = 2u;');
    const x = tgpu.const(d.u32, 1).$name('x');
    expect(tgpu.resolve([a], { names })).toContain('const x_0 = 2u;');
    expect(tgpu.resolve([a, x], { names, ...structured })).toBe('const x_1: u32 = 1u;');
    expect(tgpu.resolve([a], { names, ...structured })).toBe('');
  });

  it('binds a parameter substituted by an external to the argument at every use', () => {
    const a = tgpu.const(d.f32, 2).$name('v');
    const f = tgpu.fn([d.f32], d.f32)`(a: f32) { return a; }`.$uses({ a }).$name('f');
    const { code, module } = tgpu.resolveWithContext([f], structured);
    expect(code).toMatch(/fn f\(v: f32\) -> f32 \{\s*return v;/);
    expect(compileJs(module).functions.f!(7)).toBe(7);
    expect(instantiateWasm(module).exports.f!(7)).toBe(7);
  });

  it.each(['text', 'value', 'nested'])('binds a %s snippet as a parameter', (kind) => {
    const v = tgpu.const(d.f32, 2).$name('v');
    const text = rawCodeSnippet('v', d.f32);
    const value = rawCodeSnippet('v', d.f32).$uses({ v });
    const nested = rawCodeSnippet('text', d.f32).$uses({ text });
    const a = kind === 'text' ? text : kind === 'value' ? value : nested;
    const f = tgpu.fn([d.f32], d.f32)`(a: f32) { return a; }`.$uses({ a }).$name('f');
    const { code, module } = tgpu.resolveWithContext([f], structured);
    expect(code).toMatch(/fn f\(v: f32\) -> f32 \{\s*return v;/);
    expect(compileJs(module).functions.f!(7)).toBe(7);
    expect(instantiateWasm(module).exports.f!(7)).toBe(7);
  });

  it('lowers a void break snippet as a switch statement with one semicolon', () => {
    const stop = rawCodeSnippet('break', d.Void);
    const counter = tgpu.privateVar(d.u32);
    const sw = tgpu.fn([d.bool])((flag) => {
      switch (1) {
        case 1:
          if (flag) stop.$;
          counter.$++;
          break;
      }
    });
    expect(tgpu.resolve([sw], structured)).toBe(tgpu.resolve([sw]));
  });

  it('parses nested void snippets in the enclosing statement scope', () => {
    const update = rawCodeSnippet('x += 1', d.Void);
    const nested = rawCodeSnippet('update', d.Void).$uses({ update });
    const f = tgpu.fn([], d.u32)`() { var x = 1u; nested; return x; }`.$uses({ nested }).$name('f');
    const module = resolveToIR([f], structured);
    expect(compileJs(module).functions.f!()).toBe(2);
    expect(instantiateWasm(module).exports.f!()).toBe(2);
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
