/**
 * Review C2 of the generator on the IR: user WGSL. Every test here fails on purpose: each one
 * states a defect found by the review (see the v2 review-c2 report).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';
import { d, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';

function expectValidWgsl(code: string) {
  const dir = mkdtempSync(join(tmpdir(), 'review-c2-'));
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

it('R01 a raw snippet that spells a parameter of the calling function keeps referring to it', () => {
  const twice = tgpu['~unstable'].rawCodeSnippet('x * 2.0', d.f32, 'runtime');
  const f = tgpu.fn(
    [d.f32],
    d.f32,
  )((x) => {
    'use gpu';
    return twice.$ + x;
  });
  // Base: `fn f(x: f32) -> f32 { return (x * 2.0 + x); }`. Head reserves the snippet's free name
  // `x`, renames the parameter to `x_1` and leaves the pasted `x` unbound.
  expectValidWgsl(tgpu.resolve([f]));
});

it('R01 a raw snippet that spells a local of the calling function keeps referring to it', () => {
  const total = tgpu['~unstable'].rawCodeSnippet('acc', d.f32, 'runtime');
  const f = tgpu.fn(
    [],
    d.f32,
  )(() => {
    'use gpu';
    let acc = d.f32(1);
    acc += 2;
    return total.$;
  });
  // Head: `var acc_1 = 1f; acc_1 += 2f; return acc;`
  expectValidWgsl(tgpu.resolve([f]));
});

it('R02 a raw header that disagrees with the shell names the texture type in the error', () => {
  const f = tgpu.fn(
    [d.texture2d(d.f32)],
    d.vec4f,
  )('(t: texture_2d<i32>) -> vec4f { return vec4f(textureLoad(t, vec2i(0), 0)); }');
  // Base: 'JS type "texture_2d<f32>"'. Head: 'JS type "type#385"'.
  expect(() => tgpu.resolve([f])).toThrow(/JS type "texture_2d<f32>"/);
});
