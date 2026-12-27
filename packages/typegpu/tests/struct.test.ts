import { describe, expect, expectTypeOf } from 'vitest';
import {
  alignmentOf,
  arrayOf,
  f16,
  f32,
  i32,
  sizeOf,
  struct,
  u32,
  type v3u,
  vec2f,
  vec2h,
  vec2u,
  vec3f,
  vec3h,
  vec3u,
} from 'typegpu/data';
import { readFromArrayBuffer, tgpu, writeToArrayBuffer, d } from 'typegpu';
import type { Infer } from 'typegpu/data';
import { frexp } from 'typegpu/std';
import { it } from 'typegpu-testing-utility';

describe('struct', () => {
  it('aligns struct properties when measuring', () => {
    const TestStruct = struct({
      x: u32,
      y: vec3u,
    });
    expect(sizeOf(TestStruct)).toBe(32);
  });

  it('aligns struct properties when writing', () => {
    const TestStruct = struct({
      x: u32,
      y: vec3u,
    });

    const buffer = new ArrayBuffer(sizeOf(TestStruct));

    writeToArrayBuffer(buffer, TestStruct, { x: 1, y: vec3u(1, 2, 3) });
    expect([...new Uint32Array(buffer)]).toStrictEqual([1, 0, 0, 0, 1, 2, 3, 0]);
  });

  it('aligns struct properties when reading', () => {
    const TestStruct = struct({
      x: u32,
      y: vec3u,
    });

    const buffer = new ArrayBuffer(sizeOf(TestStruct));

    new Uint32Array(buffer).set([3, 0, 0, 0, 4, 5, 6]);

    expect(readFromArrayBuffer(buffer, TestStruct)).toStrictEqual({
      x: 3,
      y: vec3u(4, 5, 6),
    });
  });

  it('encodes and decodes structures properly', () => {
    const TestStruct = struct({
      a: u32,
      b: vec3u,
      c: vec3f,
      d: f32,
      e: i32,
      f: struct({
        g: f32,
        h: vec3u,
        i: vec2u,
        j: u32,
      }),
    });

    const buffer = new ArrayBuffer(sizeOf(TestStruct));

    const value: Infer<typeof TestStruct> = {
      a: 1,
      b: vec3u(2, 3, 4),
      c: vec3f(6.5, 7.5, 8.5),
      d: 9.5,
      e: -1,
      f: {
        g: -10.5,
        h: vec3u(11, 12, 13),
        i: vec2u(14, 15),
        j: 16,
      },
    };

    writeToArrayBuffer(buffer, TestStruct, value);
    expect(readFromArrayBuffer(buffer, TestStruct)).toStrictEqual(value);
  });

  it('allows for runtime sized arrays as last property', () => {
    const Unbounded = struct({
      a: u32,
      b: vec3u,
      c: arrayOf(u32, 0),
    });

    expect(sizeOf(Unbounded)).toBeNaN();
  });

  it('supports f16', () => {
    const TestStruct = struct({
      a: f16,
      b: f16,
      c: f16,
      d: f16,
    });

    expect(sizeOf(TestStruct)).toBe(8);
    expect(alignmentOf(TestStruct)).toBe(2);

    const buffer = new ArrayBuffer(sizeOf(TestStruct));

    const value: Infer<typeof TestStruct> = {
      a: 1.0,
      b: 2.0,
      c: 3.0,
      d: 4.0,
    };

    writeToArrayBuffer(buffer, TestStruct, value);
    expect(readFromArrayBuffer(buffer, TestStruct)).toStrictEqual(value);
  });

  it('properly aligns with f16', () => {
    const TestStruct = struct({
      a: u32,
      b: f16,
      c: u32,
    });

    expect(sizeOf(TestStruct)).toBe(12);
    expect(alignmentOf(TestStruct)).toBe(4);

    const buffer = new ArrayBuffer(sizeOf(TestStruct));

    const value: Infer<typeof TestStruct> = {
      a: 1,
      b: 2.0,
      c: 3,
    };

    writeToArrayBuffer(buffer, TestStruct, value);
    expect(readFromArrayBuffer(buffer, TestStruct)).toStrictEqual(value);
  });

  it('supports and properly aligns with vectors of f16', () => {
    const TestStruct = struct({
      a: vec3h,
      b: f16,
    });

    expect(sizeOf(TestStruct)).toBe(8);
    expect(alignmentOf(TestStruct)).toBe(8);

    const buffer = new ArrayBuffer(sizeOf(TestStruct));

    const value: Infer<typeof TestStruct> = {
      a: vec3h(1.0, 2.0, 3.0),
      b: 4.0,
    };

    writeToArrayBuffer(buffer, TestStruct, value);
    expect(readFromArrayBuffer(buffer, TestStruct)).toStrictEqual(value);

    const TestStruct2 = struct({
      a: vec2h,
      b: struct({
        aa: arrayOf(vec3h, 2),
        bb: f16,
      }),
      c: vec2h,
    });

    expect(sizeOf(TestStruct2)).toBe(40);

    const buffer2 = new ArrayBuffer(sizeOf(TestStruct2));

    const value2: Infer<typeof TestStruct2> = {
      a: vec2h(1.0, 2.0),
      b: {
        aa: [vec3h(1.0, 2.0, 3.0), vec3h(4.0, 5.0, 6.0)],
        bb: 7.0,
      },
      c: vec2h(8.0, 9.0),
    };

    writeToArrayBuffer(buffer2, TestStruct2, value2);
    expect(readFromArrayBuffer(buffer2, TestStruct2)).toStrictEqual(value2);
  });

  it('supports decorated runtime-sized props', () => {
    const Struct = d.struct({
      a: d.u32,
      b: d.align(32, d.arrayOf(d.f32, 0)),
    });

    expect(d.sizeOf(Struct)).toBeNaN();
    expect(d.alignmentOf(Struct)).toBe(32);
    expect(tgpu.resolve([Struct])).toMatchInlineSnapshot(`
      "struct Struct {
        a: u32,
        @align(32) b: array<f32>,
      }"
    `);
  });

  it('rejects a struct prop that contains a runtime-sized array', () => {
    expect(() =>
      d.struct({ a: d.u32, b: d.struct({ x: d.arrayOf(d.u32, 0) }) }),
    ).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot nest runtime sized structs (property 'b').]`,
    );
  });

  it('rejects a runtime-sized array that is not the last prop', () => {
    expect(() => d.struct({ a: d.arrayOf(d.u32, 0), b: d.u32 })).toThrowErrorMatchingInlineSnapshot(
      `[Error: Runtime sized property can only be the last property (property 'a').]`,
    );
  });

  it('can be called to create an object', () => {
    const TestStruct = struct({
      x: u32,
      y: vec3u,
    });

    const obj = TestStruct({ x: 1, y: vec3u(1, 2, 3) });

    expect(obj).toStrictEqual({ x: 1, y: vec3u(1, 2, 3) });
    expectTypeOf(obj).toEqualTypeOf<{ x: number; y: v3u }>();
  });

  it('cannot be called with invalid properties', () => {
    const TestStruct = struct({
      x: u32,
      y: vec3u,
    });

    // @ts-expect-error
    () => TestStruct({ x: 1, z: 2 });
  });

  it('can be called to create a deep copy of other struct', () => {
    const schema = struct({ nested: struct({ prop1: vec2f, prop2: u32 }) });
    const instance = schema({ nested: { prop1: vec2f(1, 2), prop2: 21 } });

    const clone = schema(instance);

    expect(clone).toStrictEqual(instance);
    expect(clone).not.toBe(instance);
    expect(clone.nested).not.toBe(instance.nested);
    expect(clone.nested.prop1).not.toBe(instance.nested.prop1);
  });

  it('can be called to strip extra properties of a struct', () => {
    const schema = struct({ prop1: vec2f, prop2: u32 });
    const instance = { prop1: vec2f(1, 2), prop2: 21, prop3: 'extra' };

    const clone = schema(instance);

    expect(clone).toStrictEqual({ prop1: vec2f(1, 2), prop2: 21 });
  });

  it('can be called to create a default value', () => {
    const schema = struct({ nested: struct({ prop1: vec2f, prop2: u32 }) });

    const defaultStruct = schema();

    expect(defaultStruct).toStrictEqual({
      nested: { prop1: vec2f(), prop2: u32() },
    });
  });

  it('can be called to create a default value with nested array', () => {
    const schema = struct({ arr: arrayOf(u32, 1) });

    const defaultStruct = schema();

    expect(defaultStruct).toStrictEqual({ arr: [0] });
  });

  it('generates correct code when struct default constructor is used', () => {
    const Nested = struct({ prop1: vec2f, prop2: u32 });
    const Outer = struct({
      nested: Nested,
    });

    const testFunction = tgpu.fn([])(() => {
      const defaultValue = Outer();
    });

    expect(tgpu.resolve([testFunction])).toMatchInlineSnapshot(`
      "struct Nested {
        prop1: vec2f,
        prop2: u32,
      }

      struct Outer {
        nested: Nested,
      }

      fn testFunction() {
        let defaultValue = Outer();
      }"
    `);
  });

  it('generates correct code when struct clone is used', () => {
    const TestStruct = struct({
      x: u32,
      y: f32,
    });

    const testFn = tgpu.fn([])(() => {
      const myStruct = TestStruct({ x: 1, y: 2 });
      const myClone = TestStruct(myStruct);
      return;
    });

    expect(tgpu.resolve([testFn])).toMatchInlineSnapshot(`
      "struct TestStruct {
        x: u32,
        y: f32,
      }

      fn testFn() {
        let myStruct = TestStruct(1u, 2f);
        let myClone = myStruct;
      }"
    `);
  });

  it('generates correct code when complex struct clone is used', () => {
    const TestStruct = struct({
      x: u32,
      y: f32,
    });

    const testFn = tgpu.fn([])(() => {
      const myStructs = [TestStruct({ x: 1, y: 2 })] as const;
      const myClone = TestStruct(myStructs[0]);
      return;
    });

    expect(tgpu.resolve([testFn])).toMatchInlineSnapshot(`
      "struct TestStruct {
        x: u32,
        y: f32,
      }

      fn testFn() {
        let myStructs = array<TestStruct, 1>(TestStruct(1u, 2f));
        let myClone = myStructs[0i];
      }"
    `);
  });

  it('throws when struct prop has whitespace in name', () => {
    expect(() => struct({ 'my prop': f32 })).toThrowErrorMatchingInlineSnapshot(
      `[Error: Invalid property key 'my prop': Identifiers cannot contain whitespace.]`,
    );
  });

  it('throws when struct prop uses a reserved word', () => {
    expect(() => struct({ struct: f32 })).toThrowErrorMatchingInlineSnapshot(
      `[Error: Invalid property key 'struct': Identifiers cannot start with reserved keywords.]`,
    );
  });

  it('throws when struct has no properties', () => {
    expect(() => struct({})).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot create struct schema with no properties.]`,
    );
  });

  it('throws when invalid number of arguments during code generation', () => {
    const Boid = struct({
      pos: vec2f,
      vel: vec2f,
    });

    const f = () => {
      'use gpu';
      const b1 = Boid({ pos: vec2f(6), vel: vec2f(7) });

      // @ts-expect-error
      const b2 = Boid(b1, b1);
      return;
    };

    expect(() => tgpu.resolve([f])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:f
      - fn*:f(): Call 'Boid(b1, b1)' is invalid, the function expected at most 1 argument]
    `);
  });

  it('allows builtin names as struct props', () => {
    const myStruct = struct({
      min: u32,
      fract: f32,
      subgroupAdd: i32,
    });
    expect(tgpu.resolve([myStruct])).toMatchInlineSnapshot(`
      "struct myStruct {
        min: u32,
        fract: f32,
        subgroupAdd: i32,
      }"
    `);
  });

  it('resolves struct casts', () => {
    const props = {
      pos: d.vec3f,
      vel: d.vec3f,
    } as const;

    const Boid = d.struct(props);
    const Bird = d.struct(props);

    function main() {
      'use gpu';
      const boid = Boid();
      const clone = Boid(boid); // no prop listing
      const bird = Bird(boid); // prop listing
    }

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "struct Boid {
        pos: vec3f,
        vel: vec3f,
      }

      struct Bird {
        pos: vec3f,
        vel: vec3f,
      }

      fn main() {
        let boid = Boid();
        let clone = boid;
        let bird = Bird(boid.pos, boid.vel);
      }"
    `);
  });

  it('resolves struct casts and coerces props accordingly', () => {
    const Boid = d.struct({ a: d.u32, b: d.f32 });
    const Bird = d.struct({ a: d.i32, b: d.i32 });

    function main() {
      'use gpu';
      const boid = Boid();
      const bird = Bird(boid);
    }

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "struct Boid {
        a: u32,
        b: f32,
      }

      struct Bird {
        a: i32,
        b: i32,
      }

      fn main() {
        let boid = Boid();
        let bird = Bird(i32(boid.a), i32(boid.b));
      }"
    `);
  });

  it('resolves nested struct casts', () => {
    const Boid = d.struct({ prop: d.struct({ a: d.u32, b: d.f32 }) });
    const Bird = d.struct({ prop: d.struct({ a: d.i32, b: d.i32 }) });

    function main() {
      'use gpu';
      const boid = Boid();
      const bird = Bird(boid);
    }

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "struct prop {
        a: u32,
        b: f32,
      }

      struct Boid {
        prop: prop,
      }

      struct prop_1 {
        a: i32,
        b: i32,
      }

      struct Bird {
        prop: prop_1,
      }

      fn main() {
        let boid = Boid();
        let bird = Bird(prop_1(i32(boid.prop.a), i32(boid.prop.b)));
      }"
    `);
  });

  it('resolves struct subtype to supertype casts', () => {
    const Boid = d.struct({ pos: d.vec2u, id: d.u32 });
    const Bird = d.struct({ pos: d.vec2u });

    function main() {
      'use gpu';
      const boid = Boid();
      const bird = Bird(boid);
    }

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "struct Boid {
        pos: vec2u,
        id: u32,
      }

      struct Bird {
        pos: vec2u,
      }

      fn main() {
        let boid = Boid();
        let bird = Bird(boid.pos);
      }"
    `);
  });

  it('does not resolve struct casts when trying to copy with missing props', () => {
    const Boid = d.struct({ pos: d.vec2u });
    const Bird = d.struct({ pos: d.vec2u, id: d.u32 });

    function main() {
      'use gpu';
      const boid = Boid();
      // @ts-expect-error
      const bird = Bird(boid);
    }

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main
      - fn*:main(): Cannot auto-convert struct 'Boid' to 'Bird' because the property 'id' is missing.]
    `);
  });

  it('does not resolve struct casts when this would modify code behavior', () => {
    const Boid = d.struct({ pos: d.vec2u, id: d.u32 });
    const Bird = d.struct({ pos: d.vec2u, id: d.u32 });

    const counter = tgpu.privateVar(d.u32, 0);
    function getNextCounter() {
      'use gpu';
      counter.$++;
      return counter.$;
    }

    function getNewBoid() {
      'use gpu';
      return Boid({ pos: d.vec2u(), id: getNextCounter() });
    }

    function main() {
      'use gpu';
      const bird = Bird(getNewBoid());
    }

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main
      - fn*:main(): Cannot resolve struct cast from 'Boid' to 'Bird'. Store the value to a variable first, then cast it.]
    `);

    function main2() {
      'use gpu';
      const boids = d.arrayOf(Boid, 2)();
      // Should fail, because even though `boids[getNextCounter()]` is an alias for an existing
      // value, the expression has side-effects (increments counter).
      const bird = Bird(boids[getNextCounter()]);
    }

    expect(() => tgpu.resolve([main2])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main2
      - fn*:main2(): Cannot resolve struct cast from 'Boid' to 'Bird'. Store the value to a variable first, then cast it.]
    `);
  });

  it('resolves struct casts in function calls', () => {
    const Boid = d.struct({ pos: d.vec2u, id: d.u32 });
    const Bird = d.struct({ pos: d.vec2u, id: d.u32 });

    const helper = tgpu.fn([Bird])((bird) => {
      'use gpu';
    });

    const main = tgpu.fn([])(() => {
      'use gpu';
      const boid = Boid();
      helper(boid);
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "struct Boid {
        pos: vec2u,
        id: u32,
      }

      struct Bird {
        pos: vec2u,
        id: u32,
      }

      fn helper(bird: Bird) {}

      fn main() {
        let boid = Boid();
        helper(Bird(boid.pos, boid.id));
      }"
    `);
  });

  it('resolves struct casts for entry IO', ({ root }) => {
    const Boid = d.struct({ pos: d.vec4f, id: d.f32 });

    const pipeline = root.createRenderPipeline({
      vertex: tgpu.vertexFn({ out: { pos: d.builtin.position, id: d.f32 } })(() => {
        'use gpu';
        const boid = Boid();
        return boid;
      }),
      fragment: () => {
        'use gpu';
        return d.vec4f();
      },
    });

    expect(tgpu.resolve([pipeline])).toMatchInlineSnapshot(`
      "struct Boid {
        pos: vec4f,
        id: f32,
      }

      struct vertex_Output {
        @builtin(position) pos: vec4f,
        @location(0) id: f32,
      }

      @vertex fn vertex() -> vertex_Output {
        let boid = Boid();
        return vertex_Output(boid.pos, boid.id);
      }

      @fragment fn fragment() -> @location(0) vec4f {
        return vec4f();
      }"
    `);
  });

  it('throws a descriptive error when it cannot resolve struct casts for entry IO', ({ root }) => {
    const Boid = d.struct({ pos: d.vec3f, id: d.f32 });

    const pipeline = root.createRenderPipeline({
      vertex: tgpu.vertexFn({ out: { pos: d.builtin.position, id: d.f32 } })(() => {
        'use gpu';
        const boid = Boid();
        return boid as unknown as { pos: d.v4f; id: number };
      }),
      fragment: () => {
        'use gpu';
        return d.vec4f();
      },
    });

    expect(() => tgpu.resolve([pipeline])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - renderPipeline:pipeline
      - renderPipelineCore
      - vertexFn:vertex: Cannot auto-convert struct 'Boid' to 'vertex_Output' because type 'vec3f' is not convertible to 'vec4f'.]
    `);
  });

  it('throws a descriptive error when resolving fails', () => {
    const Boid = d.struct({ pos: d.vec2u, id: d.u32 });
    const Bird = d.struct({ pos: d.vec2u, id: d.vec2u });

    const main = tgpu.fn([])(() => {
      'use gpu';
      const boid = Boid();
      // @ts-expect-error
      const bird = Bird(boid);
    });

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main: Cannot auto-convert struct 'Boid' to 'Bird' because type 'u32' is not convertible to 'vec2u'.]
    `);
  });

  it('can be copied when containing m3x3f', () => {
    const Schema = d.struct({ mat: d.mat3x3f });
    const struct = Schema({ mat: d.mat3x3f(1, 2, 3, 4, 5, 6, 7, 8, 9) });

    const copy = Schema(struct);

    expect(copy).toStrictEqual(struct);
    expect(copy).not.toBe(struct);
  });

  it('does not resolve struct casts when it needs a ref', () => {
    const Boid = d.struct({ pos: d.vec2u, id: d.u32 });
    const Bird = d.struct({ pos: d.vec2u, id: d.u32 });

    const modify = tgpu.fn([d.ptrFn(Bird)])((bird) => {
      'use gpu';
      bird.$.id += 1;
    });

    const main = tgpu.fn([])(() => {
      'use gpu';
      const boid = Boid();
      modify(d.ref(boid));
    });

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main: Cannot convert 'd.ref(boid)' of type 'ptr<function, struct:Boid, read-write>' to any of the target types: [ptr]]
    `);
  });

  it('does not resolve struct casts when implicitly passing a struct to a pointer parameter', () => {
    const Boid = d.struct({ pos: d.vec2u, id: d.u32 });
    const Bird = d.struct({ pos: d.vec2u, id: d.u32 });

    const modify = tgpu.fn([d.ptrFn(Bird)])((bird) => {
      'use gpu';
      bird.$.id += 1;
    });

    const main = tgpu.fn([])(() => {
      'use gpu';
      const boid = Boid();
      // @ts-expect-error: A value is not a pointer
      modify(boid);
    });

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main: Cannot convert 'boid' of type 'struct:Boid' to any of the target types: [ptr]]
    `);
  });

  it('resolves struct casts when dereferencing an implicit pointer', () => {
    const Boid = d.struct({ pos: d.vec2u, id: d.u32 });
    const Bird = d.struct({ pos: d.vec2u, id: d.u32 });
    const layout = tgpu.bindGroupLayout({
      boids: { storage: d.arrayOf(Boid), access: 'mutable' },
    });

    const main = tgpu.fn(
      [],
      Bird,
    )(() => {
      'use gpu';
      const boid = layout.$.boids[0]!;
      return boid;
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "struct Boid {
        pos: vec2u,
        id: u32,
      }

      @group(0) @binding(0) var<storage, read_write> boids: array<Boid>;

      struct Bird {
        pos: vec2u,
        id: u32,
      }

      fn main() -> Bird {
        let boid = (&boids[0i]);
        return Bird((*boid).pos, (*boid).id);
      }"
    `);
  });
});

