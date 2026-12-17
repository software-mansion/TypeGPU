/**
 * Review B of the standard library as data. Every test here fails on purpose: each one states a
 * defect found by the review (see the v2 review-b report).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { d, std, tgpu } from 'typegpu';

function expectValidWgsl(code: string) {
  const dir = mkdtempSync(join(tmpdir(), 'review-b-'));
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

it('prints the extra arguments of a std call into the WGSL call, which base dropped', () => {
  const f = tgpu.fn(
    [d.f32, d.f32],
    d.f32,
  )((a, b) => {
    'use gpu';
    // @ts-expect-error -- one argument too many, as untyped JavaScript can write
    return std.sin(a, b);
  });
  let code: string;
  try {
    code = tgpu.resolve([f]);
  } catch {
    // Rejecting the call is a fix too
    return;
  }
  // Base printed `sin(a)`. Now `sin(a, b)`, with no error.
  expectValidWgsl(code);
});
