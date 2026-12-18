import { describe, expect, it } from 'vitest';
import { inlineDev } from '../../inlineDev.ts';

const dev = '(process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test")';

describe('inlineDev', () => {
  it('spells DEV out where it is read and drops the import', () => {
    const code = [
      `import { DEV } from "../shared/env.js";`,
      `import { warn } from "./log.js";`,
      `if (DEV && size % 4) warn("unaligned");`,
      `export const check = DEV ? validate : undefined;`,
    ].join('\n');
    expect(inlineDev(code)).toBe(
      [
        `import { warn } from "./log.js";`,
        `if (${dev} && size % 4) warn("unaligned");`,
        `export const check = ${dev} ? validate : undefined;`,
      ].join('\n'),
    );
  });

  it('leaves property names and strings alone', () => {
    const code = [
      `import { DEV } from "./env.js";`,
      `const flags = { DEV: 1, mode: env.DEV, DEV };`,
      `log("DEV");`,
    ].join('\n');
    expect(inlineDev(code)).toBe(
      [`const flags = { DEV: 1, mode: env.DEV, DEV: ${dev} };`, `log("DEV");`].join('\n'),
    );
  });

  it('leaves a module alone that defines or re-exports DEV itself', () => {
    const env = `export const DEV = process.env.NODE_ENV === 'development';`;
    expect(inlineDev(env)).toBe(env);
    const barrel = `export { DEV } from "./shared/env.js";`;
    expect(inlineDev(barrel)).toBe(barrel);
    const mixed = `import { DEV, TEST } from "./shared/env.js";\nif (DEV || TEST) run();`;
    expect(inlineDev(mixed)).toBe(mixed);
  });
});