describe('WgslStruct', () => {
  it('default struct has sane properties (not any or never)', () => {
    const foo = d.struct({ a: d.f32 }) as d.WgslStruct;

    expectTypeOf(foo.type).toEqualTypeOf<'struct'>();
    expectTypeOf(foo.propTypes).toEqualTypeOf<Record<string, d.BaseData>>();
  });

  it('accepts every struct by default', () => {
    const foo = (_aStruct: d.WgslStruct) => {
      // Does something with the struct...
    };

    () => foo(d.struct({}));
    foo(d.struct({ a: d.f32 }));
  });

  it('accepts structs with more properties', () => {
    const foo = (_aStruct: d.WgslStruct<{ a: d.F32 }>) => {
      // Does something with the struct...
    };

    // @ts-expect-error: It doesn't have the 'a' property
    () => foo(d.struct({}));
    // Exact match
    foo(d.struct({ a: d.f32 }));
    // Extra properties
    foo(d.struct({ a: d.f32, b: d.u32 }));
  });
});

describe('abstruct', () => {
  it('gets correctly resolved when returned from an std function', () => {
    const testFn = tgpu.fn(
      [f32],
      f32,
    )((x) => {
      const result = frexp(x);
      // It should know that exp is an u32 and cast it to f32
      return result.exp;
    });

    expect(tgpu.resolve([testFn])).toMatchInlineSnapshot(`
      "fn testFn(x: f32) -> f32 {
        let result = frexp(x);
        return f32(result.exp);
      }"
    `);
  });
});
