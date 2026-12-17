import { test } from 'typegpu-testing-utility';
import { expect, vi } from 'vitest';

import { extractSnippetFromFn } from '../utils/parseResolved.ts';
import { tgpu, d } from 'typegpu';
import * as ir from '../../src/wgsir/index.ts';

/** The returned literal's value, its type node and its origin */
function expectSnippetOf(cb: () => unknown) {
  const { value, dataType, origin } = extractSnippetFromFn(cb);
  expect(value[0]).toBe(ir.literalKind);
  return expect([value[2], dataType, origin]);
}

test('multiplying i32 with a float literal should implicitly convert to an f32', () => {
  using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

  function main() {
    'use gpu';
    const a = d.i32(1) * 0.001;
    const int = d.i32(1);
    return int * 0.001;
  }

  expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
    "fn main() -> f32 {
      const a = 1e-3f;
      const int = 1i;
      return f32(int) * 1e-3f;
    }"
  `);

  expectSnippetOf(() => {
    'use gpu';
    return d.i32(1) * 0.001;
  }).toStrictEqual([0.001, ir.f32, 'constant']);

  expect(consoleWarnSpy.mock.calls).toMatchInlineSnapshot(`
    [
      [
        "⚠️ [implicit-conversion] ",
        "Implicit conversions from [
      d.i32(1): i32
    ] to f32 are supported, but not recommended.
    Consider using explicit conversions instead.",
      ],
      [
        "⚠️ [implicit-conversion] ",
        "Implicit conversions from [
      int: i32
    ] to f32 are supported, but not recommended.
    Consider using explicit conversions instead.",
      ],
      [
        "⚠️ [implicit-conversion] ",
        "Implicit conversions from [
      d.i32(1): i32
    ] to f32 are supported, but not recommended.
    Consider using explicit conversions instead.",
      ],
    ]
  `);
});

test('multiplying u32 with a float literal should implicitly convert to an f32', () => {
  using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

  function main() {
    'use gpu';
    const a = d.u32(10) * 0.001;
    const int = d.u32(100);
    return int * 0.001;
  }

  expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
    "fn main() -> f32 {
      const a = 0.010000000474974513f;
      const int = 100u;
      return f32(int) * 1e-3f;
    }"
  `);

  expectSnippetOf(() => {
    'use gpu';
    return d.u32(1) * 0.001;
  }).toStrictEqual([0.001, ir.f32, 'constant']);

  expect(consoleWarnSpy.mock.calls).toMatchInlineSnapshot(`
    [
      [
        "⚠️ [implicit-conversion] ",
        "Implicit conversions from [
      d.u32(10): u32
    ] to f32 are supported, but not recommended.
    Consider using explicit conversions instead.",
      ],
      [
        "⚠️ [implicit-conversion] ",
        "Implicit conversions from [
      int: u32
    ] to f32 are supported, but not recommended.
    Consider using explicit conversions instead.",
      ],
      [
        "⚠️ [implicit-conversion] ",
        "Implicit conversions from [
      d.u32(1): u32
    ] to f32 are supported, but not recommended.
    Consider using explicit conversions instead.",
      ],
    ]
  `);
});

test('multiplying u32 with an i32 should implicitly convert to an i32', () => {
  using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

  function main() {
    'use gpu';
    const uint = d.u32(5);
    const int = d.i32(3);
    return uint * int;
  }

  expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
    "fn main() -> i32 {
      const uint = 5u;
      const int = 3i;
      return i32(uint) * int;
    }"
  `);

  expect(consoleWarnSpy.mock.calls).toMatchInlineSnapshot(`
    [
      [
        "⚠️ [implicit-conversion] ",
        "Implicit conversions from [
      uint: u32
    ] to i32 are supported, but not recommended.
    Consider using explicit conversions instead.",
      ],
    ]
  `);
});
