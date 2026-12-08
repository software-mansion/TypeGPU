import { describe, expect } from 'vitest';
import { it } from 'typegpu-testing-utility';
import { tgpu, d, std } from 'typegpu';

describe('object destructuring', () => {
  describe('memory and pure sources', () => {
    it('destructures a local struct without a temporary', () => {
      const Pair = d.struct({ a: d.i32, b: d.i32 });

      const fn = () => {
        'use gpu';
        const source = Pair({ a: 2, b: 3 });
        const { a, b: c } = source;
        return a + c;
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "struct Pair {
          a: i32,
          b: i32,
        }

        fn fn_1() -> i32 {
          let source = Pair(2i, 3i);
          let a = source.a;
          let c = source.b;
          return (a + c);
        }"
      `);
    });

    it('reads fields from a storage struct without copying it', () => {
      const Buffer = d.struct({
        id: d.i32,
        pos: d.vec2f,
        count: d.atomic(d.u32),
        data: d.arrayOf(d.f32, 0),
      });

      const layout = tgpu.bindGroupLayout({
        buf: { storage: Buffer, access: 'mutable' },
      });

      const fn = () => {
        'use gpu';
        const { id, pos, count, data } = layout.$.buf;
        const { length } = data;
        return d.f32(id) + pos.x + d.f32(std.atomicLoad(count) + length);
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "struct Buffer {
          id: i32,
          pos: vec2f,
          count: atomic<u32>,
          data: array<f32>,
        }

        @group(0) @binding(0) var<storage, read_write> buf: Buffer;

        fn fn_1() -> f32 {
          let id = buf.id;
          let pos = (&buf.pos);
          let count = (&buf.count);
          let data = (&buf.data);
          let length_1 = arrayLength(&(*data));
          return ((f32(id) + (*pos).x) + f32((atomicLoad(&(*count)) + length_1)));
        }"
      `);
    });

    it('destructures buffers directly from a bind group layout', () => {
      const layout = tgpu.bindGroupLayout({
        count: { uniform: d.u32 },
        items: { storage: d.arrayOf(d.u32, 0), access: 'mutable' },
      });

      const fn = () => {
        'use gpu';
        const { count, items } = layout.$;
        items[0] = count;
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "@group(0) @binding(0) var<uniform> count_1: u32;

        @group(0) @binding(1) var<storage, read_write> items_1: array<u32>;

        fn fn_1() {
          let count = count_1;
          let items = (&items_1);
          (*items)[0i] = count;
        }"
      `);
    });

    it('promotes local and nested structs to var when aliasing a destructured field', () => {
      const Inner = d.struct({ pos: d.vec2i });
      const Outer = d.struct({ inner: Inner });

      const fn = () => {
        'use gpu';
        const outer = Outer({ inner: Inner({ pos: d.vec2i(1, 2) }) });
        const { pos } = outer.inner;
        pos.x = 5;
        return outer.inner.pos.x;
      };

      expect(fn()).toBe(5);
      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "struct Inner {
          pos: vec2i,
        }

        struct Outer {
          inner: Inner,
        }

        fn fn_1() -> i32 {
          var outer = Outer(Inner(vec2i(1, 2)));
          let pos = (&outer.inner.pos);
          (*pos).x = 5i;
          return outer.inner.pos.x;
        }"
      `);
    });

    it('destructures vector swizzles with const and let', () => {
      const fn = () => {
        'use gpu';
        const v = d.vec3i(1, 2, 3);
        const { xy, z } = v;
        let { yz } = v;
        yz = d.vec2i(xy);
        return yz.x + z;
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "fn fn_1() -> i32 {
          let v = vec3i(1, 2, 3);
          let xy = v.xy;
          let z = v.z;
          var yz = v.yz;
          yz = xy;
          return (yz.x + z);
        }"
      `);
    });

    it('evaluates comptime and pure-memory sources once without a temporary', () => {
      const Pair = d.struct({ x: d.i32, y: d.i32 });
      const Pairs = d.arrayOf(Pair, 2);
      const points = tgpu.privateVar(d.arrayOf(d.vec2i, 2));

      let objectReads = 0;
      const getValue = tgpu.comptime(() => {
        objectReads++;
        return { x: objectReads, y: objectReads };
      });

      let indexCalls = 0;
      const nextIndex = tgpu.comptime(() => indexCalls++);

      let getterReads = 0;
      const view = {
        get points() {
          getterReads++;
          return points.$;
        },
      };

      const fn = tgpu.fn(
        [Pairs],
        d.i32,
      )((source) => {
        const { x, y } = getValue();
        const { x: ix, y: iy } = source[nextIndex()]!;
        const { x: gx, y: gy } = view.points[0]!;
        return x + y + ix + iy + gx + gy;
      });

      const resolved = tgpu.resolve([fn]);
      expect(objectReads).toBe(1);
      expect(indexCalls).toBe(1);
      expect(getterReads).toBe(1);
      expect(resolved).toMatchInlineSnapshot(`
        "var<private> points: array<vec2i, 2>;

        struct Pair {
          x: i32,
          y: i32,
        }

        fn fn_1(source: array<Pair, 2>) -> i32 {
          const x = 1;
          const y = 1;
          let ix = source[0i].x;
          let iy = source[0i].y;
          let gx = points[0i].x;
          let gy = points[0i].y;
          return (((((x + y) + ix) + iy) + gx) + gy);
        }"
      `);
    });

    it('destructures entry function input in the body', () => {
      const fn = tgpu.fragmentFn({
        in: { pos: d.builtin.position, uv: d.vec2f },
        out: d.vec4f,
      })((input) => {
        const { pos, uv } = input;
        return d.vec4f(uv, pos.x, 1);
      });

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "struct fn_Input {
          @location(0) uv: vec2f,
        }

        @fragment fn fn_1(_arg_0: fn_Input, @builtin(position) pos: vec4f) -> @location(0) vec4f {
          let pos_1 = pos;
          let uv = _arg_0.uv;
          return vec4f(uv, pos_1.x, 1f);
        }"
      `);
    });
  });

  describe('temporary bindings and side effects', () => {
    it('evaluates ephemeral calls and accessors once into a temporary', () => {
      const Pair = d.struct({ a: d.i32, b: d.i32 });
      const createPair = () => {
        'use gpu';
        return Pair({ a: 2, b: 3 });
      };

      const counter = tgpu.privateVar(d.i32);
      const nextVec = () => {
        'use gpu';
        counter.$++;
        return d.vec2i(counter.$);
      };
      const vecAccessor = tgpu.accessor(d.vec2i, nextVec);
      let getterReads = 0;
      const view = {
        get point() {
          getterReads++;
          return vecAccessor.$;
        },
      };

      const main = () => {
        'use gpu';
        const { a, b: renamed } = createPair();
        const { x, y } = view.point;
        return a + renamed + x + y;
      };

      const code = tgpu.resolve([main]);
      expect(getterReads).toBe(1);
      expect(code).toMatchInlineSnapshot(`
        "struct Pair {
          a: i32,
          b: i32,
        }

        fn createPair() -> Pair {
          return Pair(2i, 3i);
        }

        var<private> counter: i32;

        fn nextVec() -> vec2i {
          counter++;
          return vec2i(counter);
        }

        fn main() -> i32 {
          let destructured = createPair();
          let a = destructured.a;
          let renamed = destructured.b;
          let destructured_1 = nextVec();
          let x = destructured_1.x;
          let y = destructured_1.y;
          return (((a + renamed) + x) + y);
        }"
      `);
    });

    it('evaluates a side-effecting index into a storage array once via a pointer', () => {
      const BigStruct = d.struct({
        id: d.i32,
        data: d.arrayOf(d.vec4f, 64),
      });
      const layout = tgpu.bindGroupLayout({
        items: { storage: d.arrayOf(BigStruct, 4) },
      });
      const calls = tgpu.privateVar(d.u32);
      const nextIndex = () => {
        'use gpu';
        const i = calls.$;
        calls.$++;
        return i;
      };

      const fn = () => {
        'use gpu';
        const { id, data } = layout.$.items[nextIndex()]!;
        return d.f32(id) + data[0]!.x;
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "var<private> calls: u32;

        fn nextIndex() -> u32 {
          let i = calls;
          calls++;
          return i;
        }

        struct BigStruct {
          id: i32,
          data: array<vec4f, 64>,
        }

        @group(0) @binding(0) var<storage, read> items: array<BigStruct, 4>;

        fn fn_1() -> f32 {
          let destructured = (&items[nextIndex()]);
          let id = (*destructured).id;
          let data = (&(*destructured).data);
          return (f32(id) + (*data)[0i].x);
        }"
      `);
    });

    it('evaluates side-effecting indices into local and argument arrays once', () => {
      const Pair = d.struct({ x: d.i32, y: d.i32 });
      const Pairs = d.arrayOf(Pair, 2);
      const calls = tgpu.privateVar(d.u32);
      const nextIndex = () => {
        'use gpu';
        calls.$++;
        return 0;
      };

      const fn = tgpu.fn(
        [Pairs],
        d.i32,
      )((source) => {
        const local = Pairs([Pair({ x: 1, y: 2 }), Pair({ x: 3, y: 4 })]);
        const { x: lx, y: ly } = local[nextIndex()]!;
        const { x: ax, y: ay } = source[nextIndex()]!;
        return lx + ly + ax + ay;
      });

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "struct Pair {
          x: i32,
          y: i32,
        }

        var<private> calls: u32;

        fn nextIndex() -> i32 {
          calls++;
          return 0;
        }

        fn fn_1(source: array<Pair, 2>) -> i32 {
          var local = array<Pair, 2>(Pair(1i, 2i), Pair(3i, 4i));
          let destructured = (&local[nextIndex()]);
          let lx = (*destructured).x;
          let ly = (*destructured).y;
          let destructured_1 = source[nextIndex()];
          let ax = destructured_1.x;
          let ay = destructured_1.y;
          return (((lx + ly) + ax) + ay);
        }"
      `);
    });

    it('evaluates the producer once when destructuring fixed array length', () => {
      const calls = tgpu.privateVar(d.i32);
      const Values = d.arrayOf(d.i32, 2);
      const makeArray = () => {
        'use gpu';
        calls.$++;
        return Values([10, 20]);
      };

      const fn = () => {
        'use gpu';
        const { length: a } = makeArray();
        let { length: b } = makeArray();
        b += a;
        return b + calls.$;
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "var<private> calls: i32;

        fn makeArray() -> array<i32, 2> {
          calls++;
          return array<i32, 2>(10i, 20i);
        }

        fn fn_1() -> i32 {
          let destructured = makeArray();
          const a = 2;
          let destructured_1 = makeArray();
          var b = 2;
          b += a;
          return (b + calls);
        }"
      `);
    });

    it('does not conflict with locals or externals named destructured', () => {
      const Pair = d.struct({ a: d.i32, b: d.i32 });
      const destructured = () => {
        'use gpu';
        return Pair({ a: 2, b: 3 });
      };

      const fn = () => {
        'use gpu';
        const { a: x, b: y } = destructured();
        const { a: z } = destructured();
        const destructured_1 = 1;
        return x + y + z + destructured_1;
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "struct Pair {
          a: i32,
          b: i32,
        }

        fn destructured() -> Pair {
          return Pair(2i, 3i);
        }

        fn fn_1() -> i32 {
          let destructured_1 = destructured();
          let x = destructured_1.a;
          let y = destructured_1.b;
          let destructured_2 = destructured();
          let z = destructured_2.a;
          const destructured_1_1 = 1;
          return (((x + y) + z) + destructured_1_1);
        }"
      `);
    });

    it('handles empty destructuring for pure and side-effecting sources', () => {
      const calls = tgpu.privateVar(d.i32);
      const createSource = () => {
        'use gpu';
        calls.$++;
        return d.vec2i(2, 3);
      };

      const pureFn = () => {
        'use gpu';
        const source = d.vec2i(2, 3);
        let result = 0;
        {
          // oxlint-disable-next-line no-empty-pattern -- Regression for empty destructuring.
          const {} = source;
          result += source.x;
        }
        return result;
      };

      const effectfulFn = () => {
        'use gpu';
        let result = 0;
        {
          // oxlint-disable-next-line no-empty-pattern -- Regression for empty destructuring.
          const {} = createSource();
          result += calls.$;
        }
        return result;
      };

      expect(tgpu.resolve([pureFn])).toMatchInlineSnapshot(`
        "fn pureFn() -> i32 {
          let source = vec2i(2, 3);
          var result = 0;
          result += source.x;
          return result;
        }"
      `);

      expect(tgpu.resolve([effectfulFn])).toMatchInlineSnapshot(`
        "var<private> calls: i32;

        fn createSource() -> vec2i {
          calls++;
          return vec2i(2, 3);
        }

        fn effectfulFn() -> i32 {
          var result = 0;
          {
            let destructured = createSource();
            result += calls;
          }
          return result;
        }"
      `);
    });

    it('validates deferred expressions in empty destructuring', () => {
      const invalidArrayFn = () => {
        'use gpu';
        const v = d.vec2i(1, 2);
        // oxlint-disable-next-line no-empty-pattern -- Regression for validating deferred sources in empty destructuring.
        const {} = [v];
      };

      expect(() => tgpu.resolve([invalidArrayFn])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:invalidArrayFn
        - fn*:invalidArrayFn()
        - ArrayExpression: 'v' reference cannot be used in an array constructor.
        -----
        Try 'vec2i(v)' or 'arrayOf(vec2i, count)([...])' to copy the value instead.
        -----]
      `);
    });
  });

  describe('d.ref and pointers', () => {
    it('preserves field aliases and .$ access when destructuring d.ref on a local', () => {
      const Point = d.struct({ pos: d.vec2i, id: d.i32 });

      const fn = () => {
        'use gpu';
        const point = Point({ pos: d.vec2i(1, 2), id: 6 });
        const { pos, id } = d.ref(point);
        const { $: whole } = d.ref(point);
        pos.x += id;
        return whole.pos.x;
      };

      expect(fn()).toBe(7);
      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "struct Point {
          pos: vec2i,
          id: i32,
        }

        fn fn_1() -> i32 {
          var point = Point(vec2i(1, 2), 6i);
          let pos = (&point.pos);
          let id = point.id;
          let whole = (&point);
          (*pos).x += id;
          return (*whole).pos.x;
        }"
      `);
    });

    it('supports destructuring d.ref variables with const and scalar refs with let', () => {
      const Point = d.struct({ pos: d.vec2i, id: d.i32 });

      const fn = () => {
        'use gpu';
        const pointRef = d.ref(Point({ pos: d.vec2i(1, 2), id: 6 }));
        const { $: whole, pos } = pointRef;
        const scalarRef = d.ref(40);
        let { $: val } = scalarRef;
        pos.x += val;
        val += 1;
        return whole.pos.x + val - scalarRef.$;
      };

      expect(fn()).toBe(42);
      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "struct Point {
          pos: vec2i,
          id: i32,
        }

        fn fn_1() -> i32 {
          var pointRef = Point(vec2i(1, 2), 6i);
          let whole = (&pointRef);
          let pos = (&pointRef.pos);
          var scalarRef = 40;
          var val = scalarRef;
          (*pos).x += val;
          val += 1i;
          return (((*whole).pos.x + val) - scalarRef);
        }"
      `);
    });

    it('preserves const when destructuring a pure constant scalar d.ref', () => {
      const fn = () => {
        'use gpu';
        const { $: big } = d.ref(3000000000);
        return d.u32(big);
      };

      expect(fn()).toBe(3000000000);
      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "fn fn_1() -> u32 {
          const big = 3000000000;
          return u32(big);
        }"
      `);
    });

    it('handles $ alongside a field when destructuring a side-effecting d.ref', () => {
      const points = tgpu.privateVar(d.arrayOf(d.vec2i, 2));
      const calls = tgpu.privateVar(d.u32);
      const nextIndex = () => {
        'use gpu';
        const index = calls.$;
        calls.$++;
        return index % 2;
      };

      const fn = () => {
        'use gpu';
        const { $: whole, x } = d.ref(points.$[nextIndex()]!);
        whole.y += x;
        return whole.y;
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "var<private> calls: u32;

        fn nextIndex() -> u32 {
          let index = calls;
          calls++;
          return (index % 2u);
        }

        var<private> points: array<vec2i, 2>;

        fn fn_1() -> i32 {
          let destructured = (&points[nextIndex()]);
          let whole = (&(*destructured));
          let x = (*destructured).x;
          (*whole).y += x;
          return (*whole).y;
        }"
      `);
    });

    it('destructures pointer parameters and side-effecting pointer expressions', () => {
      const Point = d.struct({ pos: d.vec2i, id: d.i32 });
      const points = tgpu.privateVar(d.arrayOf(Point, 2));
      const calls = tgpu.privateVar(d.u32);
      const nextIndex = () => {
        'use gpu';
        const index = calls.$;
        calls.$++;
        return index % 2;
      };
      const nextPointPtr = tgpu['~unstable']
        .rawCodeSnippet('(&points[nextIndex()])', d.ptrPrivate(Point), 'private', true)
        .$uses({ points, nextIndex });

      const fromParam = tgpu.fn(
        [d.ptrFn(Point)],
        d.i32,
      )((ptr) => {
        const { $: whole, pos, id } = ptr;
        pos.x += id;
        return whole.pos.x;
      });

      const fromSideEffectingPtr = () => {
        'use gpu';
        const { $: whole, pos, id } = nextPointPtr.$;
        pos.x += id;
        return whole.pos.x;
      };

      expect(tgpu.resolve([fromParam])).toMatchInlineSnapshot(`
        "struct Point {
          pos: vec2i,
          id: i32,
        }

        fn fromParam(ptr_1: ptr<function, Point>) -> i32 {
          let whole = (&(*ptr_1));
          let pos = (&(*ptr_1).pos);
          let id = (*ptr_1).id;
          (*pos).x += id;
          return (*whole).pos.x;
        }"
      `);

      expect(tgpu.resolve([fromSideEffectingPtr])).toMatchInlineSnapshot(`
        "struct Point {
          pos: vec2i,
          id: i32,
        }

        var<private> points: array<Point, 2>;

        var<private> calls: u32;

        fn nextIndex() -> u32 {
          let index = calls;
          calls++;
          return (index % 2u);
        }

        fn fromSideEffectingPtr() -> i32 {
          let destructured = (&points[nextIndex()]);
          let whole = (&(*destructured));
          let pos = (&(*destructured).pos);
          let id = (*destructured).id;
          (*pos).x += id;
          return (*whole).pos.x;
        }"
      `);
    });

    it('rejects $ when destructuring a non-ref side-effecting memory expression', () => {
      const Point = d.struct({ pos: d.vec2i, id: d.i32 });
      const points = tgpu.privateVar(d.arrayOf(Point, 2));
      const calls = tgpu.privateVar(d.u32);
      const nextIndex = () => {
        'use gpu';
        const index = calls.$;
        calls.$++;
        return index % 2;
      };

      const fn = () => {
        'use gpu';
        // @ts-expect-error -- testing runtime error for missing $ property on non-ref
        const { $: whole } = points.$[nextIndex()]!;
        return whole.id;
      };

      expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:fn
        - fn*:fn(): Property '$' not found on 'points.$[nextIndex()]']
      `);
    });
  });

  describe('mutability and aliasing', () => {
    it('keeps two const bindings of the same non-ephemeral target aliased', () => {
      const Point = d.struct({ pos: d.vec2i });

      const structFn = () => {
        'use gpu';
        const { pos: first, pos: second } = Point({ pos: d.vec2i(1, 2) });
        first.x = 7;
        return second.x;
      };

      const comptimeRefFn = () => {
        'use gpu';
        const { $: a, $: b } = d.ref(d.vec2i(1, 2));
        a.x = 99;
        return b.x;
      };

      expect(structFn()).toBe(7);
      expect(tgpu.resolve([structFn])).toMatchInlineSnapshot(`
        "struct Point {
          pos: vec2i,
        }

        fn structFn() -> i32 {
          var destructured = Point(vec2i(1, 2));
          let first = (&destructured.pos);
          let second = (&destructured.pos);
          (*first).x = 7i;
          return (*second).x;
        }"
      `);

      expect(comptimeRefFn()).toBe(99);
      expect(tgpu.resolve([comptimeRefFn])).toMatchInlineSnapshot(`
        "fn comptimeRefFn() -> i32 {
          var destructured = vec2i(1, 2);
          let a = (&destructured);
          let b = (&destructured);
          (*a).x = 99i;
          return (*b).x;
        }"
      `);
    });

    it('allows mutable let destructuring of scalars and fresh struct fields', () => {
      const Point = d.struct({ pos: d.vec2i, id: d.i32 });
      const makePoint = () => {
        'use gpu';
        return Point({ pos: d.vec2i(2, 3), id: 7 });
      };

      const fn = () => {
        'use gpu';
        let { pos, id: first, id: second } = makePoint();
        pos = d.vec2i(pos.y, first);
        first += 1;
        return pos.x + pos.y + first + second;
      };

      expect(fn()).toBe(25);
      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "struct Point {
          pos: vec2i,
          id: i32,
        }

        fn makePoint() -> Point {
          return Point(vec2i(2, 3), 7i);
        }

        fn fn_1() -> i32 {
          let destructured = makePoint();
          var pos = destructured.pos;
          var first = destructured.id;
          let second = destructured.id;
          pos = vec2i(pos.y, first);
          first += 1i;
          return (((pos.x + pos.y) + first) + second);
        }"
      `);
    });

    it('allows binding $ alongside a scalar field in a let destructuring on a fresh d.ref', () => {
      const Point = d.struct({ pos: d.vec2i, id: d.i32 });

      const fn = () => {
        'use gpu';
        let { $: whole, id } = d.ref(Point({ pos: d.vec2i(1, 2), id: 3 }));
        whole.id = 10;
        id += 4;
        return whole.id + id;
      };

      expect(fn()).toBe(17);
      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "struct Point {
          pos: vec2i,
          id: i32,
        }

        fn fn_1() -> i32 {
          let destructured = Point(vec2i(1, 2), 3i);
          var whole = destructured;
          var id = destructured.id;
          whole.id = 10i;
          id += 4i;
          return (whole.id + id);
        }"
      `);
    });

    it('rejects aliasing in let destructuring of fresh structs and refs', () => {
      const Point = d.struct({ pos: d.vec2i, id: d.i32 });

      const duplicateField = () => {
        'use gpu';
        let { pos: first, pos: second } = Point({ pos: d.vec2i(1, 2), id: 3 });
        return first.x + second.y;
      };

      const wholeFirst = () => {
        'use gpu';
        let { $: whole, pos } = d.ref(Point({ pos: d.vec2i(1, 2), id: 3 }));
        pos.x = 50;
        return whole.pos.x;
      };

      const fieldFirst = () => {
        'use gpu';
        let { pos, $: whole } = d.ref(Point({ pos: d.vec2i(1, 2), id: 3 }));
        pos.x = 50;
        return whole.pos.x;
      };

      const duplicateWhole = () => {
        'use gpu';
        let { $: a, $: b } = d.ref(d.vec2i(1, 2));
        a.x = 99;
        return b.x;
      };

      expect(() => tgpu.resolve([duplicateField])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:duplicateField
        - fn*:duplicateField(): Cannot bind non-ephemeral field 'pos' more than once in a 'let' destructuring, because the bindings would alias. Use 'const' instead, or copy the value explicitly.]
      `);
      expect(() => tgpu.resolve([wholeFirst])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:wholeFirst
        - fn*:wholeFirst(): Cannot bind both '$' and non-ephemeral field 'pos' in a 'let' destructuring, because they would alias. Use 'const' instead, or copy the value explicitly.]
      `);
      expect(() => tgpu.resolve([fieldFirst])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:fieldFirst
        - fn*:fieldFirst(): Cannot bind '$' together with another non-ephemeral binding in a 'let' destructuring, because the bindings would alias. Use 'const' instead, or copy the value explicitly.]
      `);
      expect(() => tgpu.resolve([duplicateWhole])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:duplicateWhole
        - fn*:duplicateWhole(): Cannot bind '$' together with another non-ephemeral binding in a 'let' destructuring, because the bindings would alias. Use 'const' instead, or copy the value explicitly.]
      `);
    });
  });

  describe('comptime sources', () => {
    it('aliases shared non-ephemeral fields on a comptime object and rejects them in let', () => {
      const getSharedPair = tgpu.comptime(() => {
        const shared = d.vec2i(1, 2);
        return { first: shared, second: shared };
      });

      const constFn = () => {
        'use gpu';
        const { first, second } = getSharedPair();
        first.x = 99;
        return second.x;
      };

      const letSameKey = () => {
        'use gpu';
        let { first: a, first: b } = getSharedPair();
        a.x = 99;
        return b.x;
      };

      const letDifferentKeys = () => {
        'use gpu';
        let { first, second } = getSharedPair();
        first.x = 99;
        return second.x;
      };

      expect(constFn()).toBe(99);
      expect(tgpu.resolve([constFn])).toMatchInlineSnapshot(`
        "fn constFn() -> i32 {
          var first = vec2i(1, 2);
          let second = (&first);
          first.x = 99i;
          return (*second).x;
        }"
      `);
      expect(() => tgpu.resolve([letSameKey])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:letSameKey
        - fn*:letSameKey(): Cannot bind non-ephemeral field 'first' more than once in a 'let' destructuring, because the bindings would alias. Use 'const' instead, or copy the value explicitly.]
      `);
      expect(() => tgpu.resolve([letDifferentKeys])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:letDifferentKeys
        - fn*:letDifferentKeys(): Cannot bind both 'first' and 'second' in a 'let' destructuring, because they refer to the same non-ephemeral value and would alias. Use 'const' instead, or copy the value explicitly.]
      `);
    });

    it('materializes a comptime struct accessor once and preserves aliasing semantics', () => {
      const Point = d.struct({ pos: d.vec2i, id: d.i32 });
      const pointAcc = tgpu.accessor(Point, { pos: d.vec2i(1, 2), id: 3 });

      const fn = () => {
        'use gpu';
        const { pos: a, pos: b, id } = pointAcc.$;
        a.x = 99;
        return b.x + id;
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "struct Point {
          pos: vec2i,
          id: i32,
        }

        fn fn_1() -> i32 {
          var destructured = Point(vec2i(1, 2), 3i);
          let a = (&destructured.pos);
          let b = (&destructured.pos);
          let id = destructured.id;
          (*a).x = 99i;
          return ((*b).x + id);
        }"
      `);
    });

    it('does not falsely alias comptime vector swizzles or getters returning fresh vectors', () => {
      const extVec = d.vec3i(1, 2, 3);
      let getterCalls = 0;
      const freshSource = {
        get pos() {
          getterCalls++;
          return d.vec2i(getterCalls, getterCalls);
        },
      };

      const swizzleFn = () => {
        'use gpu';
        const { xy: a, xy: b } = extVec;
        let { yz: c, yz: e } = extVec;
        a.x = 10;
        c.x = 20;
        return a.x + b.x + c.x + e.x;
      };

      const getterFn = () => {
        'use gpu';
        const { pos: a, pos: b } = freshSource;
        let { pos: c, pos: e } = freshSource;
        a.x = 10;
        c.x = 20;
        return a.x + b.x + c.x + e.x;
      };

      expect(swizzleFn()).toBe(33);
      expect(tgpu.resolve([swizzleFn])).toMatchInlineSnapshot(`
        "fn swizzleFn() -> i32 {
          var a = vec2i(1, 2);
          let b = vec2i(1, 2);
          var c = vec2i(2, 3);
          let e = vec2i(2, 3);
          a.x = 10i;
          c.x = 20i;
          return (((a.x + b.x) + c.x) + e.x);
        }"
      `);

      expect(tgpu.resolve([getterFn])).toMatchInlineSnapshot(`
        "fn getterFn() -> i32 {
          var a = vec2i(1);
          let b = vec2i(2);
          var c = vec2i(3);
          let e = vec2i(4);
          a.x = 10i;
          c.x = 20i;
          return (((a.x + b.x) + c.x) + e.x);
        }"
      `);
      expect(getterCalls).toBe(4);
    });
  });

  describe('errors', () => {
    it('throws on unknown WGSL type in const destructuring', () => {
      const makeVec = () => {
        'use gpu';
        return d.vec3f(1, 2, 3);
      };

      const fn = () => {
        'use gpu';
        const { add } = makeVec();
        return add;
      };

      expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:fn
        - fn*:fn(): 'const add = #destructured.add' is invalid, cannot determine WGSL type of '#destructured.add'
        -----
        - Try using or defining a schema that matches your desired value the most, and wrap the value with it: 'const add = Schema(#destructured.add)'
        -----]
      `);
    });

    it('throws a descriptive error when destructuring a memory reference to let', () => {
      const Schema = d.struct({ prop: d.vec3f });
      const Point = d.struct({ pos: d.vec2i, id: d.i32 });

      const structField = () => {
        'use gpu';
        const struct = Schema();
        let { prop } = struct;
      };

      const refVarWhole = () => {
        'use gpu';
        const refVar = d.ref(Point({ pos: d.vec2i(1, 2), id: 3 }));
        let { $: whole } = refVar;
        return whole.id;
      };

      expect(() => tgpu.resolve([structField])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:structField
        - fn*:structField(): 'let prop = struct.prop' is invalid, because references cannot be assigned to 'let' variable declarations.
        -----
        - Try 'let prop = vec3f(struct.prop)' if you need to reassign 'prop' later
        - Try 'const prop = struct.prop' if you won't reassign 'prop' later.
        -----]
      `);
      expect(() => tgpu.resolve([refVarWhole])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:refVarWhole
        - fn*:refVarWhole(): 'let whole = refVar.$' is invalid, because references cannot be assigned to 'let' variable declarations.
        -----
        - Try 'let whole = Point(refVar.$)' if you need to reassign 'whole' later
        - Try 'const whole = refVar.$' if you won't reassign 'whole' later.
        -----]
      `);
    });

    it('throws a descriptive error for a missing destructured property', () => {
      const Pair = d.struct({ a: d.i32 });
      const makePair = () => {
        'use gpu';
        return Pair({ a: 1 });
      };

      const fn = () => {
        'use gpu';
        // @ts-expect-error -- testing runtime error for missing property
        const { missing } = makePair();
        return missing;
      };

      expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:fn
        - fn*:fn(): Property 'missing' not found on 'makePair()']
      `);
    });

    it('throws a descriptive error when destructuring a void expression', () => {
      const doNothing = () => {
        'use gpu';
      };
      const pureVoid = tgpu['~unstable'].rawCodeSnippet('/* noop */', d.Void, 'runtime', false);

      const nonEmptyVoid = () => {
        'use gpu';
        // @ts-expect-error -- testing runtime error for destructuring void
        const { a } = doNothing();
        return a;
      };

      const emptyPureVoid = () => {
        'use gpu';
        // @ts-expect-error -- testing runtime error for destructuring void
        // oxlint-disable-next-line no-empty-pattern -- Regression for empty destructuring of pure void.
        const {} = pureVoid.$;
      };

      expect(() => tgpu.resolve([nonEmptyVoid])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:nonEmptyVoid
        - fn*:nonEmptyVoid(): 'const { a } = doNothing()' is invalid, cannot determine WGSL type of 'doNothing()']
      `);
      expect(() => tgpu.resolve([emptyPureVoid])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:emptyPureVoid
        - fn*:emptyPureVoid(): 'const {} = pureVoid.$' is invalid, cannot determine WGSL type of 'pureVoid.$']
      `);
    });

    it('throws a descriptive error when destructuring comptime null or undefined', () => {
      const Point = d.struct({ pos: d.vec2i, id: d.i32 });
      const optSlot = tgpu.slot<{ a: number } | null>(null);
      const getUndef = tgpu.comptime((): { a: number } | undefined => undefined);
      const arrAcc = tgpu.accessor(d.arrayOf(Point, 2), [
        { pos: d.vec2i(1, 2), id: 3 },
        { pos: d.vec2i(4, 5), id: 6 },
      ]);

      const nonEmptyNullSlot = () => {
        'use gpu';
        // @ts-expect-error -- testing runtime error for destructuring null
        const { a } = optSlot.$;
        return a;
      };

      const emptyUndefined = () => {
        'use gpu';
        // @ts-expect-error -- testing runtime error for destructuring undefined
        // oxlint-disable-next-line no-empty-pattern -- Regression for empty destructuring of undefined.
        const {} = getUndef();
      };

      const oobStructElement = () => {
        'use gpu';
        // oxlint-disable-next-line no-empty-pattern -- Regression for destructuring out-of-bounds comptime struct element.
        const {} = arrAcc.$[99]!;
        return 1;
      };

      expect(() => tgpu.resolve([nonEmptyNullSlot])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:nonEmptyNullSlot
        - fn*:nonEmptyNullSlot(): 'const { a } = optSlot.$' is invalid, cannot destructure 'null']
      `);
      expect(() => tgpu.resolve([emptyUndefined])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:emptyUndefined
        - fn*:emptyUndefined(): 'const {} = getUndef()' is invalid, cannot destructure 'undefined']
      `);
      expect(() => tgpu.resolve([oobStructElement])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:oobStructElement
        - fn*:oobStructElement(): 'const {} = arrAcc.$[99]' is invalid, cannot destructure 'undefined']
      `);
    });
  });
});
