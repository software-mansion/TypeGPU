import { describe, expect } from 'vitest';
import { tgpu, d, unstable_linker } from 'typegpu';
import { it } from 'typegpu-testing-utility';

describe('declaration names', () => {
  it('does not name a declaration after a template enumerant', ({ root }) => {
    const counter = root.createMutable(d.u32).$name('read_write');
    const scale = tgpu.privateVar(d.f32).$name('rgba8unorm');

    const fn = () => {
      'use gpu';
      const write = counter.$ + 1;
      scale.$ = d.f32(write);
    };

    expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<storage, read_write> read_write_1: u32;

      var<private> rgba8unorm_1: f32;

      fn fn_1() {
        let write_1 = (read_write_1 + 1u);
        rgba8unorm_1 = f32(write_1);
      }"
    `);
  });

  it('does not name an immediate after its own address space', () => {
    const level = tgpu['~unstable'].immediateVar(d.f32).$name('immediate');
    const fn = tgpu.fn([], d.f32)(() => level.$);

    expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
      "var<immediate> immediate_1: f32;

      fn fn_1() -> f32 {
        return immediate_1;
      }"
    `);
  });

  it('still accepts a template enumerant as a struct member name', () => {
    const Access = d.struct({ read: d.u32, write: d.u32 });

    expect(tgpu.resolve([Access])).toMatchInlineSnapshot(`
      "struct Access {
        read: u32,
        write: u32,
      }"
    `);
  });
});

describe('names across the requests of a linker', () => {
  it('defines direct dependencies only once', () => {
    const Boid = d.struct({
      pos: d.vec3f,
    });

    const linker = unstable_linker();
    const first = linker.describe([], { template: 'var<private> foo: Boid;', externals: { Boid } });
    const second = linker.describe([], {
      template: 'var<private> bar: Boid;',
      externals: { Boid },
    });

    expect(first.fresh.map((r) => r.code)).toMatchInlineSnapshot(`
      [
        "struct Boid {
        pos: vec3f,
      }",
      ]
    `);
    expect(first.tail).toMatchInlineSnapshot(`"var<private> foo: Boid;"`);
    // Boid was named by the first request, so the second one adds nothing
    expect(second.fresh).toEqual([]);
    expect(second.roots).toEqual(first.roots);
    expect(second.tail).toMatchInlineSnapshot(`"var<private> bar: Boid;"`);
  });

  it('defines transitive dependencies only once', () => {
    const Boid = d.struct({
      pos: d.vec3f,
    });

    const createBoid = tgpu.fn(
      [],
      Boid,
    )(() => {
      return Boid();
    });

    const updateBoid = tgpu.fn([d.ptrFn(Boid)])((boid) => {
      boid.$.pos.x += 1;
    });

    const linker = unstable_linker();
    const first = linker.describe([createBoid]);
    const second = linker.describe([updateBoid]);

    expect(first.fresh.map((r) => r.code).join('\n\n')).toMatchInlineSnapshot(`
      "struct Boid {
        pos: vec3f,
      }

      fn createBoid() -> Boid {
        return Boid();
      }"
    `);
    expect(second.fresh.map((r) => r.code).join('\n\n')).toMatchInlineSnapshot(`
      "fn updateBoid(boid: ptr<function, Boid>) {
        (*boid).pos.x += 1f;
      }"
    `);
    expect(linker.output([updateBoid]).code).toMatchInlineSnapshot(`
      "struct Boid {
        pos: vec3f,
      }

      fn updateBoid(boid: ptr<function, Boid>) {
        (*boid).pos.x += 1f;
      }"
    `);
  });

  it('handles name collision', () => {
    const linker = unstable_linker();
    let first: string, second: string;
    {
      const Boid = d.struct({
        pos: d.vec3f,
      });
      const createBoid = tgpu.fn(
        [],
        Boid,
      )(() => {
        return Boid();
      });
      first = linker.output(linker.describe([createBoid]).roots).code;
    }

    {
      const Boid = d.struct({
        pos: d.vec3i,
      });
      const createBoid = tgpu.fn(
        [],
        Boid,
      )(() => {
        return Boid();
      });
      second = linker.output(linker.describe([createBoid]).roots).code;
    }

    expect(first).toMatchInlineSnapshot(`
      "struct Boid {
        pos: vec3f,
      }

      fn createBoid() -> Boid {
        return Boid();
      }"
    `);
    expect(second).toMatchInlineSnapshot(`
      "struct Boid_1 {
        pos: vec3i,
      }

      fn createBoid_1() -> Boid_1 {
        return Boid_1();
      }"
    `);
  });

  // The failed resolve consumes both names and the retry omits A.
  it.fails('forgets the names of a resolution that failed', () => {
    const A = tgpu.const(d.f32, 1).$name('A');
    const reader = tgpu
      .fn(
        [d.ptrStorage(d.buffer(6))],
        d.f32,
      )((_bytes) => {
        'use gpu';
        return A.$;
      })
      .$name('reader');
    const names = tgpu['~unstable'].namespace();

    expect(() => tgpu.resolve([reader], { names })).toThrow(/needs the 'f16' extension/);
    // Neither `reader` nor `A` was emitted, so both are declared under their own names
    expect(tgpu.resolve([reader], { names, enableExtensions: ['f16'] })).toBe(`enable f16;

const A: f32 = 1f;

fn reader(_bytes: ptr<storage, buffer<6>, read>) -> f32 {
  return A;
}`);
  });
});

