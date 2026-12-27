import { tgpu, d } from 'typegpu';
import { describe, expect } from 'vitest';
import { it } from 'typegpu-testing-utility';

describe('d.ref', () => {
  it('fails when using a ref as an external', () => {
    const sup = d.ref(0);

    const foo = () => {
      'use gpu';
      sup.$ += 1;
    };

    expect(() => tgpu.resolve([foo])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:foo
      - fn*:foo(): Cannot use refs (d.ref(...)) from the outer scope.]
    `);
  });

  it('creates a regular looking variable in WGSL', () => {
    const hello = () => {
      'use gpu';
      const ref = d.ref(0);
    };

    expect(tgpu.resolve([hello])).toMatchInlineSnapshot(`
      "fn hello() {
        var ref_1 = 0;
      }"
    `);
  });

  it('fails when trying to initialize a `let` declaration', () => {
    const update = (value: d.ref<number>) => {
      'use gpu';
      value.$ += 1;
    };

    const hello = () => {
      'use gpu';
      // Nuh-uh
      let foo = d.ref(0);
      update(foo);
    };

    expect(() => tgpu.resolve([hello])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:hello
      - fn*:hello(): 'let foo = d.ref(0)' is invalid, cannot initialize 'let' variables with d.ref()
      -----
      - Try 'const foo = d.ref(0)'.
      -----]
    `);
  });

  it('fails when creating a ref with a reference, and assigning it to a variable', () => {
    const hello = () => {
      'use gpu';
      const position = d.vec3f(1, 2, 3);
      const foo = d.ref(position);
    };

    expect(() => tgpu.resolve([hello])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:hello
      - fn*:hello(): 'const foo = d.ref(position)' is invalid, cannot store d.ref(position) in a variable if it references another value. Copy the value passed into d.ref() instead, or inline d.ref(position).]
    `);
  });

  it('allows updating a whole struct from another function', () => {
    type Entity = d.Infer<typeof Entity>;
    const Entity = d.struct({ pos: d.vec3f });

    const clearEntity = (entity: d.ref<Entity>) => {
      'use gpu';
      entity.$ = Entity({ pos: d.vec3f(0, 0, 0) });
    };

    const main = () => {
      'use gpu';
      const entity = Entity({ pos: d.vec3f(1, 2, 3) });
      clearEntity(d.ref(entity));
      // entity.pos should be vec3f(0, 0, 0)
      return entity;
    };

    // Works in JS
    expect(main().pos).toStrictEqual(d.vec3f(0, 0, 0));

    // And on the GPU
    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "struct Entity {
        pos: vec3f,
      }

      fn clearEntity(entity: ptr<function, Entity>) {
        (*entity) = Entity(vec3f());
      }

      fn main() -> Entity {
        var entity = Entity(vec3f(1, 2, 3));
        clearEntity((&entity));
        return entity;
      }"
    `);
  });

  it('allows updating a struct property from another function', () => {
    type Entity = d.Infer<typeof Entity>;
    const Entity = d.struct({ pos: d.vec3f });

    const clearPosition = (entity: d.ref<Entity>) => {
      'use gpu';
      entity.$.pos = d.vec3f();
    };

    const main = () => {
      'use gpu';
      const entity = Entity({ pos: d.vec3f(1, 2, 3) });
      clearPosition(d.ref(entity));
      // entity.pos should be vec3f(0, 0, 0)
      return entity;
    };

    // Works in JS
    expect(main().pos).toStrictEqual(d.vec3f(0, 0, 0));

    // And on the GPU
    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "struct Entity {
        pos: vec3f,
      }

      fn clearPosition(entity: ptr<function, Entity>) {
        (*entity).pos = vec3f();
      }

      fn main() -> Entity {
        var entity = Entity(vec3f(1, 2, 3));
        clearPosition((&entity));
        return entity;
      }"
    `);
  });

  it('allows updating a vector component from another function', () => {
    const clearX = (pos: d.ref<d.v3f>) => {
      'use gpu';
      pos.$.x = 0;
    };

    const main = () => {
      'use gpu';
      const pos = d.vec3f(1, 0, 0);
      clearX(d.ref(pos));
      // pos should be vec3f(0, 0, 0)
      return pos;
    };

    // Works in JS
    expect(main()).toStrictEqual(d.vec3f(0, 0, 0));

    // And on the GPU
    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn clearX(pos: ptr<function, vec3f>) {
        (*pos).x = 0f;
      }

      fn main() -> vec3f {
        var pos = vec3f(1, 0, 0);
        clearX((&pos));
        return pos;
      }"
    `);
  });

  it('allows updating a number from another function', () => {
    const increment = (value: d.ref<number>) => {
      'use gpu';
      value.$ += 1;
    };

    const main = () => {
      'use gpu';
      const value = d.ref(0);
      increment(value);
      return value.$;
    };

    // Works in JS
    expect(main()).toBe(1);

    // And on the GPU
    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn increment(value: ptr<function, i32>) {
        (*value) += 1i;
      }

      fn main() -> i32 {
        var value = 0;
        increment((&value));
        return value;
      }"
    `);
  });

  it('rejects passing d.ref created from non-refs directly into functions', () => {
    const increment = (value: d.ref<number>) => {
      'use gpu';
      value.$ += 1;
    };

    const main = () => {
      'use gpu';
      increment(d.ref(0));
    };

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main
      - fn*:main()
      - d.ref(0): d.ref(0) has to be stored in a variable before use, since '0' is not an existing value that can be referenced.
      -----
      - Try 'const ref = d.ref(0);', and use 'ref' instead.
      -----]
    `);
  });

  it('fails when returning a ref', () => {
    const foo = () => {
      'use gpu';
      const value = d.ref(0);
      return value;
    };

    const bar = () => {
      'use gpu';
      return d.ref(0);
    };

    expect(() => tgpu.resolve([foo])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:foo
      - fn*:foo(): Cannot return 'value' because it is a d.ref]
    `);

    expect(() => tgpu.resolve([bar])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:bar
      - fn*:bar(): Cannot return 'd.ref(0)' because it is a d.ref]
    `);
  });

  it('fails when taking a reference of an argument', () => {
    const advance = (value: d.ref<d.v3f>) => {
      'use gpu';
      value.$.x += 1;
    };

    const foo = (hello: d.v3f) => {
      'use gpu';
      // Trying to cheat and mutate a non-ref argument by taking a reference of it here.
      advance(d.ref(hello));
    };

    const main = () => {
      'use gpu';
      foo(d.vec3f());
    };

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main
      - fn*:main()
      - fn*:foo(vec3f)
      - fn:ref: d.ref(hello) is illegal, cannot take a reference of an argument. Copy the value first, and take a reference of the copy.]
    `);
  });

  it('fails when taking a reference of an naturally ephemeral local definition', () => {
    const myConst = tgpu.const(d.vec2u, d.vec2u());

    function modify(n: d.ref<number>) {
      'use gpu';
      n.$++;
    }

    function good() {
      'use gpu';
      const a = d.f32(1);
      const aRef = d.ref(d.f32(a)); // we copy the value and create a new referencable value
      modify(aRef);
    }

    function bad() {
      'use gpu';
      const a = d.f32(1);
      const aRef = d.ref(a); // we try to reference a scalar
      modify(aRef);
    }

    expect(() => tgpu.resolve([good])).not.toThrow();
    expect(() => tgpu.resolve([bad])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:bad
      - fn*:bad()
      - fn:ref: d.ref(a) is illegal, cannot take a reference to a scalar value.
      -----
      - Try 'd.ref(f32(a));' instead to create a new referencable scalar.
      -----]
    `);
  });

  it('fails when taking a reference of a tgpu.const', () => {
    const myConst = tgpu.const(d.vec2u, d.vec2u());

    function modify(n: d.ref<d.v2u>) {
      'use gpu';
      n.$.x++;
    }

    function good() {
      'use gpu';
      const aRef = d.ref(d.vec2u(myConst.$)); // we copy the value and create a new referencable value
      modify(aRef);
    }

    function bad() {
      'use gpu';
      const aRef = d.ref(myConst.$); // we try to reference a constant
      modify(aRef);
    }

    expect(() => tgpu.resolve([good])).not.toThrow();
    expect(() => tgpu.resolve([bad])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:bad
      - fn*:bad()
      - fn:ref: d.ref(myConst.$) is illegal, cannot take a reference to a constant.
      -----
      - Try 'd.ref(vec2u(myConst.$));' instead to create a new referencable value.
      -----]
    `);
  });

  it('fails when taking a reference of an naturally ephemeral piece of tgpu.const', () => {
    const myConst = tgpu.const(d.vec2u, d.vec2u());

    function modify(n: d.ref<number>) {
      'use gpu';
      n.$++;
    }

    function good() {
      'use gpu';
      const aRef = d.ref(d.u32(myConst.$.x)); // we copy the value and create a new referencable value
      modify(aRef);
    }

    function bad() {
      'use gpu';
      const aRef = d.ref(myConst.$.x); // we try to reference a constant
      modify(aRef);
    }

    expect(() => tgpu.resolve([good])).not.toThrow();
    expect(() => tgpu.resolve([bad])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:bad
      - fn*:bad()
      - fn:ref: d.ref(myConst.$.x) is illegal, cannot take a reference to a constant.
      -----
      - Try 'd.ref(u32(myConst.$.x));' instead to create a new referencable value.
      -----]
    `);
  });

  it('fails when passing a reference of a value to a function expecting a pointer', () => {
    const increment = tgpu.fn([d.ptrFn(d.i32)])((p) => {
      p.$ += 1;
    });

    function bad() {
      'use gpu';
      increment(d.ref(1));
    }

    expect(() => tgpu.resolve([bad])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:bad
      - fn*:bad()
      - d.ref(1): d.ref(1) has to be stored in a variable before use, since '1' is not an existing value that can be referenced.
      -----
      - Try 'const ref = d.ref(1);', and use 'ref' instead.
      -----]
    `);
  });

  it('dereferences a d.ref created from a non-ref value', () => {
    function main() {
      'use gpu';
      const x = d.vec3f(1, 2, 3);
      return d.ref(x.x + 1).$;
    }

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() -> f32 {
        let x = vec3f(1, 2, 3);
        return (x.x + 1f);
      }"
    `);
  });

  it('fails when assigning to a dereferenced d.ref created from a non-ref value', () => {
    function main() {
      'use gpu';
      const x = d.vec3f(1, 2, 3);
      d.ref(x.x + 1).$ = 5;
    }

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main
      - fn*:main(): 'd.ref(x.x + 1).$ = 5' is invalid, because the left side is not a reference to an existing value.]
    `);
  });

  it('fails when taking a reference of a void value', () => {
    function nothing() {
      'use gpu';
    }

    function main() {
      'use gpu';
      d.ref(nothing());
    }

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main
      - fn*:main()
      - fn:ref: d.ref(nothing()) is illegal, cannot determine the WGSL type of 'nothing()'.]
    `);
  });

  it('fails when implicitly passing a non-ref value to a function expecting a pointer', () => {
    const increment = tgpu.fn([d.ptrFn(d.f32)])((p) => {
      p.$ += 1;
    });

    function bad() {
      'use gpu';
      // @ts-expect-error: A value is not a pointer
      increment(1);
    }

    expect(() => tgpu.resolve([bad])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:bad
      - fn*:bad()
      - d.ref(1): d.ref(1) has to be stored in a variable before use, since '1' is not an existing value that can be referenced.
      -----
      - Try 'const ref = d.ref(1);', and use 'ref' instead.
      -----]
    `);
  });

  it('fails when taking a reference of a value of unknown type', () => {
    function main() {
      'use gpu';
      d.ref(Math.sin);
    }

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main
      - fn*:main()
      - fn:ref: d.ref(Math.sin) is illegal, cannot determine the WGSL type of 'Math.sin'.]
    `);
  });

  it('turns an implicit pointer into an explicit one', () => {
    const layout = tgpu.bindGroupLayout({
      positions: { storage: d.arrayOf(d.vec3f), access: 'mutable' },
    });

    const advance = (value: d.ref<d.v3f>) => {
      'use gpu';
      value.$.x += 1;
    };

    const main = () => {
      'use gpu';
      const pos = layout.$.positions[0]!;
      advance(d.ref(pos));
      d.ref(pos);
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<storage, read_write> positions: array<vec3f>;

      fn advance(value: ptr<storage, vec3f, read_write>) {
        (*value).x += 1f;
      }

      fn main() {
        let pos = (&positions[0i]);
        advance(pos);
        pos;
      }"
    `);
  });

  it('disallows implicit casts between incompatible pointer inner types', () => {
    const modifyU32 = tgpu.fn([d.ptrFn(d.u32)])((numRef) => {
      'use gpu';
      numRef.$ += 1;
    });

    const mismatchScalar = tgpu.fn([])(() => {
      'use gpu';
      const num = d.ref(d.f32());
      modifyU32(num);
    });

    expect(() => tgpu.resolve([mismatchScalar])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:mismatchScalar: Cannot convert 'num' of type 'ptr<function, f32, read-write>' to any of the target types: [ptr]]
    `);

    const incrementF32 = tgpu.fn([d.ptrFn(d.f32)])((p) => {
      'use gpu';
      p.$ += 1;
    });

    const mismatchConcretizedLiteral = tgpu.fn([])(() => {
      'use gpu';
      const num = d.ref(1);
      incrementF32(num);
    });

    expect(() => tgpu.resolve([mismatchConcretizedLiteral])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:mismatchConcretizedLiteral: Cannot convert 'num' of type 'ptr<function, i32, read-write>' to any of the target types: [ptr]]
    `);

    const takeU32Array = tgpu.fn([d.ptrFn(d.arrayOf(d.u32, 4))])((arr) => {
      'use gpu';
      arr.$[0] = 1;
    });

    const mismatchArrayElement = tgpu.fn([])(() => {
      'use gpu';
      const arr = d.arrayOf(d.f32, 4)();
      takeU32Array(d.ref(arr));
    });

    expect(() => tgpu.resolve([mismatchArrayElement])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:mismatchArrayElement: Cannot convert 'd.ref(arr)' of type 'ptr<function, arrayOf(f32, 4), read-write>' to any of the target types: [ptr]]
    `);

    const takeF32Array2 = tgpu.fn([d.ptrFn(d.arrayOf(d.f32, 2))])((arr) => {
      'use gpu';
      arr.$[0] = 1;
    });

    const mismatchArrayLength = tgpu.fn([])(() => {
      'use gpu';
      const arr = d.arrayOf(d.f32, 4)();
      takeF32Array2(d.ref(arr));
    });

    expect(() => tgpu.resolve([mismatchArrayLength])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:mismatchArrayLength: Cannot convert 'd.ref(arr)' of type 'ptr<function, arrayOf(f32, 4), read-write>' to any of the target types: [ptr]]
    `);

    const takeF32Array4 = tgpu.fn([d.ptrFn(d.arrayOf(d.f32, 4))])((arr) => {
      'use gpu';
      arr.$[0] = 1;
    });

    const matchingArray = tgpu.fn([])(() => {
      'use gpu';
      const arr = d.arrayOf(d.f32, 4)();
      takeF32Array4(d.ref(arr));
    });

    expect(tgpu.resolve([matchingArray])).toMatchInlineSnapshot(`
      "fn takeF32Array4(arr: ptr<function, array<f32, 4>>) {
        (*arr)[0i] = 1f;
      }

      fn matchingArray() {
        var arr = array<f32, 4>();
        takeF32Array4((&arr));
      }"
    `);
  });
});
