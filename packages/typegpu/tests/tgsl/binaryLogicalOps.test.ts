import { expect, describe, beforeEach } from 'vitest';
import { it } from 'typegpu-testing-utility';
import { tgpu, d } from 'typegpu';

describe('binaryLogicalOps', () => {
  const Boid = d.struct({ pos: d.vec3f });
  const BoidOnSteroids = d.struct({ pos: d.vec3f, strength: d.f32 });

  describe('relational', () => {
    describe('comptime', () => {
      it('handles numeric', () => {
        const x = 7 as number;
        const y = 8 as number;

        const f = () => {
          'use gpu';
          let r = true;
          r = x === y;
          r = x !== y;
          r = x < y;
          r = x <= y;
          r = x > y;
          r = x >= y;
        };

        expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
          "fn f() {
            var r = true;
            r = false;
            r = true;
            r = true;
            r = true;
            r = false;
            r = false;
          }"
        `);
      });

      it('equality comparison handles non numeric operands', () => {
        const x = Boid();
        const y = BoidOnSteroids();

        const eq = () => {
          'use gpu';
          const _r = x === y;
        };
        const ne = () => {
          'use gpu';
          const _r = x !== y;
        };

        expect(tgpu.resolve([eq])).toMatchInlineSnapshot(`
          "fn eq() {
            const _r = false;
          }"
        `);
        expect(tgpu.resolve([ne])).toMatchInlineSnapshot(`
          "fn ne() {
            const _r = true;
          }"
        `);
      });

      it('throws when both operands are not numeric', () => {
        const x = Boid();
        const y = BoidOnSteroids();

        const eq = () => {
          'use gpu';
          const _r = x === y;
        };
        const ne = () => {
          'use gpu';
          const _r = x !== y;
        };
        const lt = () => {
          'use gpu';
          const _r = x < y;
        };
        const le = () => {
          'use gpu';
          const _r = x <= y;
        };
        const gt = () => {
          'use gpu';
          const _r = x > y;
        };
        const ge = () => {
          'use gpu';
          const _r = x >= y;
        };

        expect(() => tgpu.resolve([lt])).toThrowErrorMatchingInlineSnapshot(`
          [Error: Resolution of the following tree failed:
          - <root>
          - fn*:lt
          - fn*:lt(): Comparison 'x < y' requires numeric operands.]
        `);
        expect(() => tgpu.resolve([le])).toThrowErrorMatchingInlineSnapshot(`
          [Error: Resolution of the following tree failed:
          - <root>
          - fn*:le
          - fn*:le(): Comparison 'x <= y' requires numeric operands.]
        `);
        expect(() => tgpu.resolve([gt])).toThrowErrorMatchingInlineSnapshot(`
          [Error: Resolution of the following tree failed:
          - <root>
          - fn*:gt
          - fn*:gt(): Comparison 'x > y' requires numeric operands.]
        `);
        expect(() => tgpu.resolve([ge])).toThrowErrorMatchingInlineSnapshot(`
          [Error: Resolution of the following tree failed:
          - <root>
          - fn*:ge
          - fn*:ge(): Comparison 'x >= y' requires numeric operands.]
        `);
      });

      it('when both operands are vectors suggests std function', () => {
        const x = d.vec3f();
        const y = x;

        const f = () => {
          'use gpu';
          return x >= y;
        };

        expect(() => tgpu.resolve([f])).toThrowErrorMatchingInlineSnapshot(`
          [Error: Resolution of the following tree failed:
          - <root>
          - fn*:f
          - fn*:f(): Comparison 'x >= y' requires numeric operands. For component-wise comparison, use 'std.ge'.]
        `);
      });
    });

    describe('runtime', () => {
      it('handles numeric', () => {
        const x = 7 as number;

        const f = tgpu.fn([d.i32])((y) => {
          'use gpu';
          let r = true;
          r = x === y;
          r = x !== y;
          r = x < y;
          r = x <= y;
          r = x > y;
          r = x >= y;
        });

        expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
          "fn f(y: i32) {
            var r = true;
            r = (7i == y);
            r = (7i != y);
            r = (7i < y);
            r = (7i <= y);
            r = (7i > y);
            r = (7i >= y);
          }"
        `);
      });

      it('equality comparison handles boolean operands', () => {
        const a = false;
        const cAccessor = tgpu.accessor(d.bool, () => true);
        const f = tgpu.fn([d.bool])((b) => {
          'use gpu';
          let r = true;
          r = cAccessor.$ === b;
          r = a !== b;
        });

        expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
          "fn f(b: bool) {
            var r = true;
            r = (true == b);
            r = (false != b);
          }"
        `);
      });

      it('throws when both operands are not numeric', () => {
        const xAccessor = tgpu.accessor(Boid, () => Boid());

        const eq = tgpu.fn([BoidOnSteroids])((y) => {
          'use gpu';
          const _r = xAccessor.$ === Boid(y);
        });
        const ne = tgpu.fn([BoidOnSteroids])((y) => {
          'use gpu';
          const _r = xAccessor.$ !== Boid(y);
        });
        const lt = tgpu.fn([BoidOnSteroids])((y) => {
          'use gpu';
          const _r = xAccessor.$ < Boid(y);
        });
        const le = tgpu.fn([BoidOnSteroids])((y) => {
          'use gpu';
          const _r = xAccessor.$ <= Boid(y);
        });
        const gt = tgpu.fn([BoidOnSteroids])((y) => {
          'use gpu';
          const _r = xAccessor.$ > Boid(y);
        });
        const ge = tgpu.fn([BoidOnSteroids])((y) => {
          'use gpu';
          const _r = xAccessor.$ >= Boid(y);
        });

        expect(() => tgpu.resolve([eq])).toThrowErrorMatchingInlineSnapshot(`
          [Error: Resolution of the following tree failed:
          - <root>
          - fn:eq: Comparison 'xAccessor.$ === Boid(y)' requires numeric or boolean operands. Got 'struct:Boid' and 'struct:Boid'.]
        `);
        expect(() => tgpu.resolve([ne])).toThrowErrorMatchingInlineSnapshot(
          `
          [Error: Resolution of the following tree failed:
          - <root>
          - fn:ne: Comparison 'xAccessor.$ !== Boid(y)' requires numeric or boolean operands. Got 'struct:Boid' and 'struct:Boid'.]
        `,
        );
        expect(() => tgpu.resolve([lt])).toThrowErrorMatchingInlineSnapshot(
          `
          [Error: Resolution of the following tree failed:
          - <root>
          - fn:lt: Comparison 'xAccessor.$ < Boid(y)' requires numeric operands. Got 'struct:Boid' and 'struct:Boid'.]
        `,
        );
        expect(() => tgpu.resolve([le])).toThrowErrorMatchingInlineSnapshot(
          `
          [Error: Resolution of the following tree failed:
          - <root>
          - fn:le: Comparison 'xAccessor.$ <= Boid(y)' requires numeric operands. Got 'struct:Boid' and 'struct:Boid'.]
        `,
        );
        expect(() => tgpu.resolve([gt])).toThrowErrorMatchingInlineSnapshot(
          `
          [Error: Resolution of the following tree failed:
          - <root>
          - fn:gt: Comparison 'xAccessor.$ > Boid(y)' requires numeric operands. Got 'struct:Boid' and 'struct:Boid'.]
        `,
        );
        expect(() => tgpu.resolve([ge])).toThrowErrorMatchingInlineSnapshot(
          `
          [Error: Resolution of the following tree failed:
          - <root>
          - fn:ge: Comparison 'xAccessor.$ >= Boid(y)' requires numeric operands. Got 'struct:Boid' and 'struct:Boid'.]
        `,
        );
      });

      it('when both operands are vectors suggests std function', () => {
        const x = d.vec3f();

        const f = tgpu.fn([d.vec3f])((y) => {
          'use gpu';
          return x === y;
        });

        expect(() => tgpu.resolve([f])).toThrowErrorMatchingInlineSnapshot(`
          [Error: Resolution of the following tree failed:
          - <root>
          - fn:f: Comparison 'x === y' requires numeric or boolean operands. Got 'vec3f' and 'vec3f'. For component-wise comparison, use 'std.eq'.]
        `);
      });
    });
  });

  describe('operator && runtime operands', () => {
    it('handles boolean operands', () => {
      const and = tgpu.fn(
        [d.bool, d.bool],
        d.bool,
      )((x, y) => {
        'use gpu';
        return x && y;
      });

      expect(tgpu.resolve([and])).toMatchInlineSnapshot(`
        "fn and(x: bool, y: bool) -> bool {
          return (x && y);
        }"
      `);
    });

    it('handles ref', () => {
      const and = () => {
        'use gpu';
        const a = d.ref(false);
        const b = d.ref(true);
        return !!(a.$ && b.$);
      };

      expect(tgpu.resolve([and])).toMatchInlineSnapshot(`
        "fn and() -> bool {
          var a = false;
          var b = true;
          return !(!((a && b)));
        }"
      `);
    });

    it('throws when both operands are not boolean', () => {
      const and = tgpu.fn(
        [d.u32, Boid],
        d.bool,
      )((x, y) => {
        'use gpu';
        return !!(x && y);
      });

      expect(() => tgpu.resolve([and])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn:and: Logical expression 'x && y' requires boolean operands. Got 'u32' and 'struct:Boid'.]
      `);
    });

    it('does not implicitly convert numbers to booleans', () => {
      const or = tgpu.fn(
        [d.u32, d.u32],
        d.bool,
      )((x, y) => {
        'use gpu';
        return !!(x && y);
      });

      expect(() => tgpu.resolve([or])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn:or: Logical expression 'x && y' requires boolean operands. Got 'u32' and 'u32'.]
      `);
    });
  });

  describe('operator || runtime operands', () => {
    it('handles boolean operands', () => {
      const or = tgpu.fn(
        [d.bool, d.bool],
        d.bool,
      )((x, y) => {
        'use gpu';
        return x || y;
      });

      expect(tgpu.resolve([or])).toMatchInlineSnapshot(`
        "fn or(x: bool, y: bool) -> bool {
          return (x || y);
        }"
      `);
    });

    it('handles ref', () => {
      const or = () => {
        'use gpu';
        const a = d.ref(false);
        const b = d.ref(true);
        return !!(a.$ || b.$);
      };

      expect(tgpu.resolve([or])).toMatchInlineSnapshot(`
        "fn or() -> bool {
          var a = false;
          var b = true;
          return !(!((a || b)));
        }"
      `);
    });

    it('throws when both operands are not boolean', () => {
      const or = tgpu.fn(
        [d.u32, Boid],
        d.bool,
      )((x, y) => {
        'use gpu';
        return !!(x || y);
      });

      expect(() => tgpu.resolve([or])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn:or: Logical expression 'x || y' requires boolean operands. Got 'u32' and 'struct:Boid'.]
      `);
    });

    it('does not implicitly convert numbers to booleans', () => {
      const or = tgpu.fn(
        [d.u32, d.u32],
        d.bool,
      )((x, y) => {
        'use gpu';
        return !!(x || y);
      });

      expect(() => tgpu.resolve([or])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn:or: Logical expression 'x || y' requires boolean operands. Got 'u32' and 'u32'.]
      `);
    });
  });

  describe('short-circuit evaluation', () => {
    const state = { counter: 0, result: true };
    const getTrackedBool = tgpu.comptime(() => {
      state.counter++;
      return state.result;
    });
    beforeEach(() => {
      state.counter = 0;
      state.result = true;
    });

    describe('inside condition', () => {
      it('handles ||', () => {
        const f = () => {
          'use gpu';
          let res = -1;
          // oxlint-disable-next-line(no-constant-binary-expression) -- part of the test
          if (true || getTrackedBool()) {
            res = 1;
          }
          return res;
        };

        expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
          "fn f() -> i32 {
            var res = -1;
            res = 1i;
            return res;
          }"
        `);
        expect(state.counter).toBe(0);
      });

      it('handles chained ||', () => {
        state.result = false;

        const f = () => {
          'use gpu';
          let res = -1;

          if (
            // oxlint-disable-next-line(no-constant-binary-expression) -- part of the test
            getTrackedBool() ||
            true ||
            getTrackedBool() ||
            getTrackedBool() ||
            getTrackedBool()
          ) {
            res = 1;
          }
          return res;
        };

        expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
          "fn f() -> i32 {
            var res = -1;
            res = 1i;
            return res;
          }"
        `);
        expect(state.counter).toEqual(1);
      });

      it('skips false lhs', () => {
        const f = tgpu.fn(
          [d.bool],
          d.i32,
        )((b) => {
          'use gpu';
          let res = -1;
          // oxlint-disable-next-line(no-constant-binary-expression) -- part of the test
          if (false || b) {
            res = 1;
          }
          return res;
        });

        expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
        "fn f(b: bool) -> i32 {
          var res = -1;
          if (b) {
            res = 1i;
          }
          return res;
        }"
      `);
      });

      it('throws when rhs cannot be converted to boolean', () => {
        const b = false;
        const f = tgpu.fn(
          [d.vec3f],
          d.i32,
        )((v) => {
          'use gpu';
          let res = -1;
          if (b || v) {
            res = 1;
          }
          return res;
        });

        expect(() => tgpu.resolve([f])).toThrowErrorMatchingInlineSnapshot(`
          [Error: Resolution of the following tree failed:
          - <root>
          - fn:f: Cannot convert 'v' of type 'vec3f' to any of the target types: [bool]]
        `);
      });

      it('handles &&', () => {
        const f = () => {
          'use gpu';
          let res = -1;
          // oxlint-disable-next-line(no-constant-binary-expression) -- part of the test
          if (false && getTrackedBool()) {
            res = 1;
          }
          return res;
        };

        expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
        "fn f() -> i32 {
          let res = -1;
          return res;
        }"
      `);
        expect(state.counter).toBe(0);
      });

      it('handles chained &&', () => {
        const f = () => {
          'use gpu';
          let res = -1;
          if (
            // oxlint-disable-next-line(no-constant-binary-expression) -- part of the test
            getTrackedBool() &&
            false &&
            getTrackedBool() &&
            getTrackedBool() &&
            getTrackedBool()
          ) {
            res = 1;
          }
          return res;
        };

        expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
        "fn f() -> i32 {
          let res = -1;
          return res;
        }"
      `);
        expect(state.counter).toBe(1);
      });

      it('skips true lhs', () => {
        const f = tgpu.fn(
          [d.bool],
          d.i32,
        )((b) => {
          'use gpu';
          let res = -1;
          // oxlint-disable-next-line(no-constant-binary-expression) -- part of the test
          if (true && b) {
            res = 1;
          }
          return res;
        });

        expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
        "fn f(b: bool) -> i32 {
          var res = -1;
          if (b) {
            res = 1i;
          }
          return res;
        }"
      `);
      });

      it('throws when rhs cannot be converted to boolean', () => {
        const b = true;
        const f = tgpu.fn(
          [d.vec3f],
          d.i32,
        )((v) => {
          'use gpu';
          let res = -1;
          if (b && v) {
            res = 1;
          }
          return res;
        });

        expect(() => tgpu.resolve([f])).toThrowErrorMatchingInlineSnapshot(`
          [Error: Resolution of the following tree failed:
          - <root>
          - fn:f: Cannot convert 'v' of type 'vec3f' to any of the target types: [bool]]
        `);
      });

      it('handles mixed operators', () => {
        const f = () => {
          'use gpu';
          let res = -1;
          // oxlint-disable-next-line(no-constant-binary-expression) -- part of the test
          if (true || (getTrackedBool() && getTrackedBool())) {
            res = 1;
          }
          return res;
        };

        expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
          "fn f() -> i32 {
            var res = -1;
            res = 1i;
            return res;
          }"
        `);
        expect(state.counter).toBe(0);
      });

      it('throws when comptime-known rhs is not convertible to bool', () => {
        const Boid = d.struct({ prop: d.u32 });
        const myAccess = tgpu.accessor(Boid);

        const fn = () => {
          'use gpu';
          // oxlint-disable-next-line(no-constant-binary-expression) -- part of the test
          if (true && myAccess.$) {
          }
        };

        expect(() => tgpu.resolve([tgpu.fn(fn).with(myAccess, { prop: 1 })]))
          .toThrowErrorMatchingInlineSnapshot(`
          [Error: Resolution of the following tree failed:
          - <root>
          - fn*:fn
          - fn*:fn(): Value {"prop":1} is not resolvable to type bool]
        `);
      });
    });

    describe('outside condition', () => {
      it('operator && returns comptime lhs if it is false', () => {
        const x = 0;
        const v = d.vec3f();

        const f = () => {
          'use gpu';
          const y = x && v;
        };

        expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
          "fn f() {
            const y = 0;
          }"
        `);
      });

      it('operator && returns comptime rhs if lhs is true', () => {
        const x = 1;
        const v = d.vec3f();

        const f = () => {
          'use gpu';
          const y = x && v;
        };

        expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
          "fn f() {
            let y = vec3f();
          }"
        `);
      });

      it('operator && returns runtime rhs if lhs is true', () => {
        const x = 1;

        const f = () => {
          'use gpu';
          const v = d.vec3f();
          const y = x && v;
        };

        expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
          "fn f() {
            let v = vec3f();
            let y = (&v);
          }"
        `);
      });

      it('operator || returns comptime lhs if it is true', () => {
        const x = 1;
        const v = d.vec3f();

        const f = () => {
          'use gpu';
          const y = x || v;
        };

        expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
          "fn f() {
            const y = 1;
          }"
        `);
      });

      it('operator || returns comptime rhs if lhs is false', () => {
        const x = 0;
        const v = d.vec3f();

        const f = () => {
          'use gpu';
          const y = x || v;
        };

        expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
          "fn f() {
            let y = vec3f();
          }"
        `);
      });

      it('operator || returns runtime rhs if lhs is false', () => {
        const x = 0;

        const f = () => {
          'use gpu';
          const v = d.vec3f();
          const y = x || v;
        };

        expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
          "fn f() {
            let v = vec3f();
            let y = (&v);
          }"
        `);
      });
    });
  });

  describe('nullish coalescing', () => {
    it('keeps a falsy but non-nullish comptime lhs', () => {
      const lhs = false as boolean | undefined;
      const fn = () => {
        'use gpu';
        return lhs ?? true;
      };

      expect(fn()).toBe(false);
      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "fn fn_1() -> bool {
          return false;
        }"
      `);
    });

    it('uses the rhs for a nullish comptime lhs', () => {
      const missing = undefined as boolean | undefined;
      const fn = () => {
        'use gpu';
        return missing ?? true;
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "fn fn_1() -> bool {
          return true;
        }"
      `);
    });

    it('folds a truthy non-bool comptime lhs inside a condition', () => {
      const n = 5 as number | undefined;
      const fn = () => {
        'use gpu';
        let res = -1;
        if (n ?? 0) {
          res = 1;
        }
        return res;
      };

      expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
        "fn fn_1() -> i32 {
          var res = -1;
          res = 1i;
          return res;
        }"
      `);
    });

    it('throws for a runtime lhs that is not an argument, which is never nullish', () => {
      const fn = tgpu.fn(
        [d.bool],
        d.bool,
      )((a) => {
        const b = !a;
        return b ?? true;
      });

      expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn:fn: 'b ?? true' always evaluates to 'b', because a runtime value is never null or undefined. Use 'b' directly.]
      `);
    });

    it('allows using ?? with optional arguments', () => {
      const fn = (a?: number) => {
        'use gpu';
        const value = a ?? 1;
      };
      const main = () => {
        'use gpu';
        fn();
        fn(10);
      };

      expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
        "fn fn_1() {
          const value = 1;
        }

        fn fn_2(a: i32) {
          let value = a;
        }

        fn main() {
          fn_1();
          fn_2(10i);
        }"
      `);
    });
  });
});
