import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import type {
  DeclarationRecord,
  unstable_link,
  unstable_linker,
  TgpuLinkOptions,
  TgpuLink,
} from 'typegpu';
import { expect } from 'vitest';
import type { RecordInfo } from './corpus.ts';

const root = resolve(import.meta.dirname, '../../..');
const tests = new Map<string, { index: number; links: number; shaders: string[] }>();

export function current() {
  const { testPath, currentTestName } = expect.getState();
  if (!testPath) throw new Error('Missing Vitest file');
  const file = relative(root, testPath);
  const test = currentTestName ?? '<module>';
  const key = JSON.stringify([file, test]);
  const state = tests.get(key) ?? { index: 0, links: 0, shaders: [] };
  tests.set(key, state);
  const out = process.env.SHADER_CORPUS;
  if (!out) throw new Error('Missing SHADER_CORPUS');
  return { file, test, state, path: join(out, file) };
}

export function record(
  kind: string,
  language: string,
  code: string,
  options: Record<string, unknown> = {},
  record?: RecordInfo,
) {
  const { file, test, state, path } = current();
  const index = state.index++;
  if (process.env.SHADER_CORPUS_CONTINUE === '1') state.shaders.push(code);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(
    path + '.jsonl',
    JSON.stringify({ file, test, index, kind, language, options, code, record }) + '\n',
  );
}

interface Target {
  languageKey?: string;
}

interface Options {
  names?: string;
  unstable_target?: Target;
  target?: Target;
  unstable_shaderGenerator?: Target;
  unstable_minify?: boolean;
  enableExtensions?: string[];
  config?: unknown;
}

export function wrapResolve(resolve: (...args: unknown[]) => string | { code: string }) {
  return (...args: unknown[]) => {
    const result = resolve(...args);
    const array = Array.isArray(args[0]);
    const opts = (args[array ? 1 : 0] ?? {}) as Options;
    const generator = opts.unstable_target ?? opts.target ?? opts.unstable_shaderGenerator;
    record(
      'resolve',
      generator?.languageKey ?? 'wgsl',
      typeof result === 'string' ? result : result.code,
      {
        input: array ? 'array' : 'template',
        names: opts.names ?? 'strict',
        minify: opts.unstable_minify,
        extensions: opts.enableExtensions,
        configured: !!opts.config,
        generator: generator?.constructor.name,
      },
    );
    return result;
  };
}

type LinkOptions = TgpuLinkOptions & {
  target?: Target | undefined;
  unstable_target?: Target | undefined;
  unstable_shaderGenerator?: (() => Target) | undefined;
};

function catalogue(opts: LinkOptions = {}) {
  const link = current().state.links++;
  const ids = new WeakMap<object, number>();
  let nextId = 0;
  let request = 0;
  let language = opts.target?.languageKey ?? opts.unstable_target?.languageKey ?? 'wgsl';
  const options = {
    names: opts.names ?? 'strict',
    extensions: opts.enableExtensions,
    configured: !!opts.config,
    groupsPer: opts.groupsPer ?? 'link',
    link,
  };
  const factory = opts.unstable_shaderGenerator;
  function id(r: DeclarationRecord) {
    const value = ids.get(r.id) ?? nextId++;
    ids.set(r.id, value);
    return value;
  }
  return {
    // Observe the actual factory invocation. Calling it to inspect the language
    // would create extra generator state, even for requests that never run.
    opts: factory
      ? {
          ...opts,
          unstable_shaderGenerator() {
            const generator = factory();
            language = generator.languageKey ?? 'wgsl';
            return generator;
          },
        }
      : opts,
    watchOutput(linked: Pick<TgpuLink, 'output'>) {
      const output = linked.output.bind(linked);
      linked.output = (roots) => {
        const result = output(roots);
        record('output', language, result.code, options);
        return result;
      };
    },
    whole(code: string) {
      record('output', language, code, options);
    },
    fresh(records: readonly DeclarationRecord[], describe = true) {
      // An empty fresh list is observable too, but isn't a shader.
      if (describe) {
        const { path, file, test } = current();
        mkdirSync(dirname(path), { recursive: true });
        appendFileSync(
          path + '.describes.ndjson',
          JSON.stringify({
            file,
            test,
            link,
            request,
            fresh: records.map(id),
          }) + '\n',
        );
      }
      for (const r of records) {
        record('record', language, r.code, options, {
          link,
          request,
          id: id(r),
          name: r.name ?? null,
          deps: r.deps.map(id),
        });
      }
      request++;
    },
  };
}

export function wrapLinker(create: typeof unstable_linker) {
  return (options?: TgpuLinkOptions) => {
    const capture = catalogue(options);
    const linker = create(capture.opts);
    const describe = linker.describe.bind(linker);
    capture.watchOutput(linker);
    linker.describe = (...args) => {
      const result = describe(...args);
      capture.fresh(result.fresh);
      return result;
    };
    return linker;
  };
}

export function wrapLink(create: typeof unstable_link) {
  return (items: Parameters<typeof create>[0], options?: TgpuLinkOptions) => {
    const capture = catalogue(options);
    const link = create(items, capture.opts);
    capture.fresh(link.records, false);
    capture.watchOutput(link);
    // A union of individually valid projections may throw. Don't force it.
    let read = false;
    return new Proxy(link, {
      get(target, key) {
        const value = Reflect.get(target, key);
        if (key === 'code' && !read) {
          capture.whole(value);
          read = true;
        }
        return value;
      },
    });
  };
}

export function shaderModule(descriptor?: GPUShaderModuleDescriptor) {
  if (!descriptor) return 'mockShaderModule';
  const { code } = descriptor;
  const stages = new Set(
    Array.from(code.matchAll(/@\s*(compute|vertex|fragment)\b/g), (m) => m[1]),
  );
  const kind = ['compute', 'vertex', 'fragment'].filter((stage) => stages.has(stage)).join('+');
  record(kind || 'module', 'wgsl', code);
  return 'mockShaderModule';
}
