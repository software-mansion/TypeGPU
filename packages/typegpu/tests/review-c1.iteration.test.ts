import { expect } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';

const Cells = d.arrayOf(d.i32, 2);
const total = tgpu.privateVar(d.i32);

it('F17 unrolls all elements of a zero-initialized array', () => {
  const main = () => {
    'use gpu';
    for (const _x of tgpu.unroll(Cells())) {
      total.$ += 1;
    }
  };
  expect(tgpu.resolve([main]).match(/total \+=/g) ?? []).toHaveLength(2);
});

it('F18 snapshots scalars in an unrolled array literal before the first iteration', () => {
  const main = () => {
    'use gpu';
    let a = 1;
    for (const x of tgpu.unroll([a, a])) {
      a += 1;
      total.$ += x;
    }
  };
  expect(tgpu.resolve([main])).not.toMatch(/total \+= a;/);
});

it('F19 reads an unrolled array element before the body changes it', () => {
  const main = () => {
    'use gpu';
    const a = Cells();
    for (const x of tgpu.unroll(a)) {
      a[0] = 1;
      total.$ += x;
    }
  };
  expect(tgpu.resolve([main])).not.toMatch(/a\[0i?\] = 1i?;[\s\S]*total \+= a\[0u?\]/);
});

it('F20 selects the iterable once even if the body changes the index', () => {
  const Table = d.arrayOf(Cells, 2);
  const main = () => {
    'use gpu';
    const rows = Table();
    rows[1]![1] = 9;
    let row = 0;
    for (const x of rows[row]!) {
      row = 1;
      total.$ += x;
    }
  };
  expect(tgpu.resolve([main])).not.toMatch(/for \([^}]*rows\[row\]/);
});

it('F21 accepts a switch-local break inside an unrolled loop', () => {
  const main = () => {
    'use gpu';
    for (const x of tgpu.unroll([1, 2])) {
      switch (total.$) {
        case 1:
          total.$ += x;
          break;
        default:
          total.$ -= x;
      }
    }
  };
  expect(tgpu.resolve([main]).match(/switch\b/g)).toHaveLength(2);
});

it('F22 unrolls an array reached through a pointer parameter', () => {
  const sum = tgpu.fn([d.ptrFn(Cells)])((a) => {
    'use gpu';
    for (const x of tgpu.unroll(a)) {
      total.$ += x;
    }
  });
  expect(tgpu.resolve([sum]).match(/total \+=/g) ?? []).toHaveLength(2);
});

it('F23 rejects an in-place non-scalar copy instead of unrolling writes into its source', () => {
  const source = tgpu.privateVar(d.vec2f);
  const main = () => {
    'use gpu';
    for (const v of tgpu.unroll([std.copy(source.$)])) {
      v.x = 2;
    }
  };
  expect(() => tgpu.resolve([main])).toThrow(/constructed in place/);
});

it('F24 checks side effects inside boxed unroll elements before duplicating them', () => {
  const values = tgpu.privateVar(d.arrayOf(d.vec2f, 4));
  const tick = () => {
    'use gpu';
    total.$ += 1;
    return total.$;
  };
  const main = () => {
    'use gpu';
    for (const v of tgpu.unroll([std.copy(values.$[tick()]!)])) {
      total.$ += d.i32(v.x + v.y);
    }
  };
  expect(() => tgpu.resolve([main])).toThrow(/side effects/);
});

it('F44 rejects a range whose final update would wrap and loop forever', () => {
  const main = () => {
    'use gpu';
    for (const _i of std.range(4294967294, 4294967295, 2)) {
      total.$ += 1;
    }
  };
  expect(() => tgpu.resolve([main])).toThrow(/range|overflow|wrap/i);
});
