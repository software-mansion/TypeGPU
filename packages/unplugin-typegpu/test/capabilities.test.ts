import { describe, expect, it } from 'vitest';
import { babelTransform, rollupTransform } from './transform.ts';

// Mirrors what `typegpu/src/shared/capabilities.ts` looks like after being compiled by tsc
const capabilitiesModule = `\
const __TYPEGPU_CAPABILITY_codegen__ = true;
export { __TYPEGPU_CAPABILITY_codegen__ as codegen };
`;

describe('[BABEL] capabilities', () => {
  it('leaves capabilities enabled by default', () => {
    expect(babelTransform(capabilitiesModule)).toContain('__TYPEGPU_CAPABILITY_codegen__ = true');
  });

  it('leaves explicitly enabled capabilities alone', () => {
    expect(babelTransform(capabilitiesModule, { capabilities: { codegen: true } })).toContain(
      '__TYPEGPU_CAPABILITY_codegen__ = true',
    );
  });

  it('replaces disabled capabilities with `false`', () => {
    expect(babelTransform(capabilitiesModule, { capabilities: { codegen: false } }))
      .toMatchInlineSnapshot(`
        "const __TYPEGPU_CAPABILITY_codegen__ = false;
        export { __TYPEGPU_CAPABILITY_codegen__ as codegen };"
      `);
  });

  it('ignores constants that only look similar', () => {
    const code = `const TYPEGPU_CAPABILITY_codegen = true;\nconst __TYPEGPU_CAPABILITY_codegen__ = 'true';`;
    expect(babelTransform(code, { capabilities: { codegen: false } })).toBe(code);
  });
});

describe('[ROLLUP] capabilities', () => {
  it('replaces disabled capabilities with `false`', async () => {
    expect(await rollupTransform(capabilitiesModule, { capabilities: { codegen: false } }))
      .toMatchInlineSnapshot(`
        "const __TYPEGPU_CAPABILITY_codegen__ = false;

        export { __TYPEGPU_CAPABILITY_codegen__ as codegen };
        "
      `);
  });

  it('is not skipped by early pruning', async () => {
    expect(
      await rollupTransform(capabilitiesModule, {
        capabilities: { codegen: false },
        earlyPruning: true,
      }),
    ).toContain('__TYPEGPU_CAPABILITY_codegen__ = false');
  });
});

describe('capabilities option', () => {
  it('rejects unknown capabilities', () => {
    expect(() =>
      babelTransform(capabilitiesModule, { capabilities: { codeGen: false } as never }),
    ).toThrowErrorMatchingInlineSnapshot(
      `[Error: unknown file: Unknown capability 'codeGen'. Available capabilities: codegen, consoleLog, render, compute, textures.]`,
    );
  });
});
