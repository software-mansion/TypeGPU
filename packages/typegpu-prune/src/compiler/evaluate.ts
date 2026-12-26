/**
 * The build-time evaluator: bundles a `precompile()` arrow together with the serializer
 * for Node (applying unplugin-typegpu), runs it, and returns the generated code.
 */

import { build, type Plugin } from 'esbuild';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createTypegpuTransform } from 'unplugin-typegpu';
import typegpuPlugin from 'unplugin-typegpu/esbuild';
import { markRuntimeFunctions, mayHaveRuntimeFunctions, usesTypegpu } from './markRuntime.ts';
import type { SerializeResult } from './serialize.ts';
import type { Options as TypegpuOptions } from 'unplugin-typegpu';

let lastTurn: Promise<unknown> = Promise.resolve();

/**
 * Runs one function at a time. Bundlers transform many modules at once, but evaluating an arrow
 * replaces globals (`navigator`, `Date`, what `runtime.init()` adds to), which can't overlap.
 */
export function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const turn = lastTurn.then(run);
  lastTurn = turn.catch(() => {});
  return turn;
}

function serializerPath(): string {
  // Source in the monorepo, compiled output once published
  const candidates = ['./serialize.ts', './serialize.js', './serialize.mjs'].map((file) =>
    fileURLToPath(new URL(file, import.meta.url)),
  );
  const found = candidates.find((file) => existsSync(file));
  if (!found) {
    throw new Error('[@typegpu/prune] Could not find the build-time serializer.');
  }
  return found;
}

/** Resolves imports of the virtual arrow module, and every `typegpu` import, as if they came from the user's file */
function resolveFromUserFile(arrowFile: string, userDir: string): Plugin {
  return {
    name: 'typegpu-prune:resolve',
    setup(ctx) {
      ctx.onResolve({ filter: /.*/ }, async (args) => {
        const fromArrow = args.importer === arrowFile;
        const isTypegpu = /^typegpu(\/.*)?$/.test(args.path);
        if ((!fromArrow && !isTypegpu) || args.pluginData?.prune) {
          return undefined;
        }
        const result = await ctx.resolve(args.path, {
          kind: args.kind,
          resolveDir: userDir,
          pluginData: { prune: true },
        });
        if (result.errors.length > 0) {
          return { errors: result.errors };
        }
        return { path: result.path, external: result.external, namespace: result.namespace };
      });
    },
  };
}

const packages = new Map<string, Promise<boolean>>();
/**
 * Whether a file belongs to a library made for TypeGPU, by its `peerDependencies`. What it does with
 * GPU objects can be in any of its files, also in those that import TypeGPU just for types
 */
function isOfTypegpuLibrary(path: string): Promise<boolean> {
  const dir = dirname(path);
  const known = packages.get(dir);
  if (known) {
    return known;
  }
  const result = readFile(join(dir, 'package.json'), 'utf8').then(
    (text) => {
      const { name, peerDependencies = {} } = JSON.parse(text) as {
        name?: string;
        peerDependencies?: object;
      };
      // What runs this doesn't have to
      return name !== '@typegpu/prune' && 'typegpu' in peerDependencies;
    },
    () => dirname(dir) !== dir && isOfTypegpuLibrary(dir),
  );
  packages.set(dir, result);
  return result;
}

export interface RuntimeFunctionsOptions {
  typegpu?: TypegpuOptions | undefined;
  /**
   * Modules without `runtime()` whose functions get an IR too, by their path. Runtime functions
   * bring what they use from these along, instead of leaving it an import. Hosts that aren't JS
   * have no other way to call it.
   */
  include?: ((path: string) => boolean) | undefined;
}

