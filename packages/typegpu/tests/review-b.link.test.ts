/**
 * Review B of the linker on the string generator. Every test here fails on purpose: each one
 * states a defect found by the review (see the v2 review-b report).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';
import { d, tgpu, unstable_linker } from 'typegpu';
import { it } from 'typegpu-testing-utility';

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

it('a failed request leaves its root in the log generator, so the next root is rejected', ({
  root,
  device,
}) => {
  const other = tgpu.initFromDevice({ device });
  const first = root.createUniform(d.u32);
  const second = other.createUniform(d.u32);
  const boom = tgpu.comptime((): number => {
    throw new Error('boom');
  });
  const broken = tgpu.fn(
    [],
    d.u32,
  )(() => {
    'use gpu';
    return first.$ + boom();
  });
  const linker = unstable_linker();
  expect(() => linker.describe([first, broken])).toThrow(/boom/);
  // Nothing was committed, and nothing of the first root is left
  expect(linker.records).toHaveLength(0);

  const logging = tgpu.fn(
    [],
    d.u32,
  )(() => {
    'use gpu';
    console.log(d.u32(2));
    return second.$;
  });
  // Throws 'Found resources originating from different roots in a single resolve (root 1:
  // second; root 2: indexBuffer, dataBuffer)': the log buffers belong to the failed request's root
  expect(() => linker.describe([second, logging])).not.toThrow();
});

it('puts the directives of one template into every output (two diagnostics make all invalid)', () => {
  const helper = tgpu.fn([], d.f32)(() => 1);
  const linker = unstable_linker();
  const one = linker.describe([], {
    template: 'diagnostic(off, derivative_uniformity);\nfn one() -> f32 { return helper(); }',
    externals: { helper },
  });
  linker.describe([], {
    template: 'diagnostic(error, derivative_uniformity);\nfn two() -> f32 { return helper(); }',
    externals: { helper },
  });
  // Each module is valid alone, but the output of `one` starts with the other template's
  // directive too, and Naga rejects the pair as conflicting rules
  expectValidWgsl(`${linker.output(one.roots).code}\n${one.tail}`);
});

it('adds the directives of a template to the header again on every describe', () => {
  const helper = tgpu.fn([], d.f32)(() => 1);
  const linker = unstable_linker();
  for (let i = 0; i < 3; i++) {
    linker.describe([], {
      template: 'requires packed_4x8_integer_dot_product;\nhelper',
      externals: { helper },
    });
  }
  expect(linker.header).toBe('requires packed_4x8_integer_dot_product;\n');
});

it('reads private-use characters in user WGSL as its own tokens', () => {
  const raw = tgpu.fn([], d.f32)`() -> f32 { /* \uE00099\uE001 */ return 1.0; }`.$name('raw');
  const linker = unstable_linker();
  // Throws "Cannot read properties of undefined (reading 'kind')": there is no token 99. A
  // smaller index turns the comment into a name, and pulls that declaration and its layouts
  // into the output.
  expect(() => linker.describe([raw])).not.toThrow();
  expect(linker.output([raw]).code).toBe(tgpu.resolve([raw]));
});

it('says a reserved name was given to another declaration when a template declares it', () => {
  const linker = unstable_linker({ reservedNames: ['host'] });
  // Throws "The template declares 'host', which this linker already gave to another declaration."
  expect(() => linker.describe([], { template: 'fn host() {}', externals: {} })).toThrow(
    /reserved/,
  );
});
