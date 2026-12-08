// oxlint-disable typegpu/no-unwrapped-objects -- testing the adhoc struct inference
import { describe, expect } from 'vitest';
import { tgpu, d } from 'typegpu';
import { adhocStruct, adhocStructsSlot } from 'typegpu/~internal';
import { it } from 'typegpu-testing-utility';

describe('adhoc structs', () => {
  it('is disabled by default', () => {
    const foo = () => {
      'use gpu';
      const obj = { a: 1, b: d.vec2f() };
      return obj.a;
    };

    expect(() => tgpu.resolve([foo])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:foo
      - fn*:foo(): No target type could be inferred for object '{ a: 1, b: d.vec2f() }', please wrap the object in the corresponding schema.]
    `);
  });

  it('infers a struct for a local variable', () => {
    const foo = () => {
      'use gpu';
      const obj = { a: 1, b: d.vec2f(), c: 2.5 };
      return obj.b.x + d.f32(obj.a) + obj.c;
    };

    expect(tgpu.resolve([foo], { config: (cfg) => cfg.with(adhocStructsSlot, true) }))
      .toMatchInlineSnapshot(`
        "struct Obj {
          a: i32,
          b: vec2f,
          c: f32,
        }

        fn foo() -> f32 {
          let obj = Obj(1i, vec2f(), 2.5f);
          return ((obj.b.x + f32(obj.a)) + obj.c);
        }"
      `);
  });

  it('infers struct for parameters and return values of shellless functions', () => {
    const make = (x: number) => {
      'use gpu';
      if (x > 0) {
        return { pos: d.vec2f(x), id: 1 };
      }
      return { pos: d.vec2f(), id: 0 };
    };

    const consume = (obj: { pos: d.v2f; id: number }) => {
      'use gpu';
      return obj.pos.x * d.f32(obj.id);
    };

    const main = tgpu.fn(
      [],
      d.f32,
    )(() => {
      const a = make(2);
      return consume(a) + consume({ pos: d.vec2f(1), id: 3 });
    });

    expect(tgpu.resolve([main], { config: (cfg) => cfg.with(adhocStructsSlot, true) }))
      .toMatchInlineSnapshot(`
        "struct MakeReturn {
          pos: vec2f,
          id: i32,
        }

        fn make(x: i32) -> MakeReturn {
          if ((x > 0i)) {
            return MakeReturn(vec2f(f32(x)), 1i);
          }
          return MakeReturn(vec2f(), 0i);
        }

        fn consume(obj: MakeReturn) -> f32 {
          return (obj.pos.x * f32(obj.id));
        }

        fn main() -> f32 {
          let a = make(2i);
          return (consume(a) + consume(MakeReturn(vec2f(1), 3i)));
        }"
      `);
  });

  it('supports nested objects', () => {
    const foo = () => {
      'use gpu';
      const obj = { inner: { a: d.u32(1) }, arr: [1, 2, 3] };
      return obj.inner.a + d.u32(obj.arr[1]);
    };

    expect(tgpu.resolve([foo], { config: (cfg) => cfg.with(adhocStructsSlot, true) }))
      .toMatchInlineSnapshot(`
        "struct ObjInner {
          a: u32,
        }

        struct Obj {
          inner: ObjInner,
          arr: array<i32, 3>,
        }

        fn foo() -> u32 {
          let obj = Obj(ObjInner(1u), array<i32, 3>(1, 2, 3));
          return (obj.inner.a + u32(obj.arr[1i]));
        }"
      `);
  });

  it('only names structs after variables they are directly assigned to', () => {
    const length2 = (v: { dir: d.v3f }) => {
      'use gpu';
      return v.dir.x * v.dir.x;
    };

    const foo = () => {
      'use gpu';
      const len = length2({ dir: d.vec3f(1) });
      return len;
    };

    expect(tgpu.resolve([foo], { config: (cfg) => cfg.with(adhocStructsSlot, true) }))
      .toMatchInlineSnapshot(`
      "struct AdhocStruct {
        dir: vec3f,
      }

      fn length2(v: AdhocStruct) -> f32 {
        return (v.dir.x * v.dir.x);
      }

      fn foo() -> f32 {
        let len = length2(AdhocStruct(vec3f(1)));
        return len;
      }"
    `);
  });

  it('can be enabled granularly on functions', () => {
    const foo = tgpu.fn(
      [],
      d.f32,
    )(() => {
      const obj = { a: d.f32(1) };
      return obj.a;
    });

    expect(tgpu.resolve([foo.with(adhocStructsSlot, true)])).toMatchInlineSnapshot(`
      "struct Obj {
        a: f32,
      }

      fn foo() -> f32 {
        let obj = Obj(1f);
        return obj.a;
      }"
    `);
  });

  it('respects explicitly expected struct types', () => {
    const Boid = d.struct({ pos: d.vec2f });
    const foo = tgpu.fn(
      [],
      Boid,
    )(() => {
      return { pos: d.vec2f() };
    });

    expect(tgpu.resolve([foo], { config: (cfg) => cfg.with(adhocStructsSlot, true) }))
      .toMatchInlineSnapshot(`
      "struct Boid {
        pos: vec2f,
      }

      fn foo() -> Boid {
        return Boid(vec2f());
      }"
    `);
  });

  it('throws for empty objects', () => {
    const foo = () => {
      'use gpu';
      const obj = {};
      return obj;
    };

    expect(() => tgpu.resolve([foo], { config: (cfg) => cfg.with(adhocStructsSlot, true) }))
      .toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:foo
      - fn*:foo(): Cannot infer a struct type for the empty object '{  }'.]
    `);
  });

  it('throws for values that cannot be struct members', () => {
    const foo = () => {
      'use gpu';
      const obj = { a: 'hello' };
      return obj;
    };

    expect(() => tgpu.resolve([foo], { config: (cfg) => cfg.with(adhocStructsSlot, true) }))
      .toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:foo
        - fn*:foo(): Value '"hello"' of property 'a' in object literal is of unknown type.]
      `);
  });

  it('reuses the same struct across functions and resolutions', () => {
    const a = () => {
      'use gpu';
      return { x: d.f32(1) };
    };
    const b = () => {
      'use gpu';
      return { x: d.f32(2) };
    };
    const main = () => {
      'use gpu';
      return a().x + b().x;
    };

    const opts: Parameters<typeof tgpu.resolve>[1] = {
      config: (cfg) => cfg.with(adhocStructsSlot, true),
    };
    const first = tgpu.resolve([main], opts);
    expect(first).toMatchInlineSnapshot(`
      "struct AReturn {
        x: f32,
      }

      fn a() -> AReturn {
        return AReturn(1f);
      }

      fn b() -> AReturn {
        return AReturn(2f);
      }

      fn main() -> f32 {
        return (a().x + b().x);
      }"
    `);
    expect(tgpu.resolve([main], opts)).toBe(first);
  });
});

describe('adhocStruct cache', () => {
  it('returns the same struct for the same shape', () => {
    const A = adhocStruct({ a: d.f32, b: d.vec3f });
    const B = adhocStruct({ a: d.f32, b: d.vec3f });
    expect(A).toBe(B);
  });

  it('distinguishes property order, names and types', () => {
    const A = adhocStruct({ a: d.f32, b: d.vec3f });
    expect(adhocStruct({ b: d.vec3f, a: d.f32 })).not.toBe(A);
    expect(adhocStruct({ a: d.f32, c: d.vec3f })).not.toBe(A);
    expect(adhocStruct({ a: d.u32, b: d.vec3f })).not.toBe(A);
  });

  it('compares nested schemas by identity', () => {
    const Inner1 = d.struct({ x: d.f32 });
    const Inner2 = d.struct({ x: d.f32 });
    expect(adhocStruct({ inner: Inner1 })).toBe(adhocStruct({ inner: Inner1 }));
    expect(adhocStruct({ inner: Inner1 })).not.toBe(adhocStruct({ inner: Inner2 }));
  });
});
