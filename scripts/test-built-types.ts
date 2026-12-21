import { globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import ts from 'typescript';

// Workspace exports point to src. Use the published types for both the consumer
// and imports between packages (e.g. @typegpu/color importing typegpu/data).
const paths: Record<string, string[]> = {};
const consumers = new Map<string, string[]>();
for (const file of globSync('packages/*/package.json')) {
  const { name, scripts, exports, publishConfig } = JSON.parse(readFileSync(file, 'utf8'));
  if (!scripts?.build || !exports) continue;
  const entries = publishConfig?.exports ?? exports;

  const imports: string[] = [];
  const commonJS: string[] = [];
  for (const key of Object.keys(entries)) {
    if (key === './package.json') continue;

    const entry = entries[key];
    const types = entry.types ?? entry.import?.types;
    if (!types) throw new Error(`Missing types export for ${name} (${key})`);
    const pattern = resolve(dirname(file), types);
    const declarations = globSync(pattern);
    if (!declarations.length) throw new Error(`Missing declaration for ${name} (${pattern})`);

    for (const declaration of declarations) {
      // Expand wildcard exports like tinyest/* against the emitted files.
      const [prefix = '', suffix] = pattern.split('*');
      const match = suffix ? declaration.slice(prefix.length, -suffix.length) : '';
      const specifier = name + key.slice(1).replace('*', match);
      imports.push(`import type {} from '${specifier}';`);
      paths[specifier] = [declaration];
      if (entry.require?.types) {
        commonJS.push(resolve(dirname(file), entry.require.types.replace('*', match)));
      }
    }
  }

  const consumer = `dist/built-types/${name}.ts`;
  mkdirSync(dirname(consumer), { recursive: true });
  writeFileSync(consumer, imports.join('\n'));
  consumers.set(name, [consumer, ...commonJS]);
}

const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  types: [],
  strict: true,
  skipLibCheck: false,
  noEmit: true,
  paths,
};

// Only ignore diagnostics originating in these upstream declarations. An import
// error in one of our own .d.ts files must still fail the check.
const upstreamErrors: Record<string, string[]> = {
  // @types/three references @webgpu/types, which conflicts with TypeScript 6's DOM lib.
  '@typegpu/three': ['/node_modules/@webgpu/types/dist/index.d.ts', '/lib/lib.dom.d.ts'],
  // unplugin imports optional bundlers and Bun's globals.
  'unplugin-typegpu': [
    '/node_modules/unplugin/dist/index.d.mts',
    '/node_modules/bun-types/globals.d.ts',
    '/node_modules/bun-types/overrides.d.ts',
  ],
  // The workspace's tsover fork doesn't export typescript/lib/tsserverlibrary.
  'eslint-plugin-typegpu': [
    '/node_modules/@typescript-eslint/project-service/dist/createProjectService.d.ts',
  ],
};

// Separate programs prevent ambient types from one package masking errors in another.
const host = ts.createCompilerHost(options);
for (const [name, files] of consumers) {
  const program = ts.createProgram(files, options, host);
  const diagnostics = ts
    .getPreEmitDiagnostics(program)
    .filter(({ file }) => !upstreamErrors[name]?.some((path) => file?.fileName.endsWith(path)));
  if (diagnostics.length) {
    console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, host));
    process.exitCode = 1;
  } else {
    console.log(`Checked ${name}`);
  }
}
