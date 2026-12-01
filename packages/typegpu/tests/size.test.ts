import { describe, expect, expectTypeOf, it } from 'vitest';
import { tgpu, d } from 'typegpu';

describe('d.size', () => {
  it('adds @size attribute for the custom sized struct members', () => {
    const s1 = d.struct({
      a: d.u32,
      b: d.size(16, d.u32),
      c: d.u32,
    });

    expect(tgpu.resolve([s1])).toContain('@size(16) b: u32,');
  });

  it('changes size of the struct containing aligned member', () => {
    expect(
      d.sizeOf(
        d.struct({
          a: d.u32,
          b: d.u32,
          c: d.u32,
        }),
      ),
    ).toBe(12);

    expect(
      d.sizeOf(
        d.struct({
          a: d.u32,
          b: d.size(8, d.u32),
          c: d.u32,
        }),
      ),
    ).toBe(16);

    expect(
      d.sizeOf(
        d.struct({
          a: d.u32,
          b: d.size(8, d.u32),
          c: d.size(16, d.u32),
        }),
      ),
    ).toBe(28);

    // nested
    const NestedStruct = d.struct({
      a: d.u32,
      b: d.struct({
        c: d.size(20, d.f32),
      }),
    });
    expect(d.sizeOf(NestedStruct)).toBe(24);

    // taking alignment into account
    const AlignedStruct = d.struct({
      a: d.struct({
        c: d.size(17, d.f32),
      }),
      b: d.u32,
    });
    expect(d.sizeOf(AlignedStruct)).toBe(24);
  });

  it('throws for invalid size values', () => {
    expect(() => d.size(3, d.u32)).toThrow();
    d.size(4, d.u32);

    expect(() => d.size(11, d.vec3f)).toThrow();
    d.size(12, d.vec3f);

    expect(() => d.size(-2, d.u32)).toThrow();
  });

  it('changes size of loose array element', () => {
    const s1 = d.disarrayOf(d.size(11, d.u32), 10);

    expect(d.sizeOf(s1)).toBe(110);
    expectTypeOf(s1).toEqualTypeOf<d.Disarray<d.Decorated<d.U32, [d.Size<11>]>>>();
  });

  it('changes size of loose struct member of type loose array', () => {
    const s1 = d.unstruct({
      a: d.u32, // 4
      b: d.size(20, d.disarrayOf(d.u32, 4)), // 20
      c: d.u32, // 4
    });

    expect(d.sizeOf(s1)).toBe(28);
    expectTypeOf(s1).toEqualTypeOf<
      d.Unstruct<{
        a: d.U32;
        b: d.LooseDecorated<d.Disarray<d.U32>, [d.Size<20>]>;
        c: d.U32;
      }>
    >();
  });

  it('rejects @size on a runtime-sized array', () => {
    expect(() => d.size(16, d.arrayOf(d.u32, 0))).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot apply @size to a runtime sized schemas.]`,
    );
  });

  it('rejects @size on a runtime-sized struct', () => {
    expect(() =>
      d.size(16, d.struct({ a: d.u32, b: d.arrayOf(d.u32, 0) })),
    ).toThrowErrorMatchingInlineSnapshot(`[Error: Cannot apply @size to a runtime sized schemas.]`);
  });

  it('rejects @size on a decorated runtime-sized array', () => {
    expect(() => d.size(16, d.align(16, d.arrayOf(d.u32, 0)))).toThrow(
      'Cannot apply @size to a runtime sized schemas.',
    );
  });

  it('rejects @size on a decorated runtime-sized struct', () => {
    expect(() =>
      d.size(16, d.align(16, d.struct({ a: d.u32, b: d.arrayOf(d.u32, 0) }))),
    ).toThrowErrorMatchingInlineSnapshot(`[Error: Cannot apply @size to a runtime sized schemas.]`);
  });

  it('rejects @size on a runtime-sized unstruct', () => {
    expect(() =>
      d.size(16, d.unstruct({ a: d.u32, b: d.arrayOf(d.u32, 0) })),
    ).toThrowErrorMatchingInlineSnapshot(`[Error: Cannot apply @size to a runtime sized schemas.]`);
  });

  it('rejects @size on a decorated runtime-sized unstruct', () => {
    expect(() =>
      d.size(16, d.align(16, d.unstruct({ a: d.u32, b: d.align(16, d.arrayOf(d.u32, 0)) }))),
    ).toThrow('Cannot apply @size to a runtime sized schemas.');
  });

  it('allows @size on disarrays and unstructs', () => {
    const Schema = d.unstruct({
      a: d.size(16, d.disarrayOf(d.u32, 2)),
      b: d.size(8, d.unstruct({ x: d.u32 })),
      c: d.u32,
    });

    expect(d.sizeOf(Schema)).toBe(28);
  });

  it('allows @size on empty disarrays and unstructs', () => {
    const EmptyDisarray = d.size(16, d.disarrayOf(d.u32, 0));
    const Unstruct = d.size(16, d.unstruct({ a: d.u32, b: d.disarrayOf(d.u32, 0) }));

    expect(d.sizeOf(EmptyDisarray)).toBe(16);
    expect(d.sizeOf(Unstruct)).toBe(16);
  });
});
