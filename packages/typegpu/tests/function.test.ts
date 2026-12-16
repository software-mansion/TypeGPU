import { describe, expect, expectTypeOf, it } from 'vitest';
import { tgpu, d, type TgpuFn, type TgpuFnShell } from 'typegpu';

const empty = tgpu.fn([])`() {
  // do nothing
}`;

describe('tgpu.fn', () => {
  it('reuses a shelled callback on the CPU and when generating WGSL', () => {
    const callback = tgpu.fn(
      [d.u32],
      d.u32,
    )((value) => {
      'use gpu';
      return value + 1;
    });
    const wrapped = tgpu.fn([d.u32], d.u32)(callback);

    expect(wrapped(41)).toBe(42);
    const wgsl = tgpu.resolve([wrapped]);
    expect(wgsl).toContain('(value: u32) -> u32');
    expect(wgsl).toContain('return (value + 1u);');
  });

  it('preserves raw WGSL callbacks and their externals when reusing a shell', () => {
    const addend = tgpu.const(d.u32, 2);
    const callback = tgpu.fn([d.u32], d.u32)`(value: u32) -> u32 {
      return value + addend;
    }`.$uses({ addend });
    const wrapped = tgpu.fn([d.u32], d.u32)(callback);

    expect(tgpu.resolve([wrapped])).toContain('const addend: u32 = 2u;');
    expect(tgpu.resolve([wrapped])).toContain('return value + addend;');
  });

  it('reuses independently constructed equivalent array argument and return types', () => {
    const original = d.arrayOf(d.u32, 2);
    const callback = tgpu.fn([original], original)`(values: array<u32, 2>) -> array<u32, 2> {
      return values;
    }`;
    const wrapped = tgpu.fn([d.arrayOf(d.u32, 2)], d.arrayOf(d.u32, 2))(callback);

    const wgsl = tgpu.resolve([wrapped]);
    expect(wgsl).toContain('(values: array<u32,2>) -> array<u32,2>');
    expect(wgsl).toContain('return values;');

    expect(() => tgpu.fn([d.arrayOf(d.u32, 3)], original)(callback)).toThrow(Error);
    expect(() => tgpu.fn([d.arrayOf(d.f32, 2)], original)(callback)).toThrow(Error);
    expect(() => tgpu.fn([original], d.arrayOf(d.u32, 3))(callback)).toThrow(Error);
    expect(() => tgpu.fn([original], d.arrayOf(d.f32, 2))(callback)).toThrow(Error);
  });

  it('preserves nominal struct identities and pointer storage types', () => {
    const Item = d.struct({ value: d.u32 });
    const OtherItem = d.struct({ value: d.u32 });
    const identity = tgpu.fn([Item], Item)`(value: Item) -> Item { return value; }`;
    expect(() => tgpu.fn([OtherItem], Item)(identity)).toThrow(Error);
    expect(() => tgpu.fn([Item], OtherItem)(identity)).toThrow(Error);
    expect(tgpu.resolve([identity])).toContain('(value: Item) -> Item');

    const increment = tgpu.fn([d.ptrFn(d.u32)])`(value: ptr<function, u32>) {
      *value += 1u;
    }`;
    const wrapped = tgpu.fn([d.ptrFn(d.u32)])(increment);
    expect(tgpu.resolve([wrapped])).toContain('(value: ptr<function,u32>)');
    expect(() => tgpu.fn([d.ptrPrivate(d.u32)])(increment)).toThrow(Error);
    expect(() => tgpu.fn([d.ptrFn(d.f32)])(increment)).toThrow(Error);
  });

  it('rejects incompatible callback shells before generating invalid WGSL', () => {
    const callback = tgpu.fn([d.u32], d.u32)((value) => value);

    expect(() => tgpu.fn([d.f32], d.u32)(callback)).toThrow(Error);
    expect(() => tgpu.fn([d.u32], d.f32)(callback)).toThrow(Error);
    expect(() => tgpu.fn([d.u32, d.u32], d.u32)(callback)).toThrow(Error);
  });

  it('should inject function declaration', () => {
    expect(tgpu.resolve([empty])).toMatchInlineSnapshot(`
      "fn empty() {
        // do nothing
      }"
    `);
  });

  it('should inject function declaration only once', () => {
    const main = tgpu.fn([])`() { empty(); empty(); }`.$uses({ empty });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn empty() {
        // do nothing
      }

      fn main() { empty(); empty(); }"
    `);
  });

  it('should inject function declaration only once (calls are nested)', () => {
    const nestedA = tgpu.fn([])`() { empty(); }`.$uses({ empty });
    const nestedB = tgpu.fn([])`() { empty(); }`.$uses({ empty });

    const main = tgpu.fn([])`() { nestedA(); nestedB(); }`.$uses({ nestedA, nestedB });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn empty() {
        // do nothing
      }

      fn nestedA() { empty(); }

      fn nestedB() { empty(); }

      fn main() { nestedA(); nestedB(); }"
    `);
  });

  it('resolves captured functions named like inherited object properties', () => {
    const valueOf = tgpu.fn([], d.f32)(() => 1);
    const toString = tgpu.fn([], d.f32)(() => 2);
    const constructor = tgpu.fn([], d.f32)(() => 3);

    const main = tgpu.fn([], d.f32)(() => valueOf() + toString() + constructor());

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn valueOf() -> f32 {
        return 1f;
      }

      fn toString() -> f32 {
        return 2f;
      }

      fn constructor() -> f32 {
        return 3f;
      }

      fn main() -> f32 {
        return ((valueOf() + toString()) + constructor());
      }"
    `);
  });

  it('creates typed shell from parameters', () => {
    const proc = tgpu.fn([]);
    const one = tgpu.fn([d.f32]);
    const two = tgpu.fn([d.f32, d.u32]);

    expectTypeOf(proc).toEqualTypeOf<TgpuFnShell<[], d.Void>>();
    expectTypeOf<ReturnType<typeof proc>>().toEqualTypeOf<TgpuFn<() => d.Void>>();

    expectTypeOf(one).toEqualTypeOf<TgpuFnShell<[d.F32], d.Void>>();
    expectTypeOf<ReturnType<typeof one>>().toEqualTypeOf<TgpuFn<(arg_0: d.F32) => d.Void>>();

    expectTypeOf(two).toEqualTypeOf<TgpuFnShell<[d.F32, d.U32], d.Void>>();
    expectTypeOf<ReturnType<typeof two>>().toEqualTypeOf<
      TgpuFn<(arg_0: d.F32, arg_1: d.U32) => d.Void>
    >();
  });

  it('creates typed shell from parameters and return type', () => {
    const proc = tgpu.fn([], d.bool);
    const one = tgpu.fn([d.f32], d.bool);
    const two = tgpu.fn([d.f32, d.u32], d.bool);

    expectTypeOf(proc).toEqualTypeOf<TgpuFnShell<[], d.Bool>>();
    expectTypeOf<ReturnType<typeof proc>>().toEqualTypeOf<TgpuFn<() => d.Bool>>();

    expectTypeOf(one).toEqualTypeOf<TgpuFnShell<[d.F32], d.Bool>>();
    expectTypeOf<ReturnType<typeof one>>().toEqualTypeOf<TgpuFn<(arg_0: d.F32) => d.Bool>>();

    expectTypeOf(two).toEqualTypeOf<TgpuFnShell<[d.F32, d.U32], d.Bool>>();
    expectTypeOf<ReturnType<typeof two>>().toEqualTypeOf<
      TgpuFn<(arg_0: d.F32, arg_1: d.U32) => d.Bool>
    >();
  });
});

describe('tgpu.computeFn', () => {
  it('does not create In struct when the are no arguments', () => {
    const foo = tgpu.computeFn({ workgroupSize: [1] })(() => {
      const x = 2;
    });

    expect(tgpu.resolve([foo])).not.toContain('struct');
    expect(foo.shell.argTypes).toStrictEqual([]);
  });

  it('does not create In struct when there is empty object for arguments', () => {
    const foo = tgpu.computeFn({ in: {}, workgroupSize: [1] })(() => {
      const x = 2;
    });

    expect(tgpu.resolve([foo])).not.toContain('struct');
    expect(foo.shell.argTypes).toStrictEqual([]);
  });
});

describe('tgpu.vertexFn', () => {
  it('does not create In struct when the are no arguments', () => {
    const foo = tgpu.vertexFn({
      out: { pos: d.builtin.position },
    })(() => ({
      pos: d.vec4f(),
    }));
    expect(tgpu.resolve([foo])).not.toContain('struct foo_In');
    expect(tgpu.resolve([foo])).toContain('struct foo_Out');
    expect(foo.shell.argTypes).toStrictEqual([]);
  });

  it('does not create In struct when there is empty object for arguments', () => {
    const foo = tgpu.vertexFn({
      in: {},
      out: { pos: d.builtin.position },
    })(() => {
      return {
        pos: d.vec4f(),
      };
    });
    expect(tgpu.resolve([foo])).not.toContain('struct foo_In');
    expect(tgpu.resolve([foo])).toContain('struct foo_Out');
    expect(foo.shell.argTypes).toStrictEqual([]);
  });
});

describe('tgpu.fragmentFn', () => {
  it('does not create Out struct when the are no output parameters', () => {
    const foo = tgpu.fragmentFn({ out: d.Void })(() => {});
    expect(tgpu.resolve([foo])).not.toContain('struct foo_Out');
  });
});
