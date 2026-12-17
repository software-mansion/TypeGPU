import { describe, expect, it } from 'vitest';
import { tgpu, d, unstable_linker } from 'typegpu';

describe('tgpu.fn with raw string WGSL implementation', () => {
  it('is namable', () => {
    const getX = tgpu.fn([], d.f32)`() { return 3.0f; }`.$name('get_x');

    expect(tgpu.resolve([getX])).toContain('fn get_x() -> f32');
  });

  it('resolves to WGSL', () => {
    const getY = tgpu.fn([], d.f32)`() { return 3.0f; }`;

    expect(tgpu.resolve([getY])).toMatchInlineSnapshot(`"fn getY() -> f32 { return 3.0f; }"`);
  });

  it('resolves externals and replaces their usages in code', () => {
    const getColor = tgpu.fn([], d.vec3f)`() {
      let color = vec3f();
      return color;
    }`;

    const getX = tgpu.fn([], d.f32)`() -> f32 {
        let color = get_color();
        return 3.0f;
      }`.$uses({ get_color: getColor });

    const getY = tgpu
      .fn(
        [],
        d.f32,
      )(`() -> f32 {
        let c = color();
        return get_x();
      }`)
      .$uses({ get_x: getX, color: getColor });

    expect(tgpu.resolve([getY])).toMatchInlineSnapshot(`
      "fn getColor() -> vec3f {
            let color = vec3f();
            return color;
          }

      fn getX() -> f32 {
              let color = getColor();
              return 3.0f;
            }

      fn getY() -> f32 {
              let c = getColor();
              return getX();
            }"
    `);
  });

  it('replaces external usage just for exact identifier matches', () => {
    const getx = tgpu.fn([], d.f32)`() { return 3.0f; }`.$name('externalFn');

    const getY = tgpu.fn([], d.f32)`() {
        let x = getx();
        let y = getx() + getx();
        let z = hellogetx();
        getx();
        xgetx();
        getxx();
        return getx();
      }`
      .$name('get_y')
      .$uses({ getx });

    expect(tgpu.resolve([getY])).toMatchInlineSnapshot(`
      "fn externalFn() -> f32 { return 3.0f; }

      fn get_y() -> f32 {
              let x = externalFn();
              let y = externalFn() + externalFn();
              let z = hellogetx();
              externalFn();
              xgetx();
              getxx();
              return externalFn();
            }"
    `);
  });

  it("doesn't replace property access identifiers when replacing externals", () => {
    const HighlightedCircle = d.struct({
      index: d.u32,
      color: d.vec4f,
    });

    const uniformBindGroupLayout = tgpu.bindGroupLayout({
      highlightedCircle: { uniform: HighlightedCircle },
    });

    const vs = tgpu.fn([])`() {
      out.highlighted = layout.$.highlightedCircle.index;

      let h = layout.$.highlightedCircle;
      let x = a.b.c.highlighted.d;
    }`.$uses({ layout: uniformBindGroupLayout });

    expect(tgpu.resolve([vs])).toMatchInlineSnapshot(`
      "struct HighlightedCircle {
        index: u32,
        color: vec4f,
      }

      @group(0) @binding(0) var<uniform> highlightedCircle: HighlightedCircle;

      fn vs() {
            out.highlighted = highlightedCircle.index;

            let h = highlightedCircle;
            let x = a.b.c.highlighted.d;
          }"
    `);
  });

  it('adds output struct definition when resolving vertex functions', () => {
    const vertexFunction = tgpu
      .vertexFn({
        in: { vertexIndex: d.builtin.vertexIndex },
        out: { outPos: d.builtin.position },
      })(/* wgsl */ `{
    var pos = array<vec2f, 6>(
      vec2<f32>( 1,  1),
      vec2<f32>( 1, -1),
      vec2<f32>(-1, -1),
      vec2<f32>( 1,  1),
      vec2<f32>(-1, -1),
      vec2<f32>(-1,  1)
    );

    var output: Out;
    output.outPos = vec4f(pos[vertexIndex], 0, 1);
    return output;
  }`)
      .$name('vertex_fn');

    const resolved = tgpu.resolve([vertexFunction]);

    expect(resolved).toContain(`\
struct vertex_fn_Output {
  @builtin(position) outPos: vec4f,
}`);
    expect(resolved).toContain('-> vertex_fn_Output {');
    expect(resolved).not.toContain('VertexOutput');
  });

  it('adds output struct definition when resolving fragment functions', () => {
    const fragmentFunction = tgpu
      .fragmentFn({
        in: { position: d.builtin.position },
        out: { a: d.vec4f, b: d.builtin.fragDepth },
      })(/* wgsl */ `{
        var out: Out;
        out.a = vec4f(1.0);
        out.b = 1;
        return out;
      }`)
      .$name('fragment');

    const resolved = tgpu.resolve([fragmentFunction]);

    expect(resolved).toContain(`\
struct fragment_Output {
  @location(0) a: vec4f,
  @builtin(frag_depth) b: f32,
}`);
    expect(resolved).toContain('-> fragment_Output {');
    expect(resolved).not.toContain(' Out');
  });

  it('properly handles fragment functions with a single output argument', () => {
    const fragmentFunction = tgpu
      .fragmentFn({
        in: { position: d.builtin.position },
        out: d.vec4f,
      })(/* wgsl */ `{
        return vec4f(1.0f);
      }`)
      .$name('fragment');

    expect(tgpu.resolve([fragmentFunction])).toMatchInlineSnapshot(`
      "@fragment fn fragment() -> @location(0)  vec4f {
              return vec4f(1.0f);
            }"
    `);
  });

  it('automatically adds struct definitions of argument types when resolving wgsl-defined functions', () => {
    const Point = d.struct({
      a: d.u32,
      b: d.u32,
    });

    const func = tgpu
      .fn([d.vec4f, Point])(/* wgsl */ `(a: vec4f, b: Point) {
        var newPoint: Point;
        newPoint = b;
      }`)
      .$name('newPointF');

    expect(tgpu.resolve([func])).toMatchInlineSnapshot(`
      "struct Point {
        a: u32,
        b: u32,
      }

      fn newPointF(a: vec4f, b: Point) {
              var newPoint: Point;
              newPoint = b;
            }"
    `);
  });

  it('replaces references when adding struct definitions of argument types when resolving wgsl-defined functions', () => {
    const Point = d
      .struct({
        a: d.u32,
        b: d.u32,
      })
      .$name('P');

    const func = tgpu
      .fn(
        [d.vec4f, Point],
        d.vec2f,
      )(/* wgsl */ `(
        a: vec4f,
        b: PointStruct
      ) -> vec2f {
        var newPoint: PointStruct;
        newPoint = b;
      }`)
      .$name('newPointF');

    expect(tgpu.resolve([func])).toMatchInlineSnapshot(`
      "struct P {
        a: u32,
        b: u32,
      }

      fn newPointF(a: vec4f, b: P) -> vec2f {
              var newPoint: P;
              newPoint = b;
            }"
    `);
  });

  it('adds return type struct definitions when resolving wgsl-defined functions', () => {
    const Point = d
      .struct({
        a: d.u32,
        b: d.u32,
      })
      .$name('P');

    const func = tgpu
      .fn(
        [d.vec4f],
        Point,
      )(/* wgsl */ `(a: vec4f) -> PointStruct {
        var newPoint: PointStruct;
        newPoint = b;
        return newPoint;
      }`)
      .$name('newPointF');

    expect(tgpu.resolve([func])).toMatchInlineSnapshot(`
      "struct P {
        a: u32,
        b: u32,
      }

      fn newPointF(a: vec4f) -> P {
              var newPoint: P;
              newPoint = b;
              return newPoint;
            }"
    `);
  });

  // TODO: handle nested structs
  // it('adds return type nested struct definitions when resolving wgsl-defined functions', () => {
  //   const Point = d.struct({ a: d.u32 }).$name('P');

  //   const func = tgpu
  //     .fn([d.arrayOf(Point, 4)])(/* wgsl */ `(a: array<MyPoint, 4>) {
  //       return;
  //     }`)
  //     .$name('f');

  //   expect(parseResolved({ func })).toBe(
  //     parse(`
  //   struct P {
  //     a: u32,
  //   }

  //   fn f(a: array<P, 4>) {
  //     return;
  //   }`),
  //   );
  // });

  it('resolves object externals and replaces their usages in code', () => {
    const getColor = tgpu
      .fn(
        [],
        d.vec3f,
      )(`() -> vec3f {
        let color = vec3f();
        return color;
      }`)
      .$name('get_color');

    const main = tgpu
      .fn(
        [],
        d.f32,
      )(`() -> f32 {
        let c = functions.getColor();
        return c.x;
      }`)
      .$name('main')
      .$uses({ functions: { getColor } });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn get_color() -> vec3f {
              let color = vec3f();
              return color;
            }

      fn main() -> f32 {
              let c = get_color();
              return c.x;
            }"
    `);
  });

  it('resolves compound types with structs provided in externals', () => {
    const Point = d.struct({ a: d.u32 }).$name('P');

    const getColor = tgpu
      .fn(
        [d.arrayOf(Point, 4)],
        d.u32,
      )(
        `(a: array<MyPoint, 4>) {
        var b: MyPoint = a[0];
        return b.a;
      }`,
      )
      .$name('get_color')
      .$uses({ MyPoint: Point });

    expect(tgpu.resolve([getColor])).toMatchInlineSnapshot(`
      "struct P {
        a: u32,
      }

      fn get_color(a: array<P,4>) -> u32 {
              var b: P = a[0];
              return b.a;
            }"
    `);
  });
});

describe('tgpu.fn with raw wgsl and missing types', () => {
  it('resolves missing base types', () => {
    const getColor = tgpu
      .fn(
        [d.vec3f, d.u32, d.mat2x2f, d.bool, d.vec2b],
        d.vec4u,
      )(`(a, b: u32, c, d, e) {
        return vec4u();
      }`)
      .$name('get_color');

    expect(tgpu.resolve([getColor])).toMatchInlineSnapshot(`
      "fn get_color(a: vec3f, b: u32, c: mat2x2f, d: bool, e: vec2<bool>) -> vec4u {
              return vec4u();
            }"
    `);
  });

  it('resolves void functions', () => {
    const getColor = tgpu.fn([])(`() {
      return;
    }`);

    expect(tgpu.resolve([getColor])).toMatchInlineSnapshot(`
      "fn getColor() {
            return;
          }"
    `);
  });

  it('resolves compound types', () => {
    const getColor = tgpu.fn(
      [d.arrayOf(d.u32, 4)],
      d.u32,
    )(`(a) {
      return a[0];
    }`);

    expect(tgpu.resolve([getColor])).toMatchInlineSnapshot(`
      "fn getColor(a: array<u32,4>) -> u32 {
            return a[0];
          }"
    `);
  });

  it('resolves compound types with structs provided in externals', () => {
    const Point = d.struct({ a: d.u32 }).$name('P');

    const getColor = tgpu
      .fn(
        [d.arrayOf(Point, 4)],
        d.u32,
      )(`(a) {
        var b: MyPoint = a[0];
        return b.a;
      }`)
      .$uses({ MyPoint: Point });

    expect(tgpu.resolve([getColor])).toMatchInlineSnapshot(`
      "struct P {
        a: u32,
      }

      fn getColor(a: array<P,4>) -> u32 {
              var b: P = a[0];
              return b.a;
            }"
    `);
  });

  it('replaces references when one struct is named in wgsl', () => {
    const Point = d
      .struct({
        a: d.u32,
        b: d.u32,
      })
      .$name('P');

    const func = tgpu
      .fn(
        [Point, Point],
        Point,
      )(`(a, b: PointStruct) {
        return b;
      }`)
      .$name('newPointF');

    expect(tgpu.resolve([func])).toMatchInlineSnapshot(`
      "struct P {
        a: u32,
        b: u32,
      }

      fn newPointF(a: P, b: P) -> P {
              return b;
            }"
    `);
  });

  it('checks external array lengths in parameter and return types', () => {
    const A = d.arrayOf(d.f32, 2);
    for (const N of [
      2,
      tgpu.slot(2),
      tgpu.lazy(() => 2),
      tgpu['~unstable'].rawCodeSnippet('2', d.u32),
    ]) {
      const copy = tgpu.fn([A], A)('(a:array<f32,N>)->array<f32,N>{return a;}').$uses({ N });
      expect(tgpu.resolve([copy])).toContain('(a: array<f32,2>) -> array<f32,2> {return a;}');
    }

    const read = tgpu.fn([A], d.f32)('(a:array<f32,N>)->f32{return a[1];}').$uses({ N: 3 });
    expect(() => tgpu.resolve([read])).toThrow(/JS type "array<f32,2>", WGSL type "array<f32,3>"/);
  });

  it('checks nested type snippets without losing struct identity', () => {
    const { rawCodeSnippet } = tgpu['~unstable'];
    const inner = rawCodeSnippet('f32', d.f32);
    const T = rawCodeSnippet('inner', d.f32).$uses({ inner });
    const copy = tgpu.fn([d.f32], d.f32)('(x:T)->T{return x;}').$uses({ T });
    expect(tgpu.resolve([copy])).toContain('(x: f32) -> f32 {return x;}');

    const Pair = d.struct({ f: d.f32 }).$name('Pair');
    const Other = d.struct({ f: d.f32 }).$name('Pair');
    const A = rawCodeSnippet('array<Other, 2>', Other).$uses({ Other });
    const read = tgpu
      .fn(
        [d.arrayOf(Pair, 2)],
        d.f32,
      )('(a:A){return a[1].f;}')
      .$uses({ A });
    expect(() => tgpu.resolve([read])).toThrow(/Type mismatch/);

    const ScalarName = d.struct({ f: d.f32 }).$name('f32');
    const wrong = tgpu
      .fn([d.arrayOf(ScalarName, 2)])('(a:array<T,2>){}')
      .$uses({ T: d.f32 });
    expect(() => tgpu.resolve([wrong])).toThrow(/Type mismatch/);
  });

  it('ignores comments wrapping holes inside a type snippet', () => {
    const T = tgpu['~unstable'].rawCodeSnippet('/* N */ f32', d.f32).$uses({ N: 2 });
    const copy = tgpu.fn([d.f32], d.f32)('(x:T)->T{return x;}').$uses({ T });
    expect(tgpu.resolve([copy])).toContain('(x: f32) -> f32 {return x;}');
  });

  it('throws when parameter type mismatch', () => {
    const getColor = tgpu.fn([d.vec3f])(`(a: vec4f) {
      return;
    }`);

    expect(() => tgpu.resolve([getColor])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:getColor: Type mismatch between TGPU shell and WGSL code string: parameter a, JS type "vec3f", WGSL type "vec4f".]
    `);
  });

  it('throws when compound parameter type mismatch', () => {
    const Point = d.struct({ a: d.u32 }).$name('P');

    const getColor = tgpu
      .fn([d.arrayOf(Point, 4)])(`(a: arrayOf<MyPoint, 3>) {
      return;
    }`)
      .$uses({ MyPoint: Point });

    expect(() => tgpu.resolve([getColor])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:getColor: Type mismatch between TGPU shell and WGSL code string: parameter a, JS type "array<P,4>", WGSL type "arrayOf<P,3>".]
    `);
  });

  it('throws when return type mismatch', () => {
    const getColor = tgpu.fn(
      [],
      d.vec4f,
    )(`() -> vec2f {
      return;
    }`);

    expect(() => tgpu.resolve([getColor])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:getColor: Type mismatch between TGPU shell and WGSL code string: return type, JS type "vec4f", WGSL type "vec2f".]
    `);
  });

  it('throws when wrong argument count', () => {
    const getColor = tgpu.fn([d.vec3f, d.vec4f])(`(a, b, c) {
      return;
    }`);

    expect(() => tgpu.resolve([getColor])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:getColor: WGSL implementation has 3 arguments, while the shell has 2 arguments.]
    `);
  });

  it('resolves implicitly typed struct without externals', () => {
    const Point = d.struct({ a: d.i32 });
    const getColor = tgpu.fn([Point])(`(a) {
      return;
    }`);

    expect(tgpu.resolve([getColor])).toMatchInlineSnapshot(`
      "struct Point {
        a: i32,
      }

      fn getColor(a: Point) {
            return;
          }"
    `);
  });

  it('matches structs spelled out by name inside compound header types', () => {
    const Pair = d.struct({ f: d.f32 }).$name('Pair');
    const readPair = tgpu.fn(
      [d.arrayOf(Pair, 2)],
      d.f32,
    )('(a: array<Pair,2>) -> f32 {return a[1].f;}');
    const readPtr = tgpu.fn(
      [d.ptrFn(Pair)],
      d.f32,
    )('(a: ptr<function, Pair>) -> f32 {return (*a).f;}');
    const make = tgpu.fn([], Pair)('()->Pair{return Pair(1.0);}');

    expect(tgpu.resolve([readPair, readPtr, make])).toMatchInlineSnapshot(`
      "struct Pair {
        f: f32,
      }

      fn readPair(a: array<Pair,2>) -> f32 {return a[1].f;}

      fn readPtr(a: ptr<function,Pair>) -> f32 {return (*a).f;}

      fn make() -> Pair {return Pair(1.0);}"
    `);
  });

  // The compact header still says Pair after the shell type is renamed.
  it.fails('renames a struct spelled out in a compact header in the body too', () => {
    const Pair = d.struct({ f: d.f32 }).$name('Pair');
    const make = tgpu.fn([], Pair)('()->Pair{return Pair(2.0);}');

    expect(tgpu.resolve([make], { names: 'random' })).toMatch(
      /^struct (Pair_\d+) \{\n {2}f: f32,\n\}\n\nfn make_\d+\(\) -> \1 \{return \1\(2\.0\);\}$/,
    );
  });

  // The header check compares the literal Pair with an internal linker token, even before a collision.
  it.fails.each(['free', 'taken'])(
    'links a compact header and constructor when the struct name is %s',
    (name) => {
      const linker = unstable_linker();
      const Pair = d.struct({ f: d.f32 }).$name('Pair');
      const make = tgpu.fn([], Pair)('()->Pair{return Pair(2.0);}');

      if (name === 'taken') {
        const Other = d.struct({ g: d.u32 }).$name('Pair');
        linker.describe([Other]);
      }
      const { roots } = linker.describe([make]);
      const { code } = linker.output(roots);
      const expected = name === 'taken' ? 'Pair_1' : 'Pair';
      expect(code).toContain(`struct ${expected} {`);
      const signature = code.match(/-> (\w+)\s*\{\s*return (\w+)\(2\.0\);/);
      expect(signature?.slice(1)).toEqual([expected, expected]);
    },
  );

  // The renamed shell fails the header check before the shared snippet is bound.
  it.fails('binds constructors in shared snippets separately for each raw function', () => {
    const Pair = d.struct({ f: d.f32 }).$name('Pair');
    const Other = d.struct({ f: d.f32 }).$name('Pair');
    const sn = tgpu['~unstable'].rawCodeSnippet('Pair(2.0)', Pair);
    const nested = tgpu['~unstable'].rawCodeSnippet('sn', Pair).$uses({ sn });
    const first = tgpu.fn([], Pair)('()->Pair{return sn;}').$uses({ sn });
    const second = tgpu.fn([], Other)('()->Pair{return nested;}').$uses({ nested });

    expect(tgpu.resolve([first], { names: 'random' })).toMatch(
      /-> (Pair_\d+) \{return \1\(2\.0\);}/,
    );
    const code = tgpu.resolve([first, second]);
    expect(code).toContain('fn first() -> Pair {return Pair(2.0);}');
    expect(code).toContain('fn second() -> Pair_1 {return Pair_1(2.0);}');
  });

  it('keeps comments open across external holes when binding constructors', () => {
    const Pair = d.struct({ f: d.f32 }).$name('Pair');
    const read = tgpu
      .fn(
        [d.arrayOf(Pair, 2), d.f32],
        d.f32,
      )('(p:array<Pair,2>,Pair:f32)->f32{/* N Pair(7) */ // N Pair(8)\nreturn Pair+p[0].f;}')
      .$uses({ N: 1 });
    expect(tgpu.resolve([read])).toContain('/* 1 Pair(7) */ // 1 Pair(8)\nreturn Pair+p[0].f;');
  });

  // The compact return type fails validation before the split constructor is bound.
  it.fails('sees a constructor across inline snippets and holes in comments', () => {
    const Pair = d.struct({ f: d.f32 }).$name('Pair');
    const T = tgpu['~unstable'].rawCodeSnippet('Pair', Pair);
    const make = tgpu.fn([], Pair)('()->Pair{return T /* N */ (2);}').$uses({ T, N: 1 });
    expect(tgpu.resolve([make], { names: 'random' })).toMatch(
      /-> (Pair_\d+) \{return \1 \/\* 1 \*\/ \(2\);}/,
    );
  });

  // Automatic aliases are not substituted inside the nested snippet.
  it.fails('binds automatic argument and return aliases inside snippets and leaves fields alone', () => {
    const Pair = d.struct({ f: d.f32 }).$name('Pair');
    const Input = d.struct({ S: d.f32 });
    const s = tgpu['~unstable'].rawCodeSnippet('S(x. S)', Pair);
    const make = tgpu.fn([Input], Pair)('(x: Input) -> S {return s;}').$uses({ s });
    const read = tgpu
      .fn(
        [Pair, Input],
        d.f32,
      )('(p:S,x:Input){return s.f+x./* field */S;}')
      .$uses({ s });
    const code = tgpu.resolve([make, read], { names: 'random' });
    expect(code).toMatch(/-> (Pair_\d+) \{return \1\(x\. S\);}/);
    expect(code).toMatch(
      /\(p: (Pair_\d+), x: Input_\d+\) -> f32 \{return \1\(x\. S\).f\+x\.\/\* field \*\/S;}/,
    );
  });

  it('preserves explicit struct references in namespaces alongside automatic aliases', () => {
    const Pair = d.struct({ f: d.f32 }).$name('Pair');
    const make = tgpu.fn([], Pair)('() -> S {return ns.Pair(2);}').$uses({ ns: { Pair } });
    expect(tgpu.resolve([make], { names: 'random' })).toMatch(/-> (Pair_\d+) \{return \1\(2\);}/);
  });

  // The header confuses the renamed struct with the array type constructor.
  it.fails('keeps template heads distinct from struct names', () => {
    const ArrayType = d.struct({ f: d.f32 }).$name('array');
    const PtrType = d.struct({ f: d.f32 }).$name('ptr');
    const make = tgpu.fn([], ArrayType)('()->array{var a:array<array,2>;return a[0];}');
    const deref = tgpu.fn(
      [],
      PtrType,
    )('()->ptr{var a:ptr;let p:ptr<function,ptr> = &a;return *p;}');
    const code = tgpu.resolve([make, deref]);
    expect(code).toContain('var a:array<array_1,2>');
    expect(code).toContain('let p:ptr<function,ptr_1>');
  });

  // The array element type in the header does not follow the renamed struct.
  it.fails('keeps parameters and local values that shadow the name of a type', () => {
    const Pair = d.struct({ f: d.f32 }).$name('Pair');
    const read = tgpu.fn(
      [d.arrayOf(Pair, 2), d.f32],
      d.f32,
    )('(a:array<Pair,2>,Pair:f32)->f32{return Pair+a[0].f;}');
    const local = tgpu.fn([], Pair)('()->Pair{let a:Pair=Pair(2.0);let Pair=a;return Pair;}');
    const code = tgpu.resolve([read, local], { names: 'random' });

    expect(code).toContain('Pair: f32) -> f32 {return Pair+a[0].f;}');
    expect(code).toMatch(/-> (Pair_\d+) \{let a:\1=\1\(2\.0\);let Pair=a;return Pair;}/);
  });

  // The compact return type fails validation before nested types are bound.
  it.fails('binds array and pointer element types without rewriting comparisons or call arguments', () => {
    const Pair = d.struct({ f: d.f32 }).$name('Pair');
    const make = tgpu.fn(
      [],
      Pair,
    )(
      '()->Pair{var a:array<Pair,2>;let p:ptr<function,Pair> = &a[0];let Pair=2.0;(*p).f=select(0.0,Pair,1.0<Pair);return *p;}',
    );
    const code = tgpu.resolve([make], { names: 'random' });
    expect(code).toMatch(/-> (Pair_\d+) \{var a:array<\1,2>;let p:ptr<function,\1>/);
    expect(code).toContain('select(0.0,Pair,1.0<Pair)');
  });

  // The generator accepts a constructor call hidden by a parameter.
  it.fails('rejects a constructor call shadowed by a parameter', () => {
    const Pair = d.struct({ f: d.f32 }).$name('Pair');
    const make = tgpu.fn([d.f32], Pair)('(Pair:f32)->Pair{return Pair(2.0);}');
    expect(() => tgpu.resolve([make])).toThrow(/parameter.*Pair.*constructor/);
  });

  // The compact return type fails validation before member accesses are checked.
  it.fails('distinguishes constructors from member accesses across comments and whitespace', () => {
    const Pair = d.struct({ f: d.f32 }).$name('Pair');
    const Inner = d.struct({ Pair: d.f32 });
    const make = tgpu.fn(
      [Inner],
      Pair,
    )('(p:Inner)->Pair{return Pair /* Pair() */ (p. Pair+p./* a */Pair);}');
    expect(tgpu.resolve([make], { names: 'random' })).toMatch(
      /-> (Pair_\d+) \{return \1 \/\* Pair\(\) \*\/ \(p\. Pair\+p\.\/\* a \*\/Pair\);}/,
    );
  });

  // The generator reports a parameter mismatch instead of the ambiguous struct name.
  it.fails('rejects different structs claiming the same spelled type name in one signature', () => {
    const P = d.struct({ f: d.f32 }).$name('Pair');
    const Q = d.struct({ u: d.u32 }).$name('Pair');
    const read = tgpu.fn(
      [d.arrayOf(P, 2), d.arrayOf(Q, 2)],
      d.f32,
    )('(p:array<Pair,2>,q:array<Pair,2>)->f32{return Pair(2.0).f;}');
    expect(() => tgpu.resolve([read])).toThrow(/different structs.*Pair/);
  });

  it('throws when an external struct in the header is a different struct with the same name', () => {
    const Pair = d.struct({ f: d.f32 }).$name('Pair');
    const Impostor = d.struct({ f: d.f32 }).$name('Pair');
    const readPair = tgpu
      .fn(
        [d.arrayOf(Pair, 2)],
        d.f32,
      )('(a: array<Impostor,2>) -> f32 {return a[1].f;}')
      .$uses({ Impostor });

    expect(() => tgpu.resolve([readPair])).toThrow(/Type mismatch between TGPU shell and WGSL/);
  });

  it('replaces an external that shares its key with a parameter in the parameter list too', () => {
    const ext = tgpu.const(d.f32, 2).$name('v');
    const f = tgpu.fn([d.f32], d.f32)('(a: f32) {return a;}').$uses({ a: ext });

    expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
      "const v: f32 = 2f;

      fn f(v: f32) -> f32 {return v;}"
    `);
  });

  it('names resolved externals', () => {
    const c1 = (() => tgpu.const(d.vec2u, d.vec2u(1)))(); // unnamed
    const c2 = (() => tgpu.const(d.vec2u, d.vec2u(2)))(); // unnamed
    const c3 = (() => tgpu.const(d.vec2u, d.vec2u(3)))(); // unnamed
    const fn = tgpu.fn([])`() { 
  let a = n1; 
  let b = ext.n2; 
  let c = ext.n3.x; 
}`.$uses({
      n1: c1,
      ext: { n2: c2, n3: c3 },
    });

    expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
      "const n1: vec2u = vec2u(1);

      const ext_n2: vec2u = vec2u(2);

      const ext_n3: vec2u = vec2u(3);

      fn fn_1() { 
        let a = n1; 
        let b = ext_n2; 
        let c = ext_n3.x; 
      }"
    `);
  });

  it("resolved externals's names stay the same", () => {
    const c1 = (() => tgpu.const(d.vec2u, d.vec2u(1)))(); // unnamed
    tgpu.resolve([tgpu.fn([])`() { let a = myConst; }`.$uses({ myConst: c1 })]);
    tgpu.resolve([tgpu.fn([])`() { let a = otherName; }`.$uses({ otherName: c1 })]);

    expect(tgpu.resolve([c1])).toContain('myConst');
  });
});

describe('raw function external boundaries', () => {
  const { declare, rawCodeSnippet } = tgpu['~unstable'];

  it('keeps a body-only struct external out of a snippet with its own declaration', () => {
    const Obj = d.struct({ x: d.f32 }).$name('Obj');
    const helper = declare('fn samplePoint(x:f32)->vec2f{return vec2f(x+1);}');
    const sample = rawCodeSnippet('helper samplePoint(2).x', d.f32).$uses({ helper });
    const read = tgpu
      .fn(
        [],
        d.f32,
      )('(){let v=samplePoint(1);return sample+v.x;}')
      .$uses({ samplePoint: Obj, sample });
    expect(tgpu.resolve([read])).toContain('let v=Obj(1);return  samplePoint(2).x+v.x;');
  });

  it('lets a snippet use a declared alias even when the caller uses that spelling in its header', () => {
    const Obj = d.struct({ x: d.f32 }).$name('Obj');
    const D = declare('alias T=vec2f;');
    const sample = rawCodeSnippet('D T(3,4).y', d.f32).$uses({ D });
    const getValue = tgpu.fn([Obj], d.f32)('(p:T){return sample+T(p.x).x;}').$uses({ sample });
    expect(tgpu.resolve([getValue])).toContain('(p: Obj) -> f32 {return  T(3,4).y+Obj(p.x).x;}');
  });

  it.each(['$T', 'Typ$e', '$'])('accepts the automatic struct alias %s', (alias) => {
    const Pair = d.struct({ f: d.f32 }).$name('Pair');
    const copy = tgpu.fn([Pair], Pair)(`(p:${alias}){return ${alias}(p.f);}`);
    expect(tgpu.resolve([copy])).toContain('(p: Pair) -> Pair {return Pair(p.f);}');
  });

  it('does not declare a snippet result type just because the snippet was pasted', () => {
    const Pair = d.struct({ f: d.f32 }).$name('Pair');
    const Other = d.struct({ x: d.u32 }).$name('Pair');
    const make = rawCodeSnippet('Pair(1)', Other);
    const getPair = tgpu.fn([], Pair)('()->Pair{return make;}').$uses({ make });
    expect(tgpu.resolve([getPair])).toBe(
      'struct Pair {\n  f: f32,\n}\n\nfn getPair() -> Pair {return Pair(1);}',
    );
  });

  // Text replacement gives both locals the same suffixed identifier.
  it.fails('keeps shadowing locals distinct when one already has a struct name suffix', () => {
    const Pair = d.struct({ f: d.f32 }).$name('Pair');
    const copy = tgpu.fn([Pair], Pair)('(p:Pair)->Pair{let Pair_1=p;let Pair=Pair_1;return Pair;}');
    expect(tgpu.resolve([copy], { names: 'random' })).toContain(
      'let Pair_1=p;let Pair=Pair_1;return Pair;',
    );
  });

  it('substitutes automatic aliases in parameter names, local values and comments', () => {
    const Pair = d.struct({ f: d.f32 }).$name('Pair');
    const read = tgpu.fn([Pair], d.f32)('(S:S){/* S */ let n=S.f;{let S=n;_=S<1;}return n;}');
    expect(tgpu.resolve([read])).toContain(
      '(Pair: Pair) -> f32 {/* Pair */ let n=Pair.f;{let Pair=n;_=Pair<1;}return n;}',
    );
  });

  it.each([
    '(params){return x;}',
    '(attr x:f32){return x;}',
    'header{return x;}',
    '(x:f32)->f32 body',
    '(x:f32 start junk end){return x;}',
  ])('expands snippets before reading the signature in %s', (source) => {
    const params = rawCodeSnippet('x: f32', d.f32);
    const copy = tgpu
      .fn(
        [d.f32],
        d.f32,
      )(source)
      .$uses({
        params,
        attr: rawCodeSnippet('@location(0)', d.f32),
        header: rawCodeSnippet('(params)->f32', d.f32).$uses({ params }),
        body: rawCodeSnippet('{return x;}', d.f32),
        start: rawCodeSnippet('/*', d.f32),
        end: rawCodeSnippet('*/', d.f32),
      });
    expect(tgpu.resolve([copy])).toBe('fn copy(x: f32) -> f32 {return x;}');
  });

  it('keeps declarations as dependencies without adding tokens to the header', () => {
    const D = declare('const K=1f;');
    const getK = tgpu.fn([], d.f32)('(D)->f32 D {return K;}').$uses({ D });
    expect(tgpu.resolve([getK])).toBe('const K=1f;\n\nfn getK() -> f32 {return K;}');
  });

  it('binds constructors across declarations in the body', () => {
    const D = declare('const K=1f;');
    const Pair = d.struct({ f: d.f32 }).$name('Pair');
    const make = tgpu.fn([], Pair)('() -> S {return S D (K);}').$uses({ D });
    expect(tgpu.resolve([make])).toContain('-> Pair {return Pair  (K);}');
  });

  it('handles large flat bodies with holes before and after a struct constructor', () => {
    const Pair = d.struct({ f: d.f32 }).$name('Pair');
    const updates = 'x+=N;'.repeat(70000);
    const copy = tgpu
      .fn(
        [],
        Pair,
      )(`()->Pair{var x=0u;${updates}let p=Pair(f32(x));${updates}return p;}`)
      .$uses({ N: 1 });
    const code = tgpu.resolve([copy]);
    expect(code).toContain(`${'x+=1;'.repeat(70000)}let p=Pair(f32(x));${'x+=1;'.repeat(70000)}`);
  });

  it('preserves marker-shaped text in comments with and without real holes', () => {
    const plain = tgpu.fn([])('(){/* \ue0000\ue001 */}');
    const read = tgpu.fn([], d.f32)('(){/* \ue0000\ue001 */return N;}').$uses({ N: 1 });
    expect(tgpu.resolve([plain])).toContain('/* \ue0000\ue001 */');
    expect(tgpu.resolve([read])).toContain('/* \ue0000\ue001 */return 1;');
  });

  // The header parser assigns the first parameter's type to the second parameter.
  it.fails('associates annotations with their own parameter in a partial header', () => {
    const Obj = d.struct({ x: d.f32 }).$name('Obj');
    const read = tgpu.fn([Obj, d.f32], d.f32)('(p,x:f32){const y:f32=1;return p.x+x+y;}');
    expect(tgpu.resolve([read])).toContain(
      '(p: Obj, x: f32) -> f32 {const y:f32=1;return p.x+x+y;}',
    );
  });
});

describe('tgpu.computeFn with raw string WGSL implementation', () => {
  it('does not replace supposed input arg types in code', () => {
    const foo = tgpu.computeFn({
      workgroupSize: [1],
      in: {
        gid: d.builtin.globalInvocationId,
      },
    })(`{
      var result: array<f32, 4>;
    }`);

    expect(tgpu.resolve([foo])).toMatchInlineSnapshot(`
      "@compute @workgroup_size(1) fn foo() {
            var result: array<f32, 4>;
          }"
    `);
  });
});

describe('string injection', () => {
  it('is forbidden via direct externals', () => {
    const fn = tgpu.fn([])`() {
      ext;
    };`.$uses({ ext: 'call()' });

    expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:fn: Strings cannot be injected into WGSL directly (tried to inject 'call()'). Look for TypeGPU APIs that cover your use-case, or resort to using tgpu['~unstable'].rawCodeSnippet for raw code injection.]
    `);
  });

  it('is forbidden via indirect externals', () => {
    const fn = tgpu.fn([])`() {
      ext.p;
    };`.$uses({ ext: { p: 'call()' } });

    expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:fn: Strings cannot be injected into WGSL directly (tried to inject 'call()'). Look for TypeGPU APIs that cover your use-case, or resort to using tgpu['~unstable'].rawCodeSnippet for raw code injection.]
    `);
  });

  it('is forbidden via slots', () => {
    const slot = tgpu.slot('call()');

    const fn = tgpu.fn([])`() {
      slot;
    };`.$uses({ slot });

    expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:fn
      - slot:slot: Strings cannot be injected into WGSL directly (tried to inject 'call()'). Look for TypeGPU APIs that cover your use-case, or resort to using tgpu['~unstable'].rawCodeSnippet for raw code injection.]
    `);
  });
});
