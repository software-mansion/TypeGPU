import { describe, expect } from 'vitest';
import { CAPTURE, captureSnippets, it, test } from 'typegpu-testing-utility';
import { d, std, tgpu } from 'typegpu';
import * as ir from '../src/wgsir/index.ts';
import { originOf } from '../src/tgsl/gen/facts.ts';

describe('Swizzle assignment', () => {
  describe('JS', () => {
    it('allows for swizzle assignment', () => {
      const vec = d.vec4f();

      vec.xyzw = d.vec4f(1, 2, 3, 4);

      expect(vec).toStrictEqual(d.vec4f(1, 2, 3, 4));
    });

    it('covers all counts in both variants', () => {
      let vec = d.vec4f();
      vec.wy = d.vec2f(1, 2);
      expect(vec).toStrictEqual(d.vec4f(0, 2, 0, 1));

      vec = d.vec4f();
      vec.zxw = d.vec3f(1, 2, 3);
      expect(vec).toStrictEqual(d.vec4f(2, 0, 1, 3));

      vec = d.vec4f();
      vec.wzyx = d.vec4f(1, 2, 3, 4);
      expect(vec).toStrictEqual(d.vec4f(4, 3, 2, 1));

      vec = d.vec4f();
      vec.ag = d.vec2f(1, 2);
      expect(vec).toStrictEqual(d.vec4f(0, 2, 0, 1));

      vec = d.vec4f();
      vec.bra = d.vec3f(1, 2, 3);
      expect(vec).toStrictEqual(d.vec4f(2, 0, 1, 3));

      vec = d.vec4f();
      vec.abgr = d.vec4f(1, 2, 3, 4);
      expect(vec).toStrictEqual(d.vec4f(4, 3, 2, 1));
    });

    it('allows for partial swizzle assignment', () => {
      const vec = d.vec4f();

      vec.xzw = d.vec3f(1, 3, 4);

      expect(vec).toStrictEqual(d.vec4f(1, 0, 3, 4));
    });

    it('mimics wgsl order of execution', () => {
      // https://www.w3.org/TR/WGSL/#example-95005bab
      let v: [d.v4u] = [d.vec4u()];

      function updateAndIndex() {
        v[0] = std.add(v[0], d.vec4u(2, 4, 8, 10));
        return 0;
      }

      function updateAndRhs() {
        v[0].x = 900;
        v[0].z = 100;
        return d.vec2u(55, 66);
      }

      function evalOrderSwizzleAssignment() {
        v[0] = d.vec4u(0, 0, 0, 0);

        v[updateAndIndex()]!.yx = updateAndRhs();

        return v[0];
      }

      expect(evalOrderSwizzleAssignment()).toStrictEqual(d.vec4u(66, 55, 100, 10));
    });

    it('disallows repeated assignments', () => {
      const vec = d.vec4f(-1);

      expect(() => {
        // @ts-expect-error
        vec.xx = d.vec2f(1);
      }).toThrowErrorMatchingInlineSnapshot(
        `[TypeError: Cannot set property xx of [object Object] which has only a getter]`,
      );

      expect(() => {
        // @ts-expect-error
        vec.xzx = d.vec3f(1);
      }).toThrowErrorMatchingInlineSnapshot(
        `[TypeError: Cannot set property xzx of [object Object] which has only a getter]`,
      );
    });

    it('allows for self assignment', () => {
      const vec = d.vec4f(1, 2, 3, 4);

      vec.wzyx = vec;

      expect(vec).toStrictEqual(d.vec4f(4, 3, 2, 1));
    });
  });

  describe('GPU', () => {
    it('allows for swizzle assignment', () => {
      const fn = () => {
        'use gpu';
        const vec = d.vec4f();
        vec.xy = d.vec2f(1, 2);
        vec.wzy = d.vec3f(1, 2, 3);
        vec.xyzw = d.vec4f(vec);
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "fn fn_1() {
          var vec = vec4f();
          let swizzle = vec2f(1, 2);
          vec.x = swizzle.x;
          vec.y = swizzle.y;
          let swizzle_1 = vec3f(1, 2, 3);
          vec.w = swizzle_1.x;
          vec.z = swizzle_1.y;
          vec.y = swizzle_1.z;
          let swizzle_2 = vec;
          vec.x = swizzle_2.x;
          vec.y = swizzle_2.y;
          vec.z = swizzle_2.z;
          vec.w = swizzle_2.w;
        }"
      `);
    });

    it('allows for swizzle +=', () => {
      const fn = () => {
        'use gpu';
        const vec = d.vec4f();
        vec.xy += 1;
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "fn fn_1() {
          var vec = vec4f();
          let swizzle = vec.xy + 1f;
          vec.x = swizzle.x;
          vec.y = swizzle.y;
        }"
      `);
    });

    it('allows for number indexed swizzle assignment', () => {
      const fn = () => {
        'use gpu';
        const vec = d.vec4f();
        vec[0] += 1;
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "fn fn_1() {
          var vec = vec4f();
          vec.x += 1f;
        }"
      `);
    });

    it('allows for string indexed swizzle assignment', () => {
      const fn = () => {
        'use gpu';
        const vec = d.vec4f();
        vec['xy'] += 1;
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "fn fn_1() {
          var vec = vec4f();
          let swizzle = vec.xy + 1f;
          vec.x = swizzle.x;
          vec.y = swizzle.y;
        }"
      `);
    });

    it('disallows string injection', () => {
      const fn = () => {
        'use gpu';
        const vec = d.vec4f();
        vec['xy += 1; destroyWorld(); // ' as unknown as 1] += 1;
      };

      expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn*:fn
        - fn*:fn(): The swizzle 'xy += 1; destroyWorld(); // ' is invalid.]
      `);
    });

    describe('disallows assignment to immutable vectors', () => {
      test('constant', () => {
        const fn = () => {
          'use gpu';
          d.vec2f(1, 2).xy = d.vec2f(1, 2);
        };

        expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
          [Error: Resolution of the following tree failed:
          - <root>
          - fn*:fn
          - fn*:fn(): 'd.vec2f(1, 2).xy = d.vec2f(1, 2)' is invalid, because the left side is immutable during shader execution. Try using tgpu.privateVar or buffers.]
        `);
      });

      test('constant (update)', () => {
        const fn = () => {
          'use gpu';
          d.vec2f(1, 2).x++;
        };

        expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
          [Error: Resolution of the following tree failed:
          - <root>
          - fn*:fn
          - fn*:fn(): 'd.vec2f(1, 2).x++' is invalid, because the left side is immutable during shader execution. Try using tgpu.privateVar or buffers.]
        `);
      });

      test('constant-immutable-def', () => {
        const vec = tgpu.const(d.vec2f, d.vec2f(1, 2));
        const fn = () => {
          'use gpu';
          vec.$.xy = d.vec2f(1, 2);
        };

        expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
          [Error: Resolution of the following tree failed:
          - <root>
          - fn*:fn
          - fn*:fn(): 'vec.$.xy = d.vec2f(1, 2)' is invalid, because the left side is a constant.]
        `);
      });

      test('runtime-immutable-def', () => {
        const vecs = tgpu.const(d.arrayOf(d.vec2f, 2), [d.vec2f(), d.vec2f()]);
        const fn = () => {
          'use gpu';
          const i = 0;
          vecs.$[i]!.xy = d.vec2f(1, 2);
        };

        expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
          [Error: Resolution of the following tree failed:
          - <root>
          - fn*:fn
          - fn*:fn(): 'vecs.$[i].xy = d.vec2f(1, 2)' is invalid, because the left side is immutable.]
        `);
      });

      test('uniform', ({ root }) => {
        const vec = root.createUniform(d.vec2f);
        const fn = () => {
          'use gpu';
          vec.$.xy = d.vec2f(1, 2);
        };

        expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
          [Error: Resolution of the following tree failed:
          - <root>
          - fn*:fn
          - fn*:fn(): 'vec.$.xy = d.vec2f(1, 2)' is invalid, because uniform buffers cannot be mutated.]
        `);
      });

      test('readonly', ({ root }) => {
        const vec = root.createReadonly(d.vec2f);
        const fn = () => {
          'use gpu';
          vec.$.xy = d.vec2f(1, 2);
        };

        expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
          [Error: Resolution of the following tree failed:
          - <root>
          - fn*:fn
          - fn*:fn(): 'vec.$.xy = d.vec2f(1, 2)' is invalid, because readonly buffers cannot be mutated.]
        `);
      });

      test('immediate', () => {
        const vec = tgpu['~unstable'].immediateVar(d.vec2f);
        const fn = () => {
          'use gpu';
          vec.$.xy = d.vec2f(1, 2);
        };

        expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
          [Error: Resolution of the following tree failed:
          - <root>
          - fn*:fn
          - fn*:fn(): 'vec.$.xy = d.vec2f(1, 2)' is invalid, because immediate variables cannot be mutated.]
        `);
      });

      test('argument', () => {
        const fn = tgpu.fn([d.vec2f])((vec) => {
          'use gpu';
          // oxlint-disable-next-line typegpu/no-invalid-assignment -- this is a test
          vec.xy = d.vec2f(1, 2);
        });

        expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
          [Error: Resolution of the following tree failed:
          - <root>
          - fn:fn: 'vec.xy = d.vec2f(1, 2)' is invalid, because non-pointer arguments cannot be mutated.]
        `);
      });

      it('runtime', () => {
        const fn = () => {
          'use gpu';
          const x = 7;
          d.vec2f(x).xy = d.vec2f(1, 2);
        };

        expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
          [Error: Resolution of the following tree failed:
          - <root>
          - fn*:fn
          - fn*:fn(): 'd.vec2f(x).xy = d.vec2f(1, 2)' is invalid, because the left side is not a reference to an existing value.]
        `);
      });
    });

    it('allows for swizzle assignment to a mutable buffer', ({ root }) => {
      const vec = root.createMutable(d.vec2f);
      const fn = () => {
        'use gpu';
        vec.$.xy = d.vec2f(1, 2);
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "@group(0) @binding(0) var<storage, read_write> vec: vec2f;

        fn fn_1() {
          let swizzle = vec2f(1, 2);
          vec.x = swizzle.x;
          vec.y = swizzle.y;
        }"
      `);
    });

    it('allows for swizzle assignment to a private variable', () => {
      const vec = tgpu.privateVar(d.vec2f);
      const fn = () => {
        'use gpu';
        vec.$.xy = d.vec2f(1, 2);
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "var<private> vec: vec2f;

        fn fn_1() {
          let swizzle = vec2f(1, 2);
          vec.x = swizzle.x;
          vec.y = swizzle.y;
        }"
      `);
    });

    it('allows for swizzle assignment to a workgroup variable', () => {
      const vec = tgpu.workgroupVar(d.vec2f);
      const fn = () => {
        'use gpu';
        vec.$.xy = d.vec2f(1, 2);
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "var<workgroup> vec: vec2f;

        fn fn_1() {
          let swizzle = vec2f(1, 2);
          vec.x = swizzle.x;
          vec.y = swizzle.y;
        }"
      `);
    });

    it('allows for swizzle assignment to a variable from outer function', () => {
      const fn = tgpu.fn([d.ptrFn(d.vec2f)])((vec) => {
        'use gpu';
        vec.$.xy = d.vec2f(1, 2);
      });

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "fn fn_1(vec: ptr<function, vec2f>) {
          let swizzle = vec2f(1, 2);
          (*vec).x = swizzle.x;
          (*vec).y = swizzle.y;
        }"
      `);
    });

    it('disallows argument swizzle then swizzle assignment', () => {
      const fn = tgpu.fn([d.vec4f])((v) => {
        'use gpu';
        // oxlint-disable-next-line typegpu/no-invalid-assignment
        v.xy.yx = d.vec2f();
      });

      expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn:fn: 'v.xy.yx = d.vec2f()' is invalid. Nested swizzle mutation is disallowed for JS consistency.]
      `);
    });

    it('disallows argument swizzle then prop argument assignment', () => {
      const fn = tgpu.fn([d.vec4f])((v) => {
        'use gpu';
        // oxlint-disable-next-line typegpu/no-invalid-assignment
        v.xy.x = 1;
      });

      expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn:fn: 'v.xy.x = 1' is invalid. Nested swizzle mutation is disallowed for JS consistency.]
      `);
    });

    it('disallows argument swizzle then index argument assignment', () => {
      const fn = tgpu.fn([d.vec4f])((v) => {
        'use gpu';
        // oxlint-disable-next-line typegpu/no-invalid-assignment
        v.xy[0] = 1;
      });

      expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn:fn: 'v.xy[0] = 1' is invalid. Nested swizzle mutation is disallowed for JS consistency.]
      `);
    });

    it('disallows argument swizzle then prop argument update', () => {
      const fn = tgpu.fn([d.vec4f])((v) => {
        'use gpu';
        // oxlint-disable-next-line typegpu/no-invalid-assignment
        v.xy.x++;
      });

      expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn:fn: 'v.xy.x++' is invalid. Nested swizzle mutation is disallowed for JS consistency.]
      `);
    });

    it('correctly infers origin of a non-assigned lhs swizzle', () => {
      const fn = tgpu.fn([d.vec4f])((v) => {
        'use gpu';
        const t = [1, 2, 3];
        t[CAPTURE(v.xy).x] = 1;
      });

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "fn fn_1(v: vec4f) {
          var t = array<i32, 3>(1, 2, 3);
          t[u32(v.xy.x)] = 1i;
        }"
      `);
      expect(originOf(undefined, captureSnippets(fn)[0] as ir.ExprNode)).toBe('runtime'); // swizzle assignment would give 'argument'
    });
  });
});
