import { defineBuildConfig } from '@typegpu/tgpu-dev-cli/build';
import { cp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import typegpu from 'unplugin-typegpu/babel';
import pkg from './package.json' with { type: 'json' };

const root = import.meta.dirname;
const p = (path: string) => join(root, path);

/**
 * Source files that get passed through `unplugin-typegpu` before being shipped,
 * so that 'use gpu' functions carry their embedded metadata in the published package.
 * Globs are relative to the package root. Leave empty to skip the plugin entirely
 * (an empty `include` would make the plugin match every file).
 */
const typegpuPluginInclude: string[] = [];

const agentsMd = `# typegpu ${pkg.version}

This is the installed copy of TypeGPU. Prefer it over anything you remember about TypeGPU.

- Start with ./skills/typegpu/SKILL.md. It routes to ./skills/typegpu/references/.
- The exact API is in ./index.d.ts and the .d.ts files next to it. Most public functions
  have TSDoc with @example blocks.
- Docs: https://docs.swmansion.com/TypeGPU/
`;

async function finalizeDist() {
  await writeFile(p('dist/bin.mjs'), await readFile(p('bin.mjs')));
  await cp(p('skills'), p('dist/skills'), { recursive: true });

  const skillPath = p('dist/skills/typegpu/SKILL.md');
  const skill = await readFile(skillPath, 'utf8');
  const stampedSkill = skill
    .replace(
      '\n  library: typegpu\n',
      `\n  library: typegpu\n  library_version: '${pkg.version}'\n`,
    )
    .replace(
      /^This skill targets TypeGPU `[^`]+`\./m,
      `This copy of the skill ships with TypeGPU \`${pkg.version}\` and matches its API.`,
    );
  if (!stampedSkill.includes('library_version') || !stampedSkill.includes('ships with TypeGPU')) {
    throw new Error(`Could not stamp the version into ${skillPath}`);
  }
  await writeFile(skillPath, stampedSkill);

  await writeFile(p('dist/AGENTS.md'), agentsMd);
  await writeFile(p('dist/CLAUDE.md'), agentsMd);

  // Overriding the generated declaration file with a custom one, that
  // better complies with older TypeScript versions
  await rm(p('dist/index.d.ts'), { force: true });
  await writeFile(p('dist/index.d.ts'), await readFile(p('src/index.d.ts')));
}

export default defineBuildConfig({
  plugins: [typegpuPluginInclude.length > 0 && [typegpu, { include: typegpuPluginInclude }]],
  onDone: finalizeDist,
});
