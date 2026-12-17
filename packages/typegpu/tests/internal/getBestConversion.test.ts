import { describe, expect } from 'vitest';
import * as d from '../../src/wgsir/index.ts';
import { abstractFloat, abstractInt } from '../../src/wgsir/index.ts';
import { vecOf } from '../../src/wgsir/typeNodes.ts';
import {
  actionOf,
  bestConversion,
  pointerTo,
  ACTION_NONE,
  ACTION_CAST,
  ACTION_ABSTRACT_CAST,
  ACTION_DEREF,
} from '../../src/wgsir/typing.ts';
import { it } from 'typegpu-testing-utility';

describe('bestConversion', () => {
  const ptrF32 = pointerTo(d.f32, 'private', 'read_write');
  const vec2f = vecOf(2, d.f32);

  it('returns result for identical types', () => {
    const res = bestConversion([d.f32, d.f32]);
    expect(res?.targetType).toBe(d.f32);
    expect(res?.conversions.map(actionOf)).toEqual([ACTION_NONE, ACTION_NONE]);
    expect(res?.hasImplicitConversions).toBeFalsy();
  });

  it('handles abstract types automatically', () => {
    const resFloat = bestConversion([abstractFloat, d.f32]);
    expect(resFloat?.targetType).toBe(d.f32);
    expect(resFloat?.conversions.map(actionOf)).toEqual([ACTION_NONE, ACTION_NONE]);
    expect(resFloat?.hasImplicitConversions).toBeFalsy();

    const resInt = bestConversion([abstractInt, d.i32]);
    expect(resInt?.targetType).toBe(d.i32);
    expect(resInt?.conversions.map(actionOf)).toEqual([ACTION_ABSTRACT_CAST, ACTION_NONE]);
    expect(resInt?.hasImplicitConversions).toBeFalsy();

    const resMixed = bestConversion([abstractInt, d.f32]);
    expect(resMixed?.targetType).toBe(d.f32); // abstractInt -> f32 (rank 6)
    expect(resMixed?.conversions.map(actionOf)).toEqual([ACTION_NONE, ACTION_NONE]);
    expect(resMixed?.hasImplicitConversions).toBeFalsy();

    const resMixed2 = bestConversion([abstractInt, abstractFloat, d.f16]);
    expect(resMixed2?.targetType).toBe(d.f16); // abstractInt -> f16 (rank 7), abstractFloat -> f16 (rank 2)
    expect(resMixed2?.conversions.map(actionOf)).toEqual([ACTION_NONE, ACTION_NONE, ACTION_NONE]);
    expect(resMixed2?.hasImplicitConversions).toBeFalsy();
  });

  it('handles implicit casts', () => {
    const res = bestConversion([d.i32, d.f32]);
    expect(res?.targetType).toBe(d.f32);
    expect(res?.conversions.map(actionOf)).toEqual([ACTION_CAST, ACTION_NONE]);
    expect(res?.hasImplicitConversions).toBe(true);

    // Test case: [u32, f16, i32]
    // Potential targets (from input): u32, f16, i32
    // Preference: f32(0) > f16(1) > i32(2) > u32(3)
    //
    // Rank of a cast is `destPref < srcPref ? 10 : 20`, summed over all sources.
    // Equal sums are broken by the order of the candidates: the first one wins.
    //
    // Target f16 (pref 1):
    //   u32 (3) -> f16 (1): destPref < srcPref => rank 10
    //   f16 (1) -> f16 (1): rank 0
    //   i32 (2) -> f16 (1): destPref < srcPref => rank 10
    //   Total Rank = 10 + 0 + 10 = 20
    //
    // Target i32 (pref 2):
    //   u32 (3) -> i32 (2): destPref < srcPref => rank 10
    //   f16 (1) -> i32 (2): destPref >= srcPref => rank 20
    //   i32 (2) -> i32 (2): rank 0
    //   Total Rank = 10 + 20 + 0 = 30
    //
    // Target u32 (pref 3):
    //   u32 (3) -> u32 (3): rank 0
    //   f16 (1) -> u32 (3): destPref >= srcPref => rank 20
    //   i32 (2) -> u32 (3): destPref >= srcPref => rank 20
    //   Total Rank = 0 + 20 + 20 = 40
    //
    // Lowest rank is 20 for target f16.
    const res2Result = bestConversion([d.u32, d.f16, d.i32]);
    expect(res2Result?.targetType).toBe(d.f16);
    expect(res2Result?.conversions.map(actionOf)).toEqual([
      // Order corresponds to input [u32, f16, i32]
      ACTION_CAST, // u32 -> f16
      ACTION_NONE, // f16 -> f16
      ACTION_CAST, // i32 -> f16
    ]);
    expect(res2Result?.hasImplicitConversions).toBe(true);
  });

  it('handles pointer dereferencing', () => {
    const res = bestConversion([ptrF32, d.f32], undefined, 1);
    expect(res?.targetType).toBe(d.f32);
    expect(res?.conversions.map(actionOf)).toEqual([ACTION_DEREF, ACTION_NONE]);
    expect(res?.hasImplicitConversions).toBeFalsy();

    const res2 = bestConversion([ptrF32, d.i32, d.f32], undefined, 1); // Target f32: deref, cast, none
    expect(res2?.targetType).toBe(d.f32);
    expect(res2?.conversions.map(actionOf)).toEqual([
      ACTION_DEREF,
      ACTION_CAST, // Implicitly derefs then casts
      ACTION_NONE,
    ]);
    expect(res2?.hasImplicitConversions).toBe(true); // Because of the cast
  });

  it('returns undefined for incompatible types', () => {
    expect(bestConversion([d.f32, vec2f])).toBeUndefined();
    expect(bestConversion([[d.structKind, 'S', [['a', d.f32, []]]], d.f32])).toBeUndefined();
  });

  it('respects targetTypes restriction', () => {
    // abstractInt -> i32 (rank 3), u32 (rank 4), f32 (rank 6), f16 (rank 7)
    // i32 -> i32 (rank 0)
    // Common types without restriction: i32
    // Restrict to f32:
    const res = bestConversion([abstractInt, d.i32], [d.f32]);
    expect(res?.targetType).toBe(d.f32);
    expect(res?.conversions.map(actionOf)).toEqual([
      ACTION_NONE, // abstractInt -> f32 is auto
      ACTION_CAST, // i32 -> f32 is cast
    ]);
    expect(res?.hasImplicitConversions).toBe(true);

    // Restrict to incompatible type
    const resFail = bestConversion([abstractInt, d.i32], [vec2f]);
    expect(resFail).toBeUndefined();

    // Restrict to a type requiring implicit conversion for all
    const resImplicit = bestConversion([d.i32, d.u32], [d.f32]);
    expect(resImplicit?.targetType).toBe(d.f32);
    expect(resImplicit?.conversions.map(actionOf)).toEqual([ACTION_CAST, ACTION_CAST]);
    expect(resImplicit?.hasImplicitConversions).toBe(true);
  });

  it('can restrict abstractFloat to u32', () => {
    const res = bestConversion([abstractFloat], [d.u32]);
    expect(res).toBeDefined();
    expect(res?.targetType).toBe(d.u32);
    expect(res?.conversions.map(actionOf)).toEqual([ACTION_CAST]);
    expect(res?.hasImplicitConversions).toBe(true);
  });

  it('breaks ties by the order of targetTypes', () => {
    const cases: { sources: d.TypeNode[]; candidates: d.TypeNode[] }[] = [
      { sources: [d.f32], candidates: [d.i32, d.u32] },
      { sources: [d.f16], candidates: [d.i32, d.u32] },
      { sources: [d.bool], candidates: [d.i32, d.u32] },
      { sources: [d.u32, d.i32], candidates: [d.f32, d.f16] },
    ];

    for (const { sources, candidates } of cases) {
      expect(bestConversion(sources, candidates)?.targetType).toBe(candidates[0]);
      expect(bestConversion(sources, candidates.toReversed())?.targetType).toBe(candidates[1]);
    }
  });

  it('breaks ties by the order of sources when no targetTypes are given', () => {
    expect(bestConversion([d.i32, d.u32, d.u32])?.targetType).toBe(d.i32);
    expect(bestConversion([d.u32, d.u32, d.i32])?.targetType).toBe(d.u32);
  });

  it('handles void gracefully', () => {
    const resFail = bestConversion([d.f32, d.voidType]);
    expect(resFail).toBeUndefined();
  });

  it('handles void as target type gracefully', () => {
    const resFail = bestConversion([d.f32], [d.voidType]);
    expect(resFail).toBeUndefined();
  });
});