describe('dependencies across nested resolves', () => {
  const A = tgpu.bindGroupLayout({ a: { uniform: d.u32 } });
  const B = tgpu.bindGroupLayout({ b: { uniform: d.u32 } });
  const readA = () => {
    'use gpu';
    return A.$.a;
  };

  function resolveTogether(when: 'before' | 'before read' | 'after read' | 'after failure') {
    const names = tgpu['~unstable'].namespace();
    const middle = () => {
      'use gpu';
      return readA() + 1;
    };
    let prefix = '';
    const resolveA = () => {
      prefix = tgpu.resolve([readA], { names });
    };
    if (when === 'before') {
      resolveA();
    }
    if (when === 'after failure') {
      expect(() => tgpu.resolve([middle, Number.NaN as never], { names })).toThrow();
    }
    const nest = tgpu.comptime(resolveA);
    const entry = tgpu.computeFn({ workgroupSize: [1] })(() => {
      'use gpu';
      const y = B.$.b + 1;
      if (when === 'before read') {
        nest();
      }
      const z = middle();
      if (when === 'after read' || when === 'after failure') {
        nest();
      }
      const t = z + y;
    });

    const result = tgpu.resolveWithContext([entry], { names });
    const joined = prefix + '\n' + result.code;
    expect(joined.match(/fn readA\(/g)).toHaveLength(1);
    expect(joined.match(/fn middle\(/g)).toHaveLength(1);
    const uniforms = [
      ...joined.matchAll(/@group\((\d+)\) @binding\(0\) var<uniform> ([ab]): u32;/g),
    ];
    expect(uniforms).toHaveLength(2);
    expect(new Set(uniforms.map((match) => match[1])).size).toBe(2);
    for (const [, group, name] of uniforms) {
      expect(result.usedBindGroupLayouts[Number(group)]).toBe(name === 'a' ? A : B);
    }
  }

  it('keeps both bindings distinct when a nested resolve reuses a reached dependency', () => {
    resolveTogether('after read');
  });

  // The later resolve starts numbering at zero again.
  it.fails('keeps both bindings distinct when a prior resolve emitted one uniform', () => {
    resolveTogether('before');
  });

  // The nested and outer resolves both assign group zero.
  it.fails('keeps both bindings distinct when the nested resolve reaches a uniform first', () => {
    resolveTogether('before read');
  });

  // The failed resolve consumes the wrapper and its dependency.
  it.fails('restores a cached wrapper and its bindings after a failed generation', () => {
    resolveTogether('after failure');
  });

  it('keeps automatic bindings distinct across a nested resolve', ({ root }) => {
    const first = root.createUniform(d.u32);
    const second = root.createUniform(d.u32);
    const names = tgpu['~unstable'].namespace();
    const readSecond = () => {
      'use gpu';
      return second.$;
    };
    let prefix = '';
    const nest = tgpu.comptime(() => {
      prefix = tgpu.resolve([readSecond], { names });
    });
    const entry = tgpu.computeFn({ workgroupSize: [1] })(() => {
      'use gpu';
      const y = first.$ + 1;
      const sum = y + readSecond();
      nest();
    });
    const result = tgpu.resolveWithContext([entry], { names });
    const joined = prefix + '\n' + result.code;
    expect(joined).toMatch(/@group\(0\) @binding\([01]\) var<uniform> first: u32;/);
    expect(joined).toMatch(/@group\(0\) @binding\([01]\) var<uniform> second: u32;/);
    expect(joined.match(/@binding\(0\)/g)).toHaveLength(1);
    expect(joined.match(/@binding\(1\)/g)).toHaveLength(1);
    expect(Object.keys(result.catchall?.[1].layout.entries ?? {})).toStrictEqual(['0', '1']);
  });

  // The retry omits the caller and the helper needed by the nested function.
  it.fails('restores the uniform of a sibling named in a nested resolve after failure', () => {
    const names = tgpu['~unstable'].namespace();
    let prefix = '';
    const nest = tgpu.comptime(() => {
      prefix = tgpu.resolve({
        names,
        externals: { readA },
        template: '\nfn sub()->u32{return readA();}',
      });
    });
    const caller = () => {
      'use gpu';
      nest();
      return 5;
    };
    expect(() => tgpu.resolve([readA, caller, Number.NaN as never], { names })).toThrow();
    const result = tgpu.resolve([caller], { names });
    const joined = prefix + '\n' + result;
    expect(joined).toContain('fn sub()->u32{return readA();}');
    expect(joined).toContain('fn caller()');
    expect(joined.match(/fn readA\(/g)).toHaveLength(1);
    expect(joined).toContain('@group(0) @binding(0) var<uniform> a: u32;');
  });

  // A retry loses the folded helper even when the cached text still calls it.
  it.fails.each(['comptime', 'lazy'])(
    'restores a folded helper named by %s after failure',
    (kind) => {
      const names = tgpu['~unstable'].namespace();
      const Arr = d.arrayOf(d.u32, 2);
      const h = tgpu.fn([], Arr)(() => Arr());
      const lookup = () =>
        tgpu['~unstable'].rawCodeSnippet(
          tgpu.resolve({ names, externals: { h }, template: 'h()[0]' }),
          d.u32,
        );
      const expression = tgpu.comptime(lookup);
      const lazy = tgpu.lazy(lookup);
      const f = () => {
        'use gpu';
        const n = h().length;
        return (kind === 'lazy' ? lazy.$ : expression().$) + d.u32(n);
      };
      const g = () => {
        'use gpu';
        const n = h().length;
        return 1 + lazy.$ + d.u32(n);
      };

      expect(() => tgpu.resolve([f, Number.NaN as never], { names })).toThrow();
      const code = tgpu.resolve([kind === 'lazy' ? g : f], { names });
      expect(code).toMatch(/^fn h\(\) -> array<u32, 2>/);
      expect(code).toContain('h()[0]');
    },
  );
});
