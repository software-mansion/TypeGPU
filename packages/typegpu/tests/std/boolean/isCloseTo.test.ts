import { describe, expect, it } from 'vitest';
import { d, tgpu } from 'typegpu';
import { isCloseTo } from 'typegpu/std';

describe('isCloseTo', () => {
  it('returns true for close f32 containers', () => {
    expect(isCloseTo(d.vec2f(0, 0), d.vec2f(0.0012, -0.009))).toBe(true);
    expect(isCloseTo(d.vec3f(1.05, -2.18, 1.22), d.vec3f(1.05, -2.17777, 1.229))).toBe(true);
    expect(
      isCloseTo(d.vec4f(3.8, -4.87, -2.42, -1.97), d.vec4f(3.794, -4.861, -2.412, -1.971)),
    ).toBe(true);
  });

  it('returns true for close numbers', () => {
    expect(isCloseTo(0, 0.009)).toBe(true);
    expect(isCloseTo(0, 0.0009)).toBe(true);
  });

  it('returns false for distant f32 containers', () => {
    expect(isCloseTo(d.vec2f(0, 0), d.vec2f(0, 1))).toBe(false);
    expect(isCloseTo(d.vec3f(100, 100, 100), d.vec3f(101, 100, 100))).toBe(false);
    expect(isCloseTo(d.vec4f(1, 2, 3, 4), d.vec4f(1.02, 2.02, 3.02, 4.02))).toBe(false);
  });

  it('returns false for distant numbers', () => {
    expect(isCloseTo(0, 0.9)).toBe(false);
    expect(isCloseTo(0, 0.09)).toBe(false);
  });

  it('applies precision correctly', () => {
    // default precision of 0.01
    expect(isCloseTo(d.vec2f(0, 0), d.vec2f(0, 0.009))).toBe(true);
    expect(isCloseTo(d.vec2f(0, 0), d.vec2f(0, 0.011))).toBe(false);

    expect(isCloseTo(d.vec2f(0, 0), d.vec2f(0, 0.09), 0.1)).toBe(true);
    expect(isCloseTo(d.vec2f(0, 0), d.vec2f(0, 0.11), 0.1)).toBe(false);

    expect(isCloseTo(d.vec2f(0, 0), d.vec2f(0, 0.0009), 0.001)).toBe(true);
    expect(isCloseTo(d.vec2f(0, 0), d.vec2f(0, 0.0011), 0.001)).toBe(false);

    expect(isCloseTo(d.vec2f(0, 0), d.vec2f(0, 9), 10)).toBe(true);
    expect(isCloseTo(d.vec2f(0, 0), d.vec2f(0, 11), 10)).toBe(false);
  });

  it('does not duplicate any of its sides', () => {
    const myVar = tgpu.privateVar(d.u32, 0);
    const modify1 = () => {
      'use gpu';
      const value = myVar.$;
      myVar.$ += 1;
      return d.vec2f(value);
    };
    const modify2 = () => {
      'use gpu';
      const value = myVar.$;
      myVar.$ += 2;
      return d.vec2f(value);
    };
    const main = () => {
      'use gpu';
      return isCloseTo(modify1(), modify2());
    };

    const code = tgpu.resolve([main]);
    expect(code).toMatchInlineSnapshot(`
      "var<private> myVar: u32;

      fn modify1() -> vec2f {
        let value = myVar;
        myVar += 1u;
        return vec2f(f32(value));
      }

      fn modify2() -> vec2f {
        let value = myVar;
        myVar += 2u;
        return vec2f(f32(value));
      }

      fn main() -> bool {
        return all(abs(modify1() - modify2()) <= vec2f(0.01f));
      }"
    `);
    expect(code.match(/modify1/g)?.length).toBe(1 /* decl */ + 1 /* call */);
    expect(code.match(/modify2/g)?.length).toBe(1 /* decl */ + 1 /* call */);
  });

  it('forbids f16', () => {
    // @ts-expect-error
    expect(() => isCloseTo(d.vec2h(), d.vec2h())).toThrow("got 'vec2h'");
    // @ts-expect-error
    expect(() => isCloseTo(d.vec3h(), d.vec3h())).toThrow("got 'vec3h'");
    // @ts-expect-error
    expect(() => isCloseTo(d.vec4h(), d.vec4h())).toThrow("got 'vec4h'");

    const scalar = () => {
      'use gpu';
      const a = d.f16();
      const b = d.f16();
      return isCloseTo(a, b);
    };
    expect(() => tgpu.resolve([scalar])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:scalar
      - fn*:scalar()
      - fn:isCloseTo: Unsupported data types: f16, f16. Supported types are: f32, vec2f, vec3f, vec4f.]
    `);

    const vector = () => {
      'use gpu';
      const a = d.vec3h();
      const b = d.vec3h();
      // @ts-expect-error
      return isCloseTo(a, b);
    };
    expect(() => tgpu.resolve([vector])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:vector
      - fn*:vector()
      - fn:isCloseTo: Unsupported data types: vec3h, vec3h. Supported types are: f32, vec2f, vec3f, vec4f.]
    `);

    const precision = () => {
      'use gpu';
      const a = d.f32();
      const p = d.f16(0.1);
      return isCloseTo(a, 0, p);
    };
    expect(() => tgpu.resolve([precision])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:precision
      - fn*:precision()
      - fn:isCloseTo: Unsupported data types: f16. Supported types are: f32, vec2f, vec3f, vec4f.]
    `);
  });
});
