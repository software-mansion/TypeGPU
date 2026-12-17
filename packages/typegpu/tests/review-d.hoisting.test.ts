import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';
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

const Pair = d.struct({ a: d.i32, b: d.i32 });
const state = tgpu.privateVar(d.i32);
const tick = () => {
  'use gpu';
  state.$ += 1;
  return state.$;
};

// D05. `Generator.after` captures the operands before a nested hoist into `let`s. Its pointer check
// only sees explicit pointer types; the atomic is still a reference here and becomes a pointer
// later, so the generator emits `let operand = c; atomicAdd(&operand, ...)`.
it('D05 an atomic operand before a reordered struct literal stays the atomic variable', () => {
  const counter = tgpu.workgroupVar(d.atomic(d.i32));
  const main = () => {
    'use gpu';
    return std.atomicAdd(counter.$, Pair({ b: tick(), a: tick() }).a);
  };
  expectValidWgsl(tgpu.resolve([main]));
});

// D06. A plain assignment to a member evaluates its right side once, right before the statement,
// so the struct literal's temporaries can go there. The contract rejects hoists only in loop
// tests and updates, short-circuit operands, ternary arms and unsafe address evaluations.
it('D06 a reordered struct literal on the right of a member assignment resolves', () => {
  const main = () => {
    'use gpu';
    const p = Pair();
    p.a = Pair({ b: tick(), a: tick() }).b;
    return p.a;
  };
  expect(() => tgpu.resolve([main])).not.toThrow();
});

// D07. A `d.ref` local is passed as `&local`, a pointer WGSL can hold in a `let`. The old generator
// resolved this call (with a reordering warning); now it throws.
it('D07 a d.ref argument before a reordered struct literal resolves', () => {
  const bump = (p: d.ref<number>, n: number) => {
    'use gpu';
    p.$ += n;
  };
  const main = () => {
    'use gpu';
    const local = d.ref(0);
    bump(local, Pair({ b: tick(), a: tick() }).a);
    return local.$;
  };
  expect(() => tgpu.resolve([main])).not.toThrow();
});
