import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';
import { d, tgpu, unstable_linker } from 'typegpu';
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

it('R01 a raw statement can be the only write to a local and read a parameter', () => {
  const update = tgpu['~unstable'].rawCodeSnippet('acc += x', d.Void);
  const f = tgpu.fn(
    [d.f32],
    d.f32,
  )((x) => {
    'use gpu';
    let acc = d.f32(1);
    update.$;
    return acc;
  });
  const code = tgpu.resolve([f]);
  expect(code).toContain('acc += x;');
  expectValidWgsl(code);
});

it('R01 a raw function binds a pasted snippet to its own parameter', () => {
  const twice = tgpu['~unstable'].rawCodeSnippet('x * 2.0', d.f32);
  const f = tgpu.fn([d.f32], d.f32)('(x: f32) -> f32 { return twice; }').$uses({ twice });
  const code = tgpu.resolve([f]);
  expect(code).toContain('return x * 2.0;');
  expectValidWgsl(code);
});

it('R01 a cached snippet binds separately in each function and reserves an unmatched name', () => {
  const read = tgpu['~unstable'].rawCodeSnippet('x', d.f32);
  const local = tgpu.fn(
    [d.f32],
    d.f32,
  )((x) => {
    'use gpu';
    return read.$;
  });
  const external = tgpu.fn(
    [],
    d.f32,
  )(() => {
    'use gpu';
    return read.$;
  });
  const generated = tgpu.privateVar(d.f32).$name('x');
  for (const roots of [
    [local, external, generated],
    [external, local, generated],
  ]) {
    const code = tgpu.resolve(roots);
    expect(code).toContain('var<private> x_1: f32;');
    expect(code).toContain('fn local(x: f32)');
    expect(code.match(/return x;/g)).toHaveLength(2);
    expectValidWgsl('const x = 1f;\n' + code);
  }

  // A name handed out earlier is a dependency of only the unbound occurrence.
  const linker = unstable_linker();
  const prior = linker.describe([generated]).entry;
  linker.describe([local, external]);
  expect(linker.rootsOf(local)[0]?.deps).toHaveLength(0);
  expect(linker.rootsOf(external)[0]?.deps).toEqual([prior]);
  expectValidWgsl(linker.output([local, external]).code);
});

it('R01 a raw reference follows a local renamed to avoid a referenced global', () => {
  const global = tgpu.privateVar(d.f32).$name('acc');
  const read = tgpu['~unstable'].rawCodeSnippet('acc * 2.0', d.f32);
  const f = tgpu.fn(
    [d.f32],
    d.f32,
  )((x) => {
    'use gpu';
    const acc = x + global.$;
    return read.$;
  });
  const code = tgpu.resolve([f]);
  expect(code).toContain('let acc_1 = x + acc;');
  expect(code).toContain('acc_1 * 2.0');
  expectValidWgsl(code);
});

it('R01 a shared snippet sees the nearest binding at each occurrence', () => {
  const read = tgpu['~unstable'].rawCodeSnippet('x', d.f32);
  const f = tgpu.fn(
    [d.f32],
    d.f32,
  )((x) => {
    'use gpu';
    if (x > 0) {
      const x = read.$ + 1;
      return read.$;
    }
    return read.$;
  });
  const code = tgpu.resolve([f]);
  expect(code).toContain('let x_1 = (x) + 1f;');
  expect(code).toContain('return x_1;');
  expect(code).toContain('return x;');
  expectValidWgsl(code);
});
