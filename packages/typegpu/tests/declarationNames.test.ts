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

// A late error lets earlier items finish generation before the request fails.
const needsF16 = tgpu.fn([d.ptrStorage(d.buffer(6))], d.f32)((_bytes) => 1);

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

  it('releases the names of a function and its dependency after a failed request', () => {
    const linker = unstable_linker();
    const A = tgpu.const(d.f32, 1);
    const reader = tgpu.fn([], d.f32)(() => A.$);

    expect(() => linker.describe([reader, needsF16])).toThrow(/needs the 'f16' extension/);
    const { roots } = linker.describe([reader]);
    const result = linker.output(roots);
    expect(result.declarations.map((r) => r.name)).toEqual(['A', 'reader']);
    expect(result.code).toContain('return A;');
  });
});

describe('dependencies across nested linker requests', () => {
  const A = tgpu.bindGroupLayout({ a: { uniform: d.u32 } });
  const B = tgpu.bindGroupLayout({ b: { uniform: d.u32 } });
  const readA = () => {
    'use gpu';
    return A.$.a;
  };

  function describeTogether(retry: boolean) {
    const linker = unstable_linker();
    const middle = () => {
      'use gpu';
      return readA() + 1;
    };
    if (retry) {
      expect(() => linker.describe([middle, needsF16])).toThrow(/needs the 'f16' extension/);
    }
    const nest = tgpu.comptime(() => {
      linker.describe([readA]);
    });
    const entry = tgpu.computeFn({ workgroupSize: [1] })(() => {
      'use gpu';
      const y = B.$.b + 1;
      const z = middle();
      nest();
      const t = z + y;
    });

    linker.describe([entry]);
    const result = linker.output([entry]);
    expect(result.code.match(/fn readA\(/g)).toHaveLength(1);
    expect(result.code.match(/fn middle\(/g)).toHaveLength(1);
    expect(result.code).toContain('@group(0) @binding(0) var<uniform> a: u32;');
    expect(result.code).toContain('@group(1) @binding(0) var<uniform> b: u32;');
    expect(result.usedBindGroupLayouts).toEqual([A, B]);
  }

  it('keeps both bindings distinct when a nested request reuses a reached dependency', () => {
    describeTogether(false);
  });

  it('restores a wrapper and its bindings after a failed request', () => {
    describeTogether(true);
  });

  it('keeps automatic bindings distinct across a nested request', ({ root }) => {
    const first = root.createUniform(d.u32);
    const second = root.createUniform(d.u32);
    const linker = unstable_linker();
    const readSecond = () => {
      'use gpu';
      return second.$;
    };
    const nest = tgpu.comptime(() => {
      linker.describe([readSecond]);
    });
    const entry = tgpu.computeFn({ workgroupSize: [1] })(() => {
      'use gpu';
      const y = first.$ + 1;
      const sum = y + readSecond();
      nest();
    });
    linker.describe([entry]);
    const result = linker.output([entry]);
    const nested = linker.output([readSecond]);
    expect(nested.code).toContain('@group(0) @binding(0) var<uniform> second: u32;');
    expect(result.code).toContain('@group(0) @binding(0) var<uniform> second: u32;');
    expect(result.code).toContain('@group(0) @binding(1) var<uniform> first: u32;');
    expect(Object.keys(result.catchall?.[1].layout.entries ?? {})).toStrictEqual(['0', '1']);
  });

  it('restores the uniform of a sibling named in a nested request after failure', () => {
    const linker = unstable_linker();
    const nest = tgpu.comptime(() => {
      const { tail } = linker.describe([], { externals: { readA }, template: 'readA()' });
      return tgpu['~unstable'].rawCodeSnippet(tail, d.u32, 'runtime');
    });
    const caller = () => {
      'use gpu';
      return nest().$;
    };

    expect(() => linker.describe([readA, caller, needsF16])).toThrow(/needs the 'f16' extension/);
    linker.describe([caller]);
    const result = linker.output([caller]);
    expect(result.code).toContain('fn caller()');
    expect(result.code).toContain('return readA();');
    expect(result.code.match(/fn readA\(/g)).toHaveLength(1);
    expect(result.code).toContain('@group(0) @binding(0) var<uniform> a: u32;');
    expect(result.usedBindGroupLayouts[0]).toBe(A);
  });

  it.each(['comptime', 'lazy'])('restores a folded helper named by %s after failure', (kind) => {
    const linker = unstable_linker();
    const Arr = d.arrayOf(d.u32, 2);
    const h = tgpu.fn([], Arr)(() => Arr());
    const lookup = () =>
      tgpu['~unstable'].rawCodeSnippet(
        linker.describe([], { externals: { h }, template: 'h()[0]' }).tail,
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

    expect(() => linker.describe([f, needsF16])).toThrow(/needs the 'f16' extension/);
    const { roots } = linker.describe([kind === 'lazy' ? g : f]);
    const { code } = linker.output(roots);
    expect(code).toMatch(/^fn h\(\) -> array<u32, 2>/);
    expect(code).toContain('h()[0]');
  });
});
