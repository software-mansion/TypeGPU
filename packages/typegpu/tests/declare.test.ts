import { describe, expect, it } from 'vitest';
import { d, tgpu } from 'typegpu';

describe('tgpu.declare', () => {
  it('should inject provided declaration when resolving a function', () => {
    const declaration = tgpu['~unstable'].declare('@group(0) @binding(0) var<uniform> val: f32;');

    const empty = tgpu.fn([])`declaration () { /* do nothing */ }`.$uses({ declaration });

    expect(tgpu.resolve([empty])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> val: f32;

      fn empty() { /* do nothing */ }"
    `);
  });

  it('should replace declaration statement in raw wgsl', () => {
    const declaration = tgpu['~unstable'].declare('@group(0) @binding(0) var<uniform> val: f32;');

    const empty = tgpu.fn([])`() { declaration }`.$uses({ declaration });

    expect(tgpu.resolve([empty])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> val: f32;

      fn empty() {  }"
    `);
  });

  it('should inject all provided declarations', () => {
    const decl1 = tgpu['~unstable'].declare('@group(0) @binding(0) var<uniform> val: f32;');
    const decl2 = tgpu['~unstable'].declare(`\
struct Output {
  x: u32,
}`);

    const empty = tgpu.fn([])`decl1 decl2 () { /* do nothing */ }`.$uses({ decl1, decl2 });

    expect(tgpu.resolve([empty])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> val: f32;

      struct Output {
        x: u32,
      }

      fn empty() { /* do nothing */ }"
    `);
  });

  it('should replace nested declarations', () => {
    const declaration = tgpu['~unstable']
      .declare('@group(0) @binding(0) var<uniform> val: f32; nested')
      .$uses({
        nested: tgpu['~unstable'].declare('struct Output { x: u32 }'),
      });

    const empty = tgpu.fn([])`declaration () { /* do nothing */ }`.$uses({ declaration });

    expect(tgpu.resolve([empty])).toMatchInlineSnapshot(`
      "struct Output { x: u32 }

      @group(0) @binding(0) var<uniform> val: f32; 

      fn empty() { /* do nothing */ }"
    `);
  });

  it('should resolve declaration with its own externals', () => {
    const Output = d.struct({
      x: d.u32,
    });

    const declaration = tgpu['~unstable']
      .declare('@group(0) @binding(0) var<uniform> val: Output;')
      .$uses({ Output });

    const empty = tgpu.fn([])`declaration () { /* do nothing */ }`.$uses({ declaration });

    expect(tgpu.resolve([empty])).toMatchInlineSnapshot(`
      "struct Output {
        x: u32,
      }

      @group(0) @binding(0) var<uniform> val: Output;

      fn empty() { /* do nothing */ }"
    `);
  });

  it('works with TGSL functions', () => {
    const declaration = tgpu['~unstable'].declare('@group(0) @binding(0) var<uniform> val: f32;');

    const main = tgpu.fn(
      [],
      d.f32,
    )(() => {
      declaration.$;
      return 2;
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> val: f32;

      fn main() -> f32 {
        return 2f;
      }"
    `);
  });

  // The string generator keeps the folded helper as well as its declarations.
  it.fails('keeps a declaration whose only user was folded away', () => {
    const A = d.arrayOf(d.f32, 2);
    const decl = tgpu['~unstable'].declare('const K = 9;');
    const assertion = tgpu['~unstable'].declare('const_assert K == 9;');
    const k = tgpu['~unstable'].rawCodeSnippet('K', d.i32);
    const h = tgpu.fn(
      [],
      A,
    )(() => {
      'use gpu';
      decl.$;
      assertion.$;
      return A();
    });
    const run = () => {
      'use gpu';
      // The length is known at compile time, so the call to `h` is dropped
      return h().length + k.$;
    };

    expect(tgpu.resolve([run])).toBe(`fn run() -> i32 {
  return (2i + K);
}

const K = 9;

const_assert K == 9;`);
  });

  it('is a noop in JS', () => {
    const declaration = tgpu['~unstable'].declare('@group(0) @binding(0) var<uniform> val: f32;');

    const main = () => {
      'use gpu';
      declaration.$;
      return 2 + 2;
    };

    expect(main()).toBe(4);
  });

  it('has a readable toString', () => {
    const declaration = tgpu['~unstable'].declare('@group(0) @binding(0) var<uniform> val: f32;');

    // oxlint-disable-next-line typescript/no-base-to-string
    expect(`${declaration}`).toMatchInlineSnapshot(
      `"declare: @group(0) @binding(0) var<uniform> val: f32;"`,
    );
  });

  it("throws when '$uses' is called multiple times", () => {
    const declaration = tgpu['~unstable']
      .declare('@group(0) @binding(0) var<myStruct> val: f32;')
      .$uses({ myStruct: d.struct({ p: d.u32 }) });

    expect(() =>
      declaration.$uses({ myStruct: d.struct({ p: d.u32 }) }),
    ).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot call '$uses' multiple times. If you wish to override dependencies, use slots or accessors instead.]`,
    );
  });

  it('should not require .$ in template resolve', () => {
    const declaration = tgpu['~unstable'].declare('const C = 4;');

    expect(
      tgpu.resolve({
        externals: { declaration },
        template: `
declaration
fn helper() -> i32 {
  return C;
}`,
      }),
    ).toMatchInlineSnapshot(`
      "const C = 4;

      fn helper() -> i32 {
        return C;
      }"
    `);
  });

  // The folded helper is still emitted between the directives and the caller.
  it.fails('puts directives first, even when the function using them was folded away', () => {
    const Pair = d.arrayOf(d.f32, 2);
    const enable = tgpu['~unstable'].declare('enable f16;');
    const diagnostic = tgpu['~unstable'].declare('diagnostic(off, derivative_uniformity);');
    const helper = tgpu.fn(
      [],
      Pair,
    )(() => {
      'use gpu';
      enable.$;
      diagnostic.$;
      return Pair();
    });
    const run = () => {
      'use gpu';
      return d.f16(helper().length);
    };

    expect(tgpu.resolve([run])).toBe(`enable f16;

diagnostic(off, derivative_uniformity);

fn run() -> f16 {
  return 2h;
}`);
  });

  // The folded helper still separates the commented directives from the caller.
  it.fails('moves comments with directives reached through a folded call', () => {
    const Pair = d.arrayOf(d.f32, 2);
    const half = '// use half floats\nenable f16;';
    const rule = '/* /* inner */ ; */ diagnostic(off, derivative_uniformity);';
    const enable = tgpu['~unstable'].declare(half);
    const diagnostic = tgpu['~unstable'].declare(rule);
    const helper = tgpu.fn(
      [],
      Pair,
    )(() => {
      'use gpu';
      enable.$;
      diagnostic.$;
      return Pair();
    });
    const run = () => {
      'use gpu';
      return d.f16(helper().length);
    };

    expect(tgpu.resolve([run])).toContain(half + '\n\n' + rule + '\n\nfn run');
  });

  // Mixed declarations stay intact after earlier globals.
  it.fails('moves only leading directives from mixed declarations', () => {
    const K = tgpu.const(d.f32, 1);
    const first = tgpu['~unstable'].declare('enable /* ; */ f16; // keep\nconst qq=1;');
    const second = tgpu['~unstable'].declare(
      '/* feature */ requires readonly_and_readwrite_storage_textures;\ndiagnostic(off, derivative_uniformity); const rr=2;',
    );
    const { declarations } = tgpu.resolveWithContext([K, first, second]);
    expect(declarations.map(({ code }) => code)).toEqual([
      'enable /* ; */ f16;',
      '/* feature */ requires readonly_and_readwrite_storage_textures;\ndiagnostic(off, derivative_uniformity);',
      'const K: f32 = 1f;',
      ' // keep\nconst qq=1;',
      ' const rr=2;',
    ]);
  });

  // The string generator appends template directives after their dependencies.
  it.fails('hoists template directives before dependencies and emits each enable once', () => {
    const f = tgpu.fn([], d.f16)('(){return 1h;}');
    const template =
      '\n// half\nenable f16;\ndiagnostic(off, derivative_uniformity);\nfn g()->f16{return f();}';
    const code = tgpu.resolve({ externals: { f }, template });
    expect(code).toBe(
      '\n// half\nenable f16;\ndiagnostic(off, derivative_uniformity);\n\nfn f() -> f16 {return 1h;}\nfn g()->f16{return f();}',
    );
    const again = tgpu.resolve({ externals: { f }, template, enableExtensions: ['f16'] });
    expect(again.match(/enable f16;/g)).toHaveLength(1);
    expect(again).toContain('// half');
  });

  // Mixed dependencies stay unsplit and the template diagnostic follows a constant.
  it.fails('excludes template directives from the list of generated declarations', () => {
    const template = 'enable f16;\nconst X=1h;';
    const result = tgpu.resolveWithContext({ externals: {}, template });
    expect(result.code).toBe(template);
    expect(result.declarations).toEqual([]);

    const dep = tgpu['~unstable'].declare('enable f16; const X=1h;');
    const diagnostic = 'diagnostic(off, derivative_uniformity);';
    const mixed = tgpu.resolveWithContext({ externals: { dep }, template: diagnostic + '\ndep' });
    expect(mixed.code).toContain('enable f16;\n\n' + diagnostic + '\n\n const X=1h;');
    expect(mixed.declarations.map(({ code }) => code)).toEqual(['enable f16;', ' const X=1h;']);
  });

  it('leaves text that only starts like a directive untouched', () => {
    const K = tgpu.const(d.f32, 1);
    for (const prefix of [
      'enable=1;enable=1;done',
      'enable 3 of 3;',
      'enable "something";',
      'enable foo bar;',
      'enable foo,,bar;',
      'requires=1;',
      'requires;',
      'diagnostic print;',
      'diagnostic(off);',
      'diagnostic(off, x) extra;',
    ]) {
      const template = prefix + '\nK';
      expect(tgpu.resolve({ externals: { K }, template })).toBe('const K: f32 = 1f;' + template);
    }
  });

  // Repeated extensions survive in both the options and the declaration.
  it.fails('preserves comments when only some of the extensions were enabled before', () => {
    const decl = tgpu['~unstable'].declare('enable f16, /* feature */ subgroups, f16;');
    const code = tgpu.resolve([decl], { enableExtensions: ['f16', 'f16'] });
    expect(code.match(/f16/g)).toHaveLength(1);
    expect(code).toContain('/* feature */');
    expect(code).toContain('enable subgroups;');
  });

  // A previously reached constant is emitted before the enable.
  it.fails('puts directives first when the function using them is called after other code', () => {
    const K = tgpu.const(d.f32, 1);
    const enable = tgpu['~unstable'].declare('enable f16;');
    const helper = () => {
      'use gpu';
      enable.$;
      return d.f16(K.$);
    };
    const run = () => {
      'use gpu';
      const k = K.$;
      return helper() + d.f16(k);
    };

    expect(tgpu.resolve([run])).toBe(`enable f16;

const K: f32 = 1f;

fn helper() -> f16 {
  return f16(K);
}

fn run() -> f16 {
  const k = K;
  return (helper() + f16(k));
}`);
  });

  it('leaves a template in place when only comments and directives come before it', () => {
    const fn = '\nenable f16; D fn demo()->f16{return 1h;}\nfn outer()->f16{return demo();}';
    for (const text of [
      '// shader',
      '/* shader */',
      'diagnostic(off,derivative_uniformity); // shader',
      'enable f16; // shader',
    ]) {
      const D = tgpu['~unstable'].declare(text);
      expect(tgpu.resolve({ externals: { D }, template: fn })).toBe(text + fn.replace('D', ''));
    }
  });

  // The enable stays on the same line as the remaining template text.
  it.fails('keeps the line break of hoisted template directives', () => {
    const K = tgpu.const(d.f16, 1).$name('K');
    for (const text of ['// shader', 'diagnostic(off,derivative_uniformity); // shader']) {
      const D = tgpu['~unstable'].declare(text);
      const code = tgpu.resolve({
        externals: { K, D },
        template: '\nenable f16; K D fn demo()->f16{return K;}\nfn outer()->f16{return demo();}',
      });
      // A trailing line comment can't reach `fn demo`
      expect(code).toContain('\n K  fn demo()->f16{return K;}\nfn outer');
      expect(code.split('\n').filter((line) => line.includes('//'))).toEqual([text]);
    }
  });
});

describe('directives next to comments', () => {
  const { declare } = tgpu['~unstable'];

  // The preceding line comment swallows the first line of the template.
  it.fails.each(['enable f16;', 'diagnostic(off,derivative_uniformity);'])(
    'keeps %s active after a declaration ending in a line comment',
    (directive) => {
      const A = tgpu.const(d.u32, 1).$name('size');
      const D = declare('// shader');
      const code = tgpu.resolve({
        externals: { A, D },
        template: directive + '\nfn fun()->u32{return A;} D',
      });

      expect(code.startsWith(directive)).toBe(true);
      expect(code).toContain('// shader\nfn fun()->u32{return size;}');
    },
  );

  // Directives stay in source order after standalone comments.
  it.fails('moves a declared directive before a comment-only declaration', () => {
    const code = tgpu.resolve([declare('// a'), declare('enable f16;')]);
    expect(code).toBe('enable f16;\n\n// a');
  });

  // Separate declarations emit the same enable twice.
  it.fails('deduplicates enables from separate declarations and keeps their comments', () => {
    const code = tgpu.resolve([declare('enable f16;'), declare('enable f16; // x')]);
    expect(code.match(/enable f16;/g)).toHaveLength(1);
    expect(code).toContain('// x');
  });
});

it('retains explicit roots but folds away their only call site', () => {
  const { declare, rawCodeSnippet } = tgpu['~unstable'];
  const enable = declare('// half precision\nenable f16;');
  const K = declare('const K = 9;');
  const assertion = declare('const_assert K == 9;');
  const k = rawCodeSnippet('K', d.i32);
  const Arr = d.arrayOf(d.f32, 2);
  const helper = tgpu.fn(
    [],
    Arr,
  )(() => {
    'use gpu';
    enable.$;
    K.$;
    assertion.$;
    return Arr();
  });
  const run = () => {
    'use gpu';
    return d.f16(helper().length + k.$);
  };

  const code = tgpu.resolve([run]);
  expect(code).toMatch(/^\/\/ half precision\nenable f16;/);
  expect(code).toContain('const K = 9;');
  expect(code).toContain('const_assert K == 9;');
  expect(code).toContain('return f16((2i + K));');
});

it('excludes a leading directive from declarations in a template with no dependencies', () => {
  const template = 'enable f16;\nconst X=1h;';
  const result = tgpu.resolveWithContext({ externals: {}, template });
  expect(result.code).toBe(template);
  expect(result.declarations).toEqual([]);
});
