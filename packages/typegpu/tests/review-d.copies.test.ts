import { expect } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';

// D08. The for-of lowering takes the address of an addressable iterable (F20) and drops the Copy
// marker of `std.copy(...)`, so writes to the loop element land in the original array. In
// JavaScript `std.copy` returns a new array and `arr` is never written. The old generator rejected
// this loop.
it('D08 writing the element of a for-of over std.copy of a private array leaves the array alone', () => {
  const arr = tgpu.privateVar(d.arrayOf(d.vec2f, 4));
  const main = () => {
    'use gpu';
    let s = d.f32(0);
    for (const e of std.copy(arr.$)) {
      e.x = 1;
      s += e.y;
    }
    return s + arr.$[0]!.x;
  };
  expect(tgpu.resolve([main])).not.toMatch(/&arr\[/);
});
