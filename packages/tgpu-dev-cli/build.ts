import { type PluginItem, type PluginObj, transformAsync, types as t } from '@babel/core';
import { existsSync } from 'node:fs';
import { glob, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import color from './colors.ts';

export interface BuildConfig {
  /**
   * Extra Babel plugins, run on the TypeScript source before types are stripped.
   * To pass files through `unplugin-typegpu`, add `[typegpu, { include: [...] }]`
   * (with `typegpu` imported from `unplugin-typegpu/babel`).
   */
  plugins?: (PluginItem | false | null | undefined)[];
  /** Runs once `dist/` has been written. */
  onDone?: () => void | Promise<void>;
}

/** Types a package's `build.config.ts`, which is optional. */
export function defineBuildConfig(config: BuildConfig): BuildConfig {
  return config;
}

// Resolved by path, as these don't ship type declarations
const resolvePath = (specifier: string) => fileURLToPath(import.meta.resolve(specifier));
const presetTypescript = resolvePath('@babel/preset-typescript');
const pluginReactJsx = resolvePath('@babel/plugin-transform-react-jsx');

const SRC_FILES = 'src/**/*.{ts,tsx,js}';
const isTestFile = (path: string) => /\.test\.tsx?$/.test(path);
const isDeclaration = (path: string) => path.endsWith('.d.ts');
const keptComment = /[@#]__(?:PURE|NO_SIDE_EFFECTS)__|@license|@preserve|^\s*!/;

/**
 * Inlines `import { version } from '<...>package.json'`, so that we don't ship JSON imports.
 * Throws on any other JSON import.
 */
function inlinePackageVersion(version: string): PluginObj {
  return {
    name: 'tgpu:inline-package-version',
    visitor: {
      ImportDeclaration(path) {
        const source = path.node.source.value;
        if (!source.endsWith('.json')) {
          return;
        }
        const [specifier, ...rest] = path.node.specifiers;
        if (
          source.endsWith('package.json') &&
          rest.length === 0 &&
          t.isImportSpecifier(specifier) &&
          t.isIdentifier(specifier.imported, { name: 'version' })
        ) {
          path.replaceWith(
            t.variableDeclaration('const', [
              t.variableDeclarator(t.identifier(specifier.local.name), t.stringLiteral(version)),
            ]),
          );
          return;
        }
        throw path.buildCodeFrameError(
          'Only `import { version } from "<...>package.json"` can be inlined',
        );
      },
    },
  };
}

function rewriteSpecifier(source: t.StringLiteral | null | undefined) {
  if (source?.value.startsWith('.')) {
    source.value = source.value.replace(/\.[cm]?tsx?$/, '.js');
  }
}

/**
 * Rewrites relative `.ts`/`.tsx` specifiers to `.js`, the same as tsc's
 * `rewriteRelativeImportExtensions`. Unlike the TypeScript preset's option,
 * it also applies to `.js` sources.
 */
function rewriteRelativeImportExtensions(): PluginObj {
  return {
    name: 'tgpu:rewrite-relative-import-extensions',
    visitor: {
      'ImportDeclaration|ExportNamedDeclaration|ExportAllDeclaration'(path) {
        rewriteSpecifier((path.node as t.ImportDeclaration | t.ExportNamedDeclaration).source);
      },
      Import(path) {
        const [arg] = (path.parent as t.CallExpression).arguments;
        if (t.isStringLiteral(arg)) {
          rewriteSpecifier(arg);
        }
      },
    },
  };
}

/** Transpiles each file in `src/` on its own into `dist/`, keeping the source structure 1:1. */
async function transpile(root: string, files: string[], config: BuildConfig, version: string) {
  const plugins = [
    inlinePackageVersion(version),
    rewriteRelativeImportExtensions(),
    ...(config.plugins ?? []).filter((p): p is PluginItem => !!p),
  ];

  await Promise.all(
    files.map(async (file) => {
      const filename = join(root, file);
      const result = await transformAsync(await readFile(filename, 'utf8'), {
        filename,
        cwd: root,
        babelrc: false,
        configFile: false,
        sourceType: 'module',
        // Docs live in the `.d.ts` files. Babel would also keep comments that belonged
        // to erased types, so we only keep the ones bundlers and minifiers act on.
        shouldPrintComment: (comment) => keptComment.test(comment),
        plugins,
        presets: [
          [
            presetTypescript,
            {
              allowDeclareFields: true,
              // Matches `verbatimModuleSyntax`: only `import type` gets erased
              onlyRemoveTypeImports: true,
            },
          ],
        ],
        // Same as `"jsx": "react-jsx"` in tsconfig
        overrides: [{ test: /\.tsx$/, plugins: [[pluginReactJsx, { runtime: 'automatic' }]] }],
      });
      if (!result?.code) {
        throw new Error(`Babel produced no output for ${file}`);
      }
      const outFile = join(root, 'dist', relative('src', file)).replace(/\.[jt]sx?$/, '.js');
      await mkdir(dirname(outFile), { recursive: true });
      await writeFile(outFile, `${result.code}\n`);
    }),
  );
}

/**
 * Emits `.d.ts` files with tsc. Type-checking is skipped (`noCheck`), as it takes most of
 * the build time and `pnpm test:types` already covers it.
 */
function emitDeclarations(root: string, files: string[]) {
  const configPath = join(root, 'tsconfig.json');
  const { config, error } = ts.readConfigFile(configPath, (path) => ts.sys.readFile(path));
  if (error) {
    throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'));
  }
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, root, undefined, configPath);

  const program = ts.createProgram({
    rootNames: files.map((file) => join(root, file)),
    options: {
      ...parsed.options,
      noEmit: false,
      declaration: true,
      emitDeclarationOnly: true,
      declarationMap: false,
      noCheck: true,
      rewriteRelativeImportExtensions: true,
      rootDir: join(root, 'src'),
      outDir: join(root, 'dist'),
    },
  });

  const { diagnostics } = program.emit();
  if (diagnostics.length > 0) {
    console.error(
      ts.formatDiagnosticsWithColorAndContext(diagnostics, {
        getCanonicalFileName: (f) => f,
        getCurrentDirectory: () => root,
        getNewLine: () => '\n',
      }),
    );
    throw new Error('Emitting declarations failed');
  }
}

function printBanner(packageName: string) {
  const label = ` Building ${packageName}... `;
  const bar = '━'.repeat(label.length);
  // Kept out of String.raw, as Bun prints non-ASCII characters in it as \u escapes
  const [top, middle, bottom] = [`┏${bar}┓`, `┃${label}┃`, `┗${bar}┛`];
  const m = color.Magenta;
  const r = color.Reset;

  console.log(String.raw`
${m}  /|
${m}  \|____
${m}  , ${'`'}\  \    ${r}${top}
${m} / ${'`'}\ \  \   ${r}${middle}
${m} \   ${'`'}\| /   ${r}${bottom}
${m}  \_____/${r}
`);
}

/**
 * Builds the package in the current directory: Babel transpiles every source file on its
 * own, and tsc emits the matching declarations. Reads an optional `build.config.ts`.
 */
async function build() {
  const root = process.cwd();
  const start = performance.now();

  const configPath = join(root, 'build.config.ts');
  const config: BuildConfig = existsSync(configPath) ? (await import(configPath)).default : {};
  const { name, version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as {
    name: string;
    version: string;
  };

  printBanner(name === 'typegpu' ? 'TypeGPU' : name);

  const files = (await Array.fromAsync(glob(SRC_FILES, { cwd: root }))).filter(
    (file) => !isTestFile(file),
  );

  await rm(join(root, 'dist'), { recursive: true, force: true });

  await transpile(
    root,
    files.filter((file) => !isDeclaration(file)),
    config,
    version,
  );
  emitDeclarations(root, files);
  await config.onDone?.();

  const seconds = ((performance.now() - start) / 1000).toFixed(2);
  console.log(`${color.Green}Built ${files.length} files in ${seconds}s${color.Reset}`);
}

export default build;
