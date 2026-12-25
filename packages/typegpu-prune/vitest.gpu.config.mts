import { typegpuBuiltAliases } from 'typegpu-testing-utility/config';
import { defineConfig } from 'vitest/config';

// Standalone config for tests that need a real WebGPU device (see `typegpu-testing-utility/gpu`).
// Not part of the root `projects`, so `pnpm test:unit` never picks these files up.
export default defineConfig({
  resolve: {
    alias: typegpuBuiltAliases(),
  },
  test: {
    include: ['test/**/*.gpu.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
