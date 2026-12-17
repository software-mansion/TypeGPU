import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';

function expectValidWgsl(code: string) {
  const dir = mkdtempSync(join(tmpdir(), 'review-d-'));
  try {
    const file = join(dir, 'shader.wgsl');
    writeFileSync(file, code);
    execFileSync('naga', [file], { stdio: 'pipe' });
  } catch (error) {
    const stderr = (error as { stderr?: Buffer }).stderr?.toString() ?? String(error);
    expect.fail(`Naga rejected:\n${code}\n\n${stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// D01. `convertNode` leaves a named abstract operand bare for WGSL to convert (ACTION_ABSTRACT_CAST
// on a non-literal), but WGSL only converts a value the concrete type can represent. The old
// generator computed `u32(i32(x) + a)`, which is valid and gives x - 1 as in JavaScript.
it('D01 a named negative constant added to a u32 gives valid WGSL', () => {
  const dec = tgpu.fn(
    [d.u32],
    d.u32,
  )((x) => {
    'use gpu';
    const a = -1;
    return x + a;
  });
  const code = tgpu.resolve([dec]);
  expectValidWgsl(code);
  expect(code).toContain('return u32(i32(x) + a);');
});

it('D01 a u32 compared with a named negative constant gives valid WGSL', () => {
  const positive = tgpu.fn(
    [d.u32],
    d.bool,
  )((x) => {
    'use gpu';
    const a = -1;
    return x > a;
  });
  const code = tgpu.resolve([positive]);
  expectValidWgsl(code);
  expect(code).toContain('return i32(x) > a;');
});

// D02. Same cause at a destination: a literal `-1` returned as u32 becomes `4294967295u` with a
// warning, a named one is printed bare. The old generator printed `u32(a)`, also invalid.
it('D02 a named negative constant returned as u32 gives valid WGSL like the literal does', () => {
  const wrap = tgpu.fn(
    [],
    d.u32,
  )(() => {
    'use gpu';
    const a = -1;
    return a;
  });
  using warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const code = tgpu.resolve([wrap]);
  expect(warn).toHaveBeenCalledWith(
    expect.stringContaining('implicit-conversion'),
    expect.stringContaining('from -1: abstractInt to u32 changes the value to 4294967295'),
  );
  expectValidWgsl(code);
  expect(code).toContain('return 4294967295u;');
});

// D03. The fold keeps the unrounded double of a promoted f32 literal (`foldOnCpu`), so the overflow
// to infinity is only seen by the WGSL printer, which throws a bare Error naming the IR kind of
// the function. A fold that yields Infinity directly gets the generator's Finite Math diagnostic.
it('D03 an f32 product that overflows at generation time is reported with the resolution trace', () => {
  const huge = tgpu.fn([], d.f32)(() => d.f32(3e38) * 10);
  expect(() => tgpu.resolve([huge])).toThrow(
    /Resolution of the following tree failed.*fn:huge: .*e\+39.*out of range for f32/s,
  );
});

// D04. `d.i32(1) / d.i32(0)` folds to an f32 Infinity, and the implicit conversion to the i32
// parameter turns it into 0 without a word. The old generator threw the Finite Math error, as an
// explicit `d.i32(...)` of the same value still does.
it('D04 an infinite folded quotient passed to an i32 parameter is rejected, not turned into 0', () => {
  const id = tgpu.fn([d.i32], d.i32)((x) => x);
  // oxlint-disable-next-line typegpu/no-integer-division -- the quotient is the point
  const main = tgpu.fn([], d.i32)(() => id(d.i32(1) / d.i32(0)));
  expect(() => tgpu.resolve([main])).toThrow(/Finite Math/);
});

it('D01 keeps signed operands in both orders, including constant expressions', () => {
  const ops = tgpu.fn(
    [d.u32],
    d.bool,
  )((x) => {
    'use gpu';
    const a = 1;
    const b = 4;
    const sum = x + -a;
    const diff = x + (a - b);
    const bits = x & ~a;
    const rem = x % (a - b);
    return -a < x;
  });
  const code = tgpu.resolve([ops]);
  expectValidWgsl(code);
  expect(code).toContain('i32(x) + -a');
  expect(code).toContain('i32(x) + (a - b)');
  expect(code).toContain('i32(x) & ~a');
  expect(code).toContain('i32(x) % (a - b)');
  expect(code).toContain('-a < i32(x)');
});

it('D01 chooses the signed common type for builtins, ternaries and inferred arrays', () => {
  const choose = tgpu.fn(
    [d.u32, d.bool],
    d.i32,
  )((x, flag) => {
    'use gpu';
    const a = -1;
    const largest = std.max(x, a);
    const selected = std.select(a, x, flag);
    const conditional = flag ? a : x;
    const values = [x, a];
    const picked = [a, x][1]!;
    return values[x]! + largest + selected + conditional + picked;
  });
  const code = tgpu.resolve([choose]);
  expectValidWgsl(code);
  expect(code).toContain('max(i32(x), a)');
  expect(code).toContain('select(a, i32(x), flag)');
  expect(code).toContain('select(i32(x), a, flag)');
  expect(code).toContain('array<i32, 2>(i32(x), a)');
  expect(code).toContain('picked = i32(x)');
});

it('D01 leaves representable names and expressions bare next to u32', () => {
  const fits = tgpu.fn(
    [d.u32],
    d.u32,
  )((x) => {
    'use gpu';
    const a = -1;
    const b = 2;
    const hi = 4294967295;
    return x + hi + (a + b) + -a;
  });
  const code = tgpu.resolve([fits]);
  expectValidWgsl(code);
  expect(code).toContain('return x + hi + (a + b) + -a;');
});

it('D02 wraps named integers in fields, arguments, assignments and components', () => {
  const RecordU = d.struct({ value: d.u32 });
  const id = tgpu.fn([d.u32], d.u32)((x) => x);
  const stores = tgpu.fn(
    [d.u32],
    d.vec2u,
  )((x) => {
    'use gpu';
    const a = -1;
    const record = RecordU({ value: a });
    let y = d.u32(0);
    y = a;
    y += a;
    const values = d.arrayOf(d.u32, 2)([x, a]);
    return d.vec2u(a, id(a) + y + record.value + values[x]!);
  });
  const code = tgpu.resolve([stores]);
  expectValidWgsl(code);
  expect(code).toContain('RecordU(4294967295u)');
  expect(code).toContain('y = 4294967295u');
  expect(code).toContain('y += 4294967295u');
  expect(code).toContain('array<u32, 2>(x, 4294967295u)');
  expect(code).toContain('vec2u(4294967295u, id(4294967295u)');
});

it('D02 wraps large signed destinations, explicit casts and default arguments', () => {
  const large = tgpu.fn(
    [],
    d.i32,
  )(() => {
    'use gpu';
    const n = 3e9;
    return n;
  });
  const withDefault = (x = -1) => {
    'use gpu';
    return d.u32(x);
  };
  const main = tgpu.fn([], d.u32)(() => withDefault());
  const code = tgpu.resolve([large, main]);
  expectValidWgsl(code);
  expect(code).toContain('return -1294967296i;');
  expect(code).toContain('return 4294967295u;');
});

it('D03 reports the overflowing value, precision and function before printing', () => {
  const scale = tgpu.fn([d.f32], d.f32)((x) => x * 1e39);
  const half = tgpu.fn([], d.f16)(() => d.f16(65504) * 2);
  const named = tgpu.fn(
    [d.f16],
    d.f16,
  )((x) => {
    'use gpu';
    const big = 65505;
    return x * big;
  });
  expect(() => tgpu.resolve([scale])).toThrow(/fn:scale: .*1e\+39.*out of range for f32/);
  expect(() => tgpu.resolve([half])).toThrow(/fn:half: .*131008.*out of range for f16/);
  expect(() => tgpu.resolve([named])).toThrow(/fn:named: .*65505.*out of range for f16/);
});

it('D04 rejects non-finite folds before implicit integer returns', () => {
  const quotient = tgpu.fn([], d.i32)(() => std.div(d.i32(1), d.i32(0)));
  const invalid = tgpu.fn([], d.u32)(() => std.div(0, 0));
  expect(() => tgpu.resolve([quotient])).toThrow(/fn:quotient.*Infinity.*Finite Math/s);
  expect(() => tgpu.resolve([invalid])).toThrow(/fn:invalid.*NaN.*Finite Math/s);
});

it('D01 checks nested abstract builtins before choosing a concrete peer', () => {
  const nested = tgpu.fn(
    [d.u32],
    d.bool,
  )((x) => {
    'use gpu';
    const a = -2;
    const b = -1;
    return x > std.max(a, b) && x > std.clamp(a, a, b) && x > std.abs(std.min(a, b));
  });
  const code = tgpu.resolve([nested]);
  expectValidWgsl(code);
  expect(code).toContain('i32(x) > max(a, b)');
  expect(code).toContain('i32(x) > clamp(a, a, b)');
  expect(code).toContain('x > abs(min(a, b))');
});

it('D02 checks a named operand when its literal peer selects i32', () => {
  const addOne = tgpu.fn(
    [],
    d.i32,
  )(() => {
    'use gpu';
    const n = 3e9;
    return n + 1;
  });
  const code = tgpu.resolve([addOne]);
  expectValidWgsl(code);
  expect(code).toContain('return -1294967296i + 1i;');
});
