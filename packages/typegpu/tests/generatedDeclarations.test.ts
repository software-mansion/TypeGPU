import { expect, it } from 'vitest';
import { d, std, tgpu } from 'typegpu';

// Checking a runtime length leaves an unused storage binding.
it.fails('omits storage used only by a folded runtime array length check', () => {
  const layout = tgpu.bindGroupLayout({ items: { storage: d.arrayOf(d.u32) } });
  const f = () => {
    'use gpu';
    return std.isKnownAtComptime(layout.$.items.length) ? 7 : -7;
  };
  expect(tgpu.resolve([f])).toBe('fn f() -> i32 {\n  return -7;\n}');
});

// The type check leaves the constructor’s struct in the output.
it.fails('omits a struct used only by a folded type check', () => {
  const Schema = d.struct({ prop: d.u32 });
  const fn = () => {
    'use gpu';
    return std.typeOf(Schema()) === Schema;
  };
  expect(tgpu.resolve([fn])).toBe('fn fn_1() -> bool {\n  return true;\n}');
});

// Dependencies follow the source ternary, with the true branch first.
it.fails('declares select dependencies in WGSL argument order', () => {
  const yes = tgpu.const(d.arrayOf(d.u32, 2), [10, 20]);
  const no = tgpu.const(d.arrayOf(d.u32, 3), [30, 40, 50]);
  const pick = tgpu.fn([d.bool, d.u32], d.u32)((cond, i) => (cond ? yes.$[i]! : no.$[i]!));
  const code = tgpu.resolve([pick]);
  expect(code).toContain('return select(no[i], yes[i], cond);');
  expect(code).toMatch(/const no: [^]*const yes: /);
});

// Both the discard builtin and its enclosing statement add a semicolon.
it.fails('terminates discard with a single semicolon', () => {
  const fragment = tgpu.fragmentFn({ out: d.vec4f })(() => {
    'use gpu';
    std.discard();
    return d.vec4f();
  });
  expect(tgpu.resolve([fragment])).toMatch(/\bdiscard;\s/);
});
