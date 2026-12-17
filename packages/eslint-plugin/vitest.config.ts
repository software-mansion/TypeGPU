import { validateModuleSetup } from 'typegpu-testing-utility/config';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    setupFiles: [validateModuleSetup],
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
