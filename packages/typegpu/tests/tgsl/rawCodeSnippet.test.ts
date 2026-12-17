import { describe, expect, expectTypeOf } from 'vitest';
import { it } from 'typegpu-testing-utility';
import { tgpu, d } from 'typegpu';

describe('rawCodeSnippet', () => {
  it('should throw a descriptive error when called in JS', () => {
    const rawSnippet = tgpu['~unstable'].rawCodeSnippet('3', d.f32);

    const myFn = tgpu.fn(
      [],
      d.f32,
    )(() => {
      return rawSnippet.$;
    });

    expect(() => myFn()).toThrowErrorMatchingInlineSnapshot(`
      [Error: Execution of the following tree failed:
      - fn:myFn: Raw code snippets can only be used on the GPU.]
    `);
  });

  it('should properly inline', () => {
    const rawSnippet = tgpu['~unstable'].rawCodeSnippet('3f', d.f32);

    const myFn = tgpu.fn(
      [],
      d.f32,
    )(() => {
      return rawSnippet.$;
    });

    expect(tgpu.resolve([myFn])).toMatchInlineSnapshot(`
      "fn myFn() -> f32 {
        return 3f;
      }"
    `);
  });

  it('should use the origin', () => {
    const rawSnippet = tgpu['~unstable'].rawCodeSnippet('3f', d.f32, 'constant');

    const myFn = tgpu.fn(
      [],
      d.f32,
    )(() => {
      const a = rawSnippet.$; // should resolve to 'const' instead of 'let'
      return a;
    });

    expect(tgpu.resolve([myFn])).toMatchInlineSnapshot(`
      "fn myFn() -> f32 {
        const a = 3f;
        return a;
      }"
    `);
  });

  it('should properly resolve dependencies', ({ root }) => {
    const myBuffer = root.createUniform(d.u32, 7);

    const rawSnippet = tgpu['~unstable']
      .rawCodeSnippet('myBuffer', d.u32, 'uniform')
      .$uses({ myBuffer });

    const myFn = tgpu.fn(
      [],
      d.u32,
    )(() => {
      return rawSnippet.$;
    });

    expect(tgpu.resolve([myFn])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> myBuffer: u32;

      fn myFn() -> u32 {
        return myBuffer;
      }"
    `);
  });

  it('should properly resolve layout dependencies', ({ root }) => {
    const myLayout = tgpu.bindGroupLayout({ myBuffer: { uniform: d.u32 } });

    const rawSnippet = tgpu['~unstable']
      .rawCodeSnippet('myLayout.$.myBuffer', d.u32, 'uniform')
      .$uses({ myLayout });

    const myFn = tgpu.fn(
      [],
      d.u32,
    )(() => {
      return rawSnippet.$;
    });

    expect(tgpu.resolve([myFn])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> myBuffer: u32;

      fn myFn() -> u32 {
        return myBuffer;
      }"
    `);
  });

  it('should not duplicate dependencies', ({ root }) => {
    const myBuffer = root.createUniform(d.u32, 7);

    const rawSnippet = tgpu['~unstable']
      .rawCodeSnippet('myBuffer', d.u32, 'uniform')
      .$uses({ myBuffer });

    const myFn = tgpu.fn(
      [],
      d.u32,
    )(() => {
      return myBuffer.$ + rawSnippet.$;
    });

    expect(tgpu.resolve([myFn])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> myBuffer: u32;

      fn myFn() -> u32 {
        return (myBuffer + myBuffer);
      }"
    `);
  });

  it("throws when '$uses' is called multiple times", ({ root }) => {
    const myBuffer = root.createUniform(d.u32, 7);

    const rawSnippet = tgpu['~unstable']
      .rawCodeSnippet('myBuffer', d.u32, 'uniform')
      .$uses({ myBuffer });

    expect(() => rawSnippet.$uses({ myBuffer })).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot call '$uses' multiple times. If you wish to override dependencies, use slots or accessors instead.]`,
    );
  });

  it('should be accessed transitively through a slot', () => {
    const exprSlot = tgpu.slot(tgpu['~unstable'].rawCodeSnippet('0.5 + 0.2', d.f32, 'constant'));

    const foo = () => {
      'use gpu';
      return exprSlot.$;
    };

    expectTypeOf<typeof exprSlot.$>().toEqualTypeOf<number>();
    expect(tgpu.resolve([foo])).toMatchInlineSnapshot(`
      "fn foo() -> f32 {
        return 0.5 + 0.2;
      }"
    `);
  });

  it('keeps the inputs of raw entry functions that only a snippet uses', () => {
    const index = tgpu['~unstable'].rawCodeSnippet('i', d.u32);
    const compute = tgpu
      .computeFn({ in: { i: d.builtin.localInvocationIndex }, workgroupSize: [4] })(
        '{ let k = index; }',
      )
      .$uses({ index });

    const uv = tgpu['~unstable'].rawCodeSnippet('in.uv', d.vec2f);
    const fragment = tgpu
      .fragmentFn({ in: { uv: d.vec2f }, out: d.vec4f })('{ return vec4f(uv, 0, 1); }')
      .$uses({ uv });

    expect(tgpu.resolve([compute, fragment])).toMatchInlineSnapshot(`
      "@compute @workgroup_size(4) fn compute(@builtin(local_invocation_index) i: u32) { let k = i; }

      struct fragment_Input {
        @location(0) uv: vec2f,
      }

      @fragment fn fragment(in: fragment_Input) -> @location(0)  vec4f { return vec4f(in.uv, 0, 1); }"
    `);
  });
});

// The retained input shadows the external constant after substitution.
it.fails('uses the external when its generated name matches a raw entry input', () => {
  const arg = tgpu.const(d.u32, 10).$name('foo');
  const compute = tgpu
    .computeFn({ in: { foo: d.builtin.localInvocationIndex }, workgroupSize: [4] })('{let n=arg;}')
    .$uses({ arg });

  const code = tgpu.resolve([compute]);
  expect(code).toContain('const foo: u32 = 10u;');
  expect(code).toContain('fn compute() {let n=foo;}');
});
