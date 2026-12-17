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
  expectValidWgsl(tgpu.resolve([f]));
});

it('R02 a raw header that disagrees with the shell names the texture type in the error', () => {
  const f = tgpu.fn(
    [d.texture2d(d.f32)],
    d.vec4f,
  )('(t: texture_2d<i32>) -> vec4f { return vec4f(textureLoad(t, vec2i(0), 0)); }');
  expect(() => tgpu.resolve([f])).toThrow(/JS type "texture_2d<f32>"/);
});

it('R02 spells storage and depth textures in raw header errors', () => {
  const storage = tgpu.fn([d.textureStorage2d('rgba8unorm', 'read-write')])(
    '(t: texture_storage_2d<rgba8unorm, write>) {}',
  );
  expect(() => tgpu.resolve([storage])).toThrow(
    'JS type "texture_storage_2d<rgba8unorm,read_write>"',
  );
  const depth = tgpu.fn([d.textureDepth2d()])('(t: texture_depth_cube) {}');
  expect(() => tgpu.resolve([depth])).toThrow('JS type "texture_depth_2d"');
});
