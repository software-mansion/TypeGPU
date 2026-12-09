import { describe, expect } from 'vitest';
import { tgpu, d } from 'typegpu';
import { it } from 'typegpu-testing-utility';

describe('externalDefinitions', () => {
  it('emits calls to external functions, but not their definitions', () => {
    const sampleHeaders = tgpu.fn(
      [d.vec2f],
      d.vec4f,
    )`(uv: vec2f) -> vec4f { return vec4f(uv, 0, 1); }`.$name('sampleHeadersDirect');

    const shade = tgpu.fn(
      [d.vec2f],
      d.f32,
    )((uv) => {
      'use gpu';
      return sampleHeaders(uv).x * 2;
    });

    expect(tgpu.resolve([shade], { externalDefinitions: [sampleHeaders] })).toMatchInlineSnapshot(`
        "fn shade(uv: vec2f) -> f32 {
          return (sampleHeadersDirect(uv).x * 2f);
        }"
      `);
    // The same function gets emitted when it's not external
    expect(tgpu.resolve([shade])).toMatchInlineSnapshot(`
      "fn sampleHeadersDirect(uv: vec2f) -> vec4f { return vec4f(uv, 0, 1); }

      fn shade(uv: vec2f) -> f32 {
        return (sampleHeadersDirect(uv).x * 2f);
      }"
    `);
  });

  it('converts arguments to the types of the external function', () => {
    const hostScale = tgpu.fn([d.f32, d.u32], d.f32)`(a: f32, b: u32) -> f32 { return a; }`.$name(
      'hostScale',
    );

    const main = () => {
      'use gpu';
      return hostScale(1, 2);
    };

    expect(tgpu.resolve([main], { externalDefinitions: [hostScale] })).toMatchInlineSnapshot(`
      "fn main() -> f32 {
        return hostScale(1f, 2u);
      }"
    `);
  });

  it("doesn't emit what only the external function depends on", () => {
    const helper = () => {
      'use gpu';
      return d.f32(1);
    };

    const hostFn = tgpu.fn(
      [],
      d.f32,
    )(() => {
      'use gpu';
      return helper();
    });

    const main = () => {
      'use gpu';
      return hostFn();
    };

    expect(tgpu.resolve([main], { externalDefinitions: [hostFn] })).toMatchInlineSnapshot(`
      "fn main() -> f32 {
        return hostFn();
      }"
    `);
  });

  it('supports structs, constants and variables', () => {
    const HostParticle = d.struct({ pos: d.vec3f, vel: d.vec3f }).$name('HostParticle');
    const hostGravity = tgpu.const(d.f32, 9.81).$name('HOST_GRAVITY');
    const hostCounter = tgpu.privateVar(d.u32).$name('hostCounter');

    const step = tgpu.fn(
      [HostParticle],
      HostParticle,
    )((p) => {
      'use gpu';
      hostCounter.$ += 1;
      return HostParticle({ pos: p.pos + p.vel, vel: p.vel - d.vec3f(0, hostGravity.$, 0) });
    });

    const result = tgpu.resolveWithContext([step], {
      externalDefinitions: [HostParticle, hostGravity, hostCounter],
    });

    expect(result.code).toMatchInlineSnapshot(`
      "fn step_1(p: HostParticle) -> HostParticle {
        hostCounter += 1u;
        return HostParticle((p.pos + p.vel), (p.vel - vec3f(0f, HOST_GRAVITY, 0f)));
      }"
    `);
    expect(result.usedExternalDefinitions.map((def) => def.name).toSorted()).toEqual([
      'HOST_GRAVITY',
      'HostParticle',
      'hostCounter',
    ]);
  });

  it('claims names up front, renaming anything else that wants them', () => {
    const hostFn = tgpu.fn([], d.f32)`() -> f32 { return 1; }`.$name('hostFn');

    const userFn = tgpu
      .fn(
        [],
        d.f32,
      )(() => {
        'use gpu';
        return 2;
      })
      .$name('hostFn');

    const main = () => {
      'use gpu';
      const hostFn_ = userFn();
      return hostFn_ + hostFn();
    };

    const local = tgpu.fn(
      [],
      d.f32,
    )(() => {
      'use gpu';
      const hostFn = d.f32(3);
      return hostFn;
    });

    expect(tgpu.resolve([main, local], { externalDefinitions: [hostFn] })).toMatchInlineSnapshot(`
      "fn hostFn_1() -> f32 {
        return 2f;
      }

      fn main() -> f32 {
        let hostFn_ = hostFn_1();
        return (hostFn_ + hostFn());
      }

      fn local() -> f32 {
        const hostFn_2 = 3f;
        return hostFn_2;
      }"
    `);
  });

  it('lists only the external definitions that the generated code refers to', () => {
    const sampleHeaders = tgpu.fn(
      [d.vec2f],
      d.vec4f,
    )`(uv: vec2f) -> vec4f { return vec4f(); }`.$name('sampleHeadersDirect');
    const unused = tgpu.fn([], d.f32)`() -> f32 { return 1; }`.$name('unusedHostFn');

    const helper = () => {
      'use gpu';
      return sampleHeaders(d.vec2f()).x;
    };

    const main = () => {
      'use gpu';
      return helper() + helper();
    };

    const result = tgpu.resolveWithContext([main], {
      externalDefinitions: [sampleHeaders, unused],
    });

    expect(result.usedExternalDefinitions).toEqual([
      { name: 'sampleHeadersDirect', definition: sampleHeaders },
    ]);
    expect(result.declarations.map((decl) => decl.name)).toEqual(['helper', 'main']);
  });

  it('can be declared once for a whole namespace', () => {
    const hostFn = tgpu.fn([], d.f32)`() -> f32 { return 1; }`.$name('hostFn');
    const names = tgpu['~unstable'].namespace({ externalDefinitions: [hostFn] });

    const first = () => {
      'use gpu';
      return hostFn();
    };

    const userFn = tgpu
      .fn(
        [],
        d.f32,
      )(() => {
        'use gpu';
        return hostFn() + 1;
      })
      .$name('hostFn');

    const firstResult = tgpu.resolveWithContext([first], { names });
    const secondResult = tgpu.resolveWithContext([userFn], { names });

    expect(firstResult.code).toMatchInlineSnapshot(`
      "fn first() -> f32 {
        return hostFn();
      }"
    `);
    expect(secondResult.code).toMatchInlineSnapshot(`
      "fn hostFn_1() -> f32 {
        return (hostFn() + 1f);
      }"
    `);
    expect(secondResult.usedExternalDefinitions.map((def) => def.name)).toEqual(['hostFn']);
  });

  it('throws when a name is already taken', () => {
    const hostFn = tgpu.fn([], d.f32)`() -> f32 { return 1; }`.$name('var');

    expect(() => tgpu.resolve([], { externalDefinitions: [hostFn] })).toThrow(
      "Cannot use 'var' as the name of an external definition, the identifier is already taken.",
    );
  });

  it('throws when a name was taken by an earlier resolution in the same namespace', () => {
    const names = tgpu['~unstable'].namespace();
    const userFn = tgpu.fn([], d.f32)`() -> f32 { return 1; }`.$name('hostFn');
    const hostFn = tgpu.fn([], d.f32)`() -> f32 { return 2; }`.$name('hostFn');

    tgpu.resolve([userFn], { names });

    expect(() => tgpu.resolve([], { names, externalDefinitions: [hostFn] })).toThrow(
      "Cannot use 'hostFn' as the name of an external definition, the identifier is already taken.",
    );
  });

  it('throws when two definitions have the same name', () => {
    const a = tgpu.fn([], d.f32)`() -> f32 { return 1; }`.$name('hostFn');
    const b = tgpu.fn([], d.f32)`() -> f32 { return 2; }`.$name('hostFn');

    expect(() => tgpu.resolve([], { externalDefinitions: [a, b] })).toThrow(
      "Two different external definitions have the same name 'hostFn'.",
    );
  });

  it('throws for unnamed or unsupported definitions', () => {
    const shellless = () => {
      'use gpu';
      return 1;
    };

    expect(() => tgpu.resolve([], { externalDefinitions: [d.struct({ a: d.f32 })] })).toThrow(
      'External definitions need a name',
    );
    expect(() =>
      // @ts-expect-error -- shell-less functions have no fixed signature
      tgpu.resolve([], { externalDefinitions: [shellless] }),
    ).toThrow('as an external definition. Only shelled functions');
  });
});
