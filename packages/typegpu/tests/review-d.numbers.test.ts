import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';
import { d, tgpu } from 'typegpu';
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
  expectValidWgsl(tgpu.resolve([dec]));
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
  expectValidWgsl(tgpu.resolve([positive]));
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
  expectValidWgsl(tgpu.resolve([wrap]));
});

// D03. The fold keeps the unrounded double of a promoted f32 literal (`foldOnCpu`), so the overflow
// to infinity is only seen by the WGSL printer, which throws a bare Error naming the IR kind of
// the function. A fold that yields Infinity directly gets the generator's Finite Math diagnostic.
it('D03 an f32 product that overflows at generation time is reported with the resolution trace', () => {
  const huge = tgpu.fn([], d.f32)(() => d.f32(3e38) * 10);
  expect(() => tgpu.resolve([huge])).toThrow(/Resolution of the following tree failed/);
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
