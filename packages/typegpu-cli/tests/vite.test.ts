import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setupVite } from '../src/steps/vite.ts';

// Injected by `tsdown.config.ts` at build time
vi.hoisted(() => vi.stubGlobal('__WORKSPACE_PACKAGE_VERSIONS__', {}));

const pkg = { name: 'my-app', devDependencies: { 'unplugin-typegpu': '^0.12.0' } };

describe('setupVite', () => {
  let cwd: string;
  let configPath: string;

  beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'typegpu-cli-'));
    configPath = path.join(cwd, 'vite.config.ts');
  });

  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it('adds the plugin to a config that does not use it', async () => {
    fs.writeFileSync(
      configPath,
      `\
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
});
`,
    );

    await setupVite(cwd, 'npm', pkg);

    expect(fs.readFileSync(configPath, 'utf-8')).toMatchInlineSnapshot(`
      "import typegpuPlugin from "unplugin-typegpu/vite";
      import { defineConfig } from 'vite';
      import react from '@vitejs/plugin-react';

      export default defineConfig({
        plugins: [react(), typegpuPlugin()],
      });"
    `);
  });

  it.each(['vite-bare', 'vite-complex', 'vite-react'])(
    'leaves the config of the %s template unchanged',
    async (template) => {
      const templateConfig = fs.readFileSync(
        path.join(import.meta.dirname, `../templates/template-${template}/vite.config.ts`),
        'utf-8',
      );
      fs.writeFileSync(configPath, templateConfig);

      await setupVite(cwd, 'npm', pkg);

      expect(fs.readFileSync(configPath, 'utf-8')).toBe(templateConfig);
    },
  );

  it('does not add the plugin again when run twice', async () => {
    fs.writeFileSync(configPath, 'export default { plugins: [] };\n');

    await setupVite(cwd, 'npm', pkg);
    const afterFirstRun = fs.readFileSync(configPath, 'utf-8');
    await setupVite(cwd, 'npm', pkg);

    expect(afterFirstRun).toContain('typegpuPlugin()');
    expect(fs.readFileSync(configPath, 'utf-8')).toBe(afterFirstRun);
  });
});
