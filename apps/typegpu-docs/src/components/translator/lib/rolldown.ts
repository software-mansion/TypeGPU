import type { InputOptions, OutputOptions, Plugin } from '@rolldown/browser';
import { join } from 'pathe';

export interface BundleResult {
  output: Record<string, string | Uint8Array<ArrayBuffer>>;
  warnings?: string[] | undefined;
}

export interface SourceFile {
  filename: string;
  code: string;
  isEntry?: boolean;
}

/**
 * File contents keyed by absolute path, e.g. `/index.ts` or `/node_modules/typegpu/src/index.js`.
 */
export type FileMap = Record<string, string>;

type PackageExports = string | null | { [key: string]: PackageExports };

const EXPORT_CONDITIONS = new Set(['browser', 'import', 'default']);

function pickExportTarget(entry: PackageExports | undefined): string | undefined {
  if (typeof entry === 'string') {
    return entry;
  }
  if (!entry) {
    return undefined;
  }
  // Like Node, use the first key (in object order) that is an active condition
  for (const [condition, value] of Object.entries(entry)) {
    if (EXPORT_CONDITIONS.has(condition)) {
      const target = pickExportTarget(value);
      if (target) {
        return target;
      }
    }
  }
  return undefined;
}

/**
 * Resolves a bare specifier like `typegpu/std` against `/node_modules/<package>/package.json`.
 * Supports `exports` without subpath patterns, falling back to `module`/`main`.
 */
function resolvePackageImport(files: FileMap, specifier: string): string | undefined {
  const segments = specifier.split('/');
  const nameLength = specifier.startsWith('@') ? 2 : 1;
  const packageDir = `/node_modules/${segments.slice(0, nameLength).join('/')}`;
  const subpath = ['.', ...segments.slice(nameLength)].join('/');

  const packageJson = files[`${packageDir}/package.json`];
  if (packageJson === undefined) {
    return undefined;
  }

  const { exports, module, main } = JSON.parse(packageJson) as {
    exports?: PackageExports;
    module?: string;
    main?: string;
  };

  let target: string | undefined;
  if (exports === undefined) {
    target = subpath === '.' ? (module ?? main ?? 'index.js') : subpath;
  } else if (
    typeof exports === 'object' &&
    exports !== null &&
    Object.keys(exports).some((key) => key.startsWith('.'))
  ) {
    target = pickExportTarget(exports[subpath]);
  } else if (subpath === '.') {
    // `"exports": "./index.js"` and `"exports": { "import": ... }` describe the package root
    target = pickExportTarget(exports);
  }

  return target === undefined ? undefined : join(packageDir, target);
}

/**
 * Strips types from TypeScript sources, so that plugins after it see plain JS, like they do in Vite.
 *
 * TODO: Temporary measure, remove once the `unplugin-typegpu` fix ships
 * (https://github.com/software-mansion/TypeGPU/pull/3496). Rolldown runs plugins before stripping
 * types, and `unplugin-typegpu` turns a `'use gpu'` function declaration into a `let` while leaving
 * its overload signatures behind, which then redeclare it (e.g. in `@typegpu/noise`).
 */
export function stripTypesPlugin(): Plugin {
  return {
    name: 'strip-types',
    transform: {
      filter: { id: /\.[cm]?tsx?$/ },
      async handler(code, id) {
        const { transformSync } = await import('@rolldown/browser/experimental');
        const result = transformSync(id, code, { sourcemap: true });
        if (result.errors.length > 0) {
          throw result.errors[0];
        }
        return { code: result.code, map: result.map };
      },
    },
  };
}

export async function bundle(
  files: FileMap,
  entries: string[],
  config: InputOptions & { output?: OutputOptions | undefined } = {},
): Promise<BundleResult> {
  const rolldown = await import('@rolldown/browser');

  const warnings: string[] = [];

  const inputOptions: InputOptions = {
    input: entries,
    cwd: '/',
    onLog(level, log, logger) {
      if (level === 'warn') {
        // oxlint-disable-next-line typescript/no-base-to-string
        warnings.push(String(log));
      } else {
        logger(level, log);
      }
    },
    ...config,
    plugins: [
      // Virtual file system plugin
      {
        name: 'virtual-fs',
        resolveId(source, importer) {
          if (source[0] === '.') {
            return join(importer || '/', '..', source);
          }
          if (source[0] === '/') {
            return source;
          }
          return resolvePackageImport(files, source);
        },
        load(id) {
          return files[id];
        },
      },
      ...(Array.isArray(config?.plugins) ? config.plugins : [config?.plugins].filter(Boolean)),
    ],
  };

  const outputOptions: OutputOptions = {
    format: 'esm',
    ...config?.output,
  };

  const bundle = await rolldown.rolldown(inputOptions);
  const result = await bundle.generate(outputOptions);

  const output = Object.fromEntries(
    result.output.map((chunk) =>
      chunk.type === 'chunk'
        ? [chunk.fileName, chunk.code]
        : [chunk.fileName, chunk.source.slice()],
    ),
  );

  return {
    output,
    warnings,
  };
}
