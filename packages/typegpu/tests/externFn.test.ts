import { describe, expect, expectTypeOf } from 'vitest';
import { tgpu, d, isTgpuFn, type TgpuFn } from 'typegpu';
import { it } from 'typegpu-testing-utility';

describe('tgpu.fn(...).extern()', () => {
  it('emits calls, but no definition', () => {
    const sampleHeaders = tgpu.fn([d.vec2f], d.vec4f).extern('sampleHeadersDirect');

    const shade = tgpu.fn(
      [d.vec2f],
      d.f32,
    )((uv) => {
      'use gpu';
      return sampleHeaders(uv).x * 2;
    });

    expect(tgpu.resolve([shade])).toMatchInlineSnapshot(`
      "fn shade(uv: vec2f) -> f32 {
        return (sampleHeadersDirect(uv).x * 2f);
      }"
    `);
  });

  it('converts arguments to the declared types', () => {
    const hostScale = tgpu.fn([d.f32, d.u32], d.f32).extern('hostScale');

    const main = () => {
      'use gpu';
      return hostScale(1, 2);
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() -> f32 {
        return hostScale(1f, 2u);
      }"
    `);
  });

  it('throws when called with arguments of the wrong type', () => {
    const hostScale = tgpu.fn([d.f32], d.f32).extern('hostScale');

    const main = () => {
      'use gpu';
      // @ts-expect-error -- wrong argument type
      return hostScale(d.vec2f());
    };

    expect(() => tgpu.resolve([main])).toThrow();
  });

  it('has the same type as a function with the same signature', () => {
    const sampleHeaders = tgpu.fn([d.vec2f], d.vec4f).extern('sampleHeadersDirect');

    expectTypeOf(sampleHeaders).toEqualTypeOf<TgpuFn<(arg_0: d.Vec2f) => d.Vec4f>>();
    expect(isTgpuFn(sampleHeaders)).toBe(true);
    expect(String(sampleHeaders)).toBe('extern:sampleHeadersDirect');
  });

  it('keeps its name when other functions are named the same, renaming them instead', () => {
    const hostFn = tgpu.fn([], d.f32).extern('hostFn');

    const userFn = tgpu
      .fn(
        [],
        d.f32,
      )(() => {
        'use gpu';
        return 1;
      })
      .$name('hostFn');

    const main = () => {
      'use gpu';
      return hostFn() + userFn();
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn hostFn_1() -> f32 {
        return 1f;
      }

      fn main() -> f32 {
        return (hostFn() + hostFn_1());
      }"
    `);
  });

  it('throws when its name is already taken by a function resolved before it', () => {
    const hostFn = tgpu.fn([], d.f32).extern('hostFn');

    const userFn = tgpu
      .fn(
        [],
        d.f32,
      )(() => {
        'use gpu';
        return 1;
      })
      .$name('hostFn');

    const main = () => {
      'use gpu';
      return userFn() + hostFn();
    };

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main
      - fn*:main()
      - extern:hostFn: Cannot use 'hostFn' as the name of an extern function, the identifier is already taken. Externs keep their exact name, so they cannot be renamed to avoid the clash. If it clashes with one of your functions, resolve the extern before it (e.g. list it first in 'tgpu.resolve').]
    `);
    // Resolving the extern first claims the name before anything else can take it
    expect(tgpu.resolve([hostFn, main])).toMatchInlineSnapshot(`
      "fn hostFn_1() -> f32 {
        return 1f;
      }

      fn main() -> f32 {
        return (hostFn_1() + hostFn());
      }"
    `);
  });

  it('throws when its name is a reserved word', () => {
    const hostFn = tgpu.fn([], d.f32).extern('var');

    const main = () => {
      'use gpu';
      return hostFn();
    };

    expect(() => tgpu.resolve([main])).toThrow(
      "Cannot use 'var' as the name of an extern function, the identifier is already taken.",
    );
  });

  it('throws on an invalid name right away', () => {
    expect(() => tgpu.fn([], d.f32).extern('not valid')).toThrow(
      "Invalid extern function name 'not valid'",
    );
  });

  it('throws when shadowed by a local variable', () => {
    const externs = { hostFn: tgpu.fn([], d.f32).extern('hostFn') };

    const main = () => {
      'use gpu';
      const hostFn = d.f32(1);
      return hostFn + externs.hostFn();
    };

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main
      - fn*:main()
      - fn:hostFn: Cannot call extern function 'hostFn', it is shadowed by a local variable with the same name.]
    `);
  });

  it('renames locals declared after the extern was resolved', () => {
    const hostFn = tgpu.fn([], d.f32).extern('hostFn');
    const externs = { hostFn };

    const main = tgpu.fn(
      [],
      d.f32,
    )(() => {
      'use gpu';
      const a = externs.hostFn();
      const hostFn = d.f32(1);
      return a + hostFn;
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() -> f32 {
        let a = hostFn();
        const hostFn_1 = 1f;
        return (a + hostFn_1);
      }"
    `);
  });

  it('allows declaring the same extern twice with the same signature', () => {
    const a = tgpu.fn([d.vec2f], d.vec4f).extern('hostFn');
    const b = tgpu.fn([d.vec2f], d.vec4f).extern('hostFn');

    const main = () => {
      'use gpu';
      return a(d.vec2f()) + b(d.vec2f());
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() -> vec4f {
        return (hostFn(vec2f()) + hostFn(vec2f()));
      }"
    `);
  });

  it('throws when the same name is declared with different signatures', () => {
    const a = tgpu.fn([d.vec2f], d.vec4f).extern('hostFn');
    const b = tgpu.fn([d.vec3f], d.vec4f).extern('hostFn');

    const main = () => {
      'use gpu';
      return a(d.vec2f()) + b(d.vec3f());
    };

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main
      - fn*:main()
      - extern:hostFn: Extern function 'hostFn' was already declared with a different signature: (vec2f) -> vec4f vs (vec3f) -> vec4f]
    `);
  });

  it('lists the externs called by the resolution', () => {
    const sampleHeaders = tgpu.fn([d.vec2f], d.vec4f).extern('sampleHeadersDirect');
    const unused = tgpu.fn([], d.f32).extern('unusedHostFn');

    const helper = () => {
      'use gpu';
      return sampleHeaders(d.vec2f()).x;
    };

    const main = () => {
      'use gpu';
      return helper() + helper();
    };

    const result = tgpu.resolveWithContext([unused, main]);

    expect(result.externs).toEqual([
      { name: 'sampleHeadersDirect', argTypes: [d.vec2f], returnType: d.vec4f },
    ]);
    // The extern doesn't show up among declarations
    expect(result.declarations.map((decl) => decl.name)).toEqual(['helper', 'main']);
  });

  it('reserves its name across resolutions sharing a namespace', () => {
    const names = tgpu['~unstable'].namespace();
    const hostFn = tgpu.fn([], d.f32).extern('hostFn');

    const first = tgpu.resolveWithContext([hostFn], { names });
    expect(first.code).toBe('');

    const userFn = tgpu
      .fn(
        [],
        d.f32,
      )(() => {
        'use gpu';
        return hostFn() + 1;
      })
      .$name('hostFn');

    const second = tgpu.resolveWithContext([userFn], { names });
    expect(second.code).toMatchInlineSnapshot(`
      "fn hostFn_1() -> f32 {
        return (hostFn() + 1f);
      }"
    `);
    expect(second.externs.map((e) => e.name)).toEqual(['hostFn']);
  });

  it('can be the default value of a function-typed slot', () => {
    const sampleHeaders = tgpu.fn([d.vec2f], d.vec4f).extern('sampleHeadersDirect');
    const sampleSlot = tgpu.slot<TgpuFn<(uv: d.Vec2f) => d.Vec4f>>(sampleHeaders);

    const custom = tgpu.fn(
      [d.vec2f],
      d.vec4f,
    )((uv) => {
      'use gpu';
      return d.vec4f(uv, 0, 1);
    });

    const main = () => {
      'use gpu';
      return sampleSlot.$(d.vec2f(0.5));
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() -> vec4f {
        return sampleHeadersDirect(vec2f(0.5));
      }"
    `);
    expect(tgpu.resolve([main], { config: (cfg) => cfg.with(sampleSlot, custom) }))
      .toMatchInlineSnapshot(`
        "fn custom(uv: vec2f) -> vec4f {
          return vec4f(uv, 0f, 1f);
        }

        fn main() -> vec4f {
          return custom(vec2f(0.5));
        }"
      `);
  });

  it('ignores slot bindings, and cannot be renamed or given dependencies', () => {
    const hostFn = tgpu.fn([], d.f32).extern('hostFn');
    const slot = tgpu.slot(1);

    expect(hostFn.with(slot, 2)).toBe(hostFn);
    expect(hostFn.pipe((cfg) => cfg.with(slot, 2))).toBe(hostFn);
    expect(() => hostFn.$name('other')).toThrow("Cannot rename extern function 'hostFn'");
    expect(() => hostFn.$uses({})).toThrow("Cannot call '$uses' on extern function 'hostFn'");
  });

  it('is returned as-is when passed to a shell with the same signature', () => {
    const hostFn = tgpu.fn([d.f32], d.f32).extern('hostFn');

    expect(tgpu.fn([d.f32], d.f32)(hostFn)).toBe(hostFn);
  });

  it('cannot be called on the CPU', () => {
    const hostFn = tgpu.fn([d.f32], d.f32).extern('hostFn');

    expect(() => hostFn(1)).toThrow("Cannot call extern function 'hostFn' on the CPU");
  });
});