/** Instruments modules with `runtime()` functions. Takes over from unplugin-typegpu in those, so it runs that too */
export function runtimeFunctions({
  typegpu: typegpuOptions,
  include,
}: RuntimeFunctionsOptions = {}): Plugin {
  const transform = createTypegpuTransform(typegpuOptions);
  const usage = new Map<string, Promise<boolean>>();
  return {
    name: 'typegpu-prune:runtime-functions',
    setup(ctx) {
      ctx.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, async (args) => {
        const code = await readFile(args.path, 'utf8');
        const library = await isOfTypegpuLibrary(args.path);
        const always = library || (include?.(args.path) ?? false);
        if (!always && !mayHaveRuntimeFunctions(code)) {
          return undefined;
        }
        const marked = await markRuntimeFunctions(code, args.path, {
          always,
          library,
          usesTypegpu(path) {
            const known =
              usage.get(path) ??
              readFile(path, 'utf8').then(
                async (text) => usesTypegpu(text) || (await isOfTypegpuLibrary(path)),
                () => false,
              );
            usage.set(path, known);
            return known;
          },
          async resolve(source) {
            if (/^typegpu(\/.*)?$/.test(source)) {
              return undefined;
            }
            const result = await ctx.resolve(source, {
              kind: 'import-statement',
              importer: args.path,
              resolveDir: dirname(args.path),
            });
            return result.errors.length > 0 || result.external ? undefined : result.path;
          },
        });
        if (!marked) {
          return undefined;
        }
        const extension = extname(args.path).replace(/^\.[cm]?/, '');
        return {
          contents: transform(marked.code, args.path)?.code ?? marked.code,
          loader: extension as 'js' | 'jsx' | 'ts' | 'tsx',
          resolveDir: dirname(args.path),
        };
      });
    },
  };
}

export interface EvaluateOptions {
  /** Absolute path of the file the call is in */
  filename: string;
  /** Source of the virtual module: imports, copied constants, `export default <arrow>` and `export const options` */
  moduleSource: string;
  /** Options for unplugin-typegpu, applied to everything the arrow imports */
  typegpuOptions?: TypegpuOptions | undefined;
  /** Names in scope where the call is, which its code can't expect to be globals */
  reserved?: string[] | undefined;
}

export interface EvaluateResult extends SerializeResult {
  /** Absolute paths of the files the result was made from, other than the one with the call */
  dependencies: string[];
}

export async function evaluatePrecompile(options: EvaluateOptions): Promise<EvaluateResult> {
  const hash = createHash('sha256')
    .update(options.filename)
    .update(options.moduleSource)
    .digest('hex')
    .slice(0, 16);
  const requestedDir = join(tmpdir(), 'typegpu-prune', `${hash}-${process.pid}-${Date.now()}`);
  await mkdir(requestedDir, { recursive: true });
  // esbuild reports importers by their real path (the temp dir is a symlink on macOS)
  const workDir = await realpath(requestedDir);

  const ext = /\.[cm]?tsx$|\.jsx$/.test(options.filename) ? 'tsx' : 'ts';
  const arrowFile = join(workDir, `arrow.${ext}`);
  const entryFile = join(workDir, 'entry.ts');
  const outFile = join(workDir, 'out.mjs');

  try {
    await writeFile(arrowFile, options.moduleSource);
    await writeFile(
      entryFile,
      `import { serializePrecompiled } from ${JSON.stringify(serializerPath())};
import fn, { options } from ${JSON.stringify(arrowFile)};
export default () => serializePrecompiled(fn, options, ${JSON.stringify({ reserved: options.reserved })});
`,
    );

    const { metafile } = await build({
      entryPoints: [entryFile],
      outfile: outFile,
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node20',
      sourcemap: 'inline',
      logLevel: 'silent',
      metafile: true,
      plugins: [
        resolveFromUserFile(arrowFile, dirname(options.filename)),
        runtimeFunctions({ typegpu: options.typegpuOptions }),
        typegpuPlugin(options.typegpuOptions ?? {}),
      ],
    });

    const result = await inTurn(async () => {
      // Every evaluation brings its own copy of TypeGPU, which would otherwise warn about duplicates
      const globals = globalThis as { __TYPEGPU_VERSION__?: unknown };
      const hostVersion = globals.__TYPEGPU_VERSION__;
      delete globals.__TYPEGPU_VERSION__;
      let mod: { default: () => Promise<SerializeResult> };
      try {
        mod = await import(`${pathToFileURL(outFile).href}?t=${Date.now()}`);
      } finally {
        if (hostVersion === undefined) {
          delete globals.__TYPEGPU_VERSION__;
        } else {
          globals.__TYPEGPU_VERSION__ = hostVersion;
        }
      }
      return mod.default();
    });
    const dependencies = Object.keys(metafile.inputs)
      .map((input) => resolve(input))
      .filter((input) => !input.startsWith(workDir) && !input.includes('/node_modules/'));
    return { ...result, dependencies };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
