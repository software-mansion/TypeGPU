import { describe, expect, it } from 'vitest';
import { rawSource } from '../../src/core/resolve/rawSource.ts';
import { tokenize } from '../../src/wgsir/tokenize.ts';
import { tgpu, d } from 'typegpu';

describe('automatic externals', () => {
  function aliases(code: string, argTypes: unknown[]) {
    return { ...rawSource(code, {}, { argTypes, returnType: d.Void }).automatic };
  }

  const Particle = d.struct({
    position: d.vec3f,
    color: d.vec4f,
  });

  const Light = d.struct({
    ambient: d.vec4f,
    intensity: d.f32,
  });

  it('extracts struct argument types with their names', () => {
    expect(
      aliases('(a: vec4f, b: Particle, c: Light) {}', [d.vec4f, Particle, Light]),
    ).toStrictEqual({ Particle, Light });
  });

  it('gets the names from argument list in WGSL implementation', () => {
    expect(aliases('(b: P, a: vec4f, c: L) -> L {}', [Particle, d.vec4f, Light])).toStrictEqual({
      P: Particle,
      L: Light,
    });
  });

  it('works when builtins are present', () => {
    expect(
      aliases('(@builtin(workgroup_id) WorkGroupID : vec3u, a: vec4f, b: Particle, c: Light) {}', [
        d.vec3u,
        d.vec4f,
        Particle,
        Light,
      ]),
    ).toStrictEqual({ Particle, Light });
  });

  it('works with unusual whitespace', () => {
    expect(
      aliases(
        `( WorkGroupID : vec3u
      , 
        a   : A   , 
        @builtin(workgroup_id) b
        
  : B, 
         
        c: C
      ) -> vec4f {}`,
        [d.vec3u, Particle, Particle, Particle],
      ),
    ).toStrictEqual({ A: Particle, B: Particle, C: Particle });
  });
});

