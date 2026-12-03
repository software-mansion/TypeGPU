import { defineConfig } from 'vitest/config';

// Runs the editor type check (`pnpm test:editor-types`). It's kept out of the regular unit tests,
// because it needs the generated `.tsnotover.ts` files and has its own step in CI.
export default defineConfig({
  test: {
    name: 'editor-types',
    include: ['tests/editor-types/**/*.check.ts'],
    environment: 'node',
    // Type-checking all examples takes a while
    testTimeout: 120_000,
  },
});