describe('external name collisions', () => {
  it("throws when rawWgsl entrypoint has an 'Out' external", () => {
    const vertexFn = tgpu.vertexFn({
      out: { position: d.builtin.position },
    })`{ return Out(); }`.$uses({ Out: d.struct({ prop: d.u32 }) });
    const fragmentFn = tgpu.fragmentFn({
      out: { color: d.location(0, d.vec4f) },
    })`{ return Out(); }`.$uses({ Out: d.struct({ prop: d.u32 }) });

    expect(() => tgpu.resolve([vertexFn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - vertexFn:vertexFn: Key 'Out' appears in externals despite already being used for argument/return type. Please rename this external.]
    `);

    expect(() => tgpu.resolve([fragmentFn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fragmentFn:fragmentFn: Key 'Out' appears in externals despite already being used for argument/return type. Please rename this external.]
    `);
  });

  it("allows an 'Out' external in TGSL implemented entrypoints", () => {
    const Out = d.struct({ prop: d.u32 });
    const vertexFn = tgpu.vertexFn({
      out: { position: d.builtin.position },
    })(() => {
      'use gpu';
      const out = Out();
      return { position: d.vec4f() };
    });
    const fragmentFn = tgpu.fragmentFn({
      out: d.vec4f,
    })(() => {
      'use gpu';
      const out = Out();
      return d.vec4f();
    });

    expect(tgpu.resolve([vertexFn])).toMatchInlineSnapshot(`
      "struct Out {
        prop: u32,
      }

      struct vertexFn_Output {
        @builtin(position) position: vec4f,
      }

      @vertex fn vertexFn() -> vertexFn_Output {
        let out = Out();
        return vertexFn_Output(vec4f());
      }"
    `);

    expect(tgpu.resolve([fragmentFn])).toMatchInlineSnapshot(`
      "struct Out {
        prop: u32,
      }

      @fragment fn fragmentFn() -> @location(0) vec4f {
        let out = Out();
        return vec4f();
      }"
    `);
  });

  it("throws when rawWgsl entrypoint has an 'in' external", () => {
    const vertexFn = tgpu.vertexFn({
      in: { vId: d.builtin.vertexIndex },
      out: { position: d.builtin.position },
    })`{ return d.vec4f(in); }`.$uses({ in: 1 });
    const fragmentFn = tgpu.fragmentFn({
      in: { uv: d.vec2f },
      out: d.vec4f,
    })`{ return d.vec4f(in); }`.$uses({ in: 1 });
    const computeFn = tgpu.computeFn({
      in: { gid: d.builtin.globalInvocationId },
      workgroupSize: [1],
    })`{ let x = in; }`.$uses({ in: 1 });

    expect(() => tgpu.resolve([vertexFn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - vertexFn:vertexFn: Key 'in' appears in externals despite already being used for argument/return type. Please rename this external.]
    `);
    expect(() => tgpu.resolve([fragmentFn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fragmentFn:fragmentFn: Key 'in' appears in externals despite already being used for argument/return type. Please rename this external.]
    `);
    expect(() => tgpu.resolve([computeFn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - computeFn:computeFn: Key 'in' appears in externals despite already being used for argument/return type. Please rename this external.]
    `);
  });

  // no test for 'in' in TGSL since it cannot occur naturally

  it('throws when rawWgsl fn has an external colliding with argument type', () => {
    const Schema = d.struct({ p: d.u32 });
    const myFn = tgpu.fn([Schema])`(a: S) { let b = S(); }`.$uses({ S: 1 });

    expect(() => tgpu.resolve([myFn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:myFn: Key 'S' appears in externals despite already being used for argument/return type. Please rename this external.]
    `);
  });

  it('allows redundant external colliding with argument type', () => {
    const Schema = d.struct({ p: d.u32 });
    const myFn = tgpu.fn([Schema])`(a: S) { let b = S(); }`.$uses({ S: Schema });

    expect(tgpu.resolve([myFn])).toMatchInlineSnapshot(`
      "struct Schema {
        p: u32,
      }

      fn myFn(a: Schema) { let b = Schema(); }"
    `);
  });

  it('throws when rawWgsl fn has an external colliding with return type', () => {
    const Schema = d.struct({ p: d.u32 });
    const myFn = tgpu.fn([], Schema)`() -> S { let a = S(); }`.$uses({ S: 1 });

    expect(() => tgpu.resolve([myFn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:myFn: Key 'S' appears in externals despite already being used for argument/return type. Please rename this external.]
    `);
  });

  it('allows for nested external name collision', () => {
    const Schema = d.struct({ p: d.u32 });
    const myFn = tgpu.fn([], Schema)`() -> S { let a = EXT.S; }`.$uses({ EXT: { S: 1 } });

    expect(tgpu.resolve([myFn])).toMatchInlineSnapshot(`
      "struct Schema {
        p: u32,
      }

      fn myFn() -> Schema { let a = 1; }"
    `);
  });

  it('allows redundant external colliding with return type', () => {
    const Schema = d.struct({ p: d.u32 });
    const myFn = tgpu.fn([], Schema)`() -> S { let a = S(); }`.$uses({ S: Schema });

    expect(tgpu.resolve([myFn])).toMatchInlineSnapshot(`
      "struct Schema {
        p: u32,
      }

      fn myFn() -> Schema { let a = Schema(); }"
    `);
  });

  it('does not modify original externals', () => {
    const ext = { n: 1 };
    const vertexFn = tgpu.vertexFn({
      in: { vId: d.builtin.vertexIndex },
      out: { position: d.builtin.position },
    })`{ let a = n; return Out(); }`.$uses(ext);

    tgpu.resolve([vertexFn]);

    expect(ext).toStrictEqual({ n: 1 });
  });

  it('does not break when an unused unresolvable external is passed', () => {
    const fn = tgpu.fn([])`() {
    let a = ext;
  }`.$uses({ ext: 1, unused: () => {} });

    expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
      "fn fn_1() {
          let a = 1;
        }"
    `);
  });

  it("throws when calling '$uses' on a function with metadata", () => {
    const fn = tgpu.fn([])(() => {
      'use gpu';
    });

    expect(() => tgpu.resolve([fn.$uses({})])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:fn: Cannot call '$uses' on functions whose metadata was provided by unplugin-typegpu.]
    `);
  });

  it("throws when calling '$uses' on a function twice", () => {
    const fn = tgpu.fn([])`{
      let a = EXT;
    }`.$uses({ EXT: 1 });

    expect(() => fn.$uses({ EXT: 2 })).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot call '$uses' multiple times. If you wish to override dependencies, use slots or accessors instead.]`,
    );
  });
});

function identifiers(str: string) {
  return [...tokenize(str)]
    .filter((t) => t.kind === 'ident')
    .map((t) => t.text)
    .join(' ');
}

function chains(str: string) {
  const keys = Object.fromEntries(
    identifiers(str)
      .split(' ')
      .map((key) => [key, 1]),
  );
  return rawSource(str, keys)
    .parts.flatMap((part) => (typeof part === 'string' ? [] : [part.text]))
    .join(' ');
}

describe('external tokens', () => {
  describe('identifiers', () => {
    it('correctly recognizes wgsl identifiers', () => {
      expect(identifiers(' ident ')).toMatchInlineSnapshot(`"ident"`);
      expect(identifiers(' _ident ')).toMatchInlineSnapshot(`"_ident"`);
      expect(identifiers(' ident_1 ')).toMatchInlineSnapshot(`"ident_1"`);
      expect(identifiers(' café_ඞඞඞ ')).toMatchInlineSnapshot(`"café_ඞඞඞ"`);
    });

    it('stops at non-ident characters', () => {
      expect(identifiers(' ident;ident ')).toMatchInlineSnapshot(`"ident ident"`);
      expect(identifiers(' ident.ident ')).toMatchInlineSnapshot(`"ident ident"`);
      expect(identifiers(' ident)ident ')).toMatchInlineSnapshot(`"ident ident"`);
      expect(identifiers(' ident+ident ')).toMatchInlineSnapshot(`"ident ident"`);
      expect(identifiers(' ident/ident ')).toMatchInlineSnapshot(`"ident ident"`);
    });

    it('accepts dollar signs', () => {
      expect(identifiers(' $ ')).toMatchInlineSnapshot(`"$"`);
      expect(identifiers(' $ident ')).toMatchInlineSnapshot(`"$ident"`);
      expect(identifiers(' ident$ident ')).toMatchInlineSnapshot(`"ident$ident"`);
      expect(identifiers(' ident$$ident ')).toMatchInlineSnapshot(`"ident$$ident"`);
    });
  });

  describe('chains', () => {
    it('correctly recognizes prop chains', () => {
      expect(chains(' p1 ')).toMatchInlineSnapshot(`"p1"`);
      expect(chains(' p1.p2 ')).toMatchInlineSnapshot(`"p1.p2"`);
      expect(chains(' p1.p2.p3.p4.p5 ')).toMatchInlineSnapshot(`"p1.p2.p3.p4.p5"`);
      expect(chains(' p1.$ ')).toMatchInlineSnapshot(`"p1.$"`);
    });

    it('does not match non prop chains', () => {
      expect(chains(' 1.0 ')).toMatchInlineSnapshot(`""`);
      expect(chains(' .5f ')).toMatchInlineSnapshot(`""`);
      expect(chains(' .prop ')).toMatchInlineSnapshot(`""`);
      expect(chains(' p1 . p2 ')).toBe('p1 . p2');
      expect(chains(' call().x ')).toMatchInlineSnapshot(`"call"`);
      expect(chains(' arr[i].x ')).toMatchInlineSnapshot(`"arr i"`);
      expect(chains(' (v1 + v2).x ')).toMatchInlineSnapshot(`"v1 v2"`);
      expect(chains(' x,y ')).toMatchInlineSnapshot(`"x y"`);
    });
  });
});
