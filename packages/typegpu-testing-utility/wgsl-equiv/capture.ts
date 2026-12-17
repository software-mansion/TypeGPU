import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { expect } from 'vitest';

const indices = new Map<string, number>();
const root = resolve(import.meta.dirname, '../../..');
export const stages = new WeakMap<object, string>();
type Options = Record<string, unknown>;

export function record(kind: string, language: string, code: string, options: Options = {}) {
  const { testPath, currentTestName } = expect.getState();
  if (!testPath) throw new Error('Missing Vitest file');
  const file = relative(root, testPath);
  const test = currentTestName ?? '<module>';
  const key = JSON.stringify([file, test]);
  const index = indices.get(key) ?? 0;
  indices.set(key, index + 1);
  const out = process.env.SHADER_CORPUS;
  if (!out) throw new Error('Missing SHADER_CORPUS');
  const path = join(out, file + '.jsonl');
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify({ file, test, index, kind, language, options, code }) + '\n');
}

interface ResolveOptions {
  names?: string | object;
  unstable_target?: { languageKey?: string };
  unstable_shaderGenerator?: { languageKey?: string };
  unstable_minify?: boolean;
  enableExtensions?: string[];
  config?: unknown;
}

export function resolved(code: string, first: ResolveOptions | unknown[], second?: ResolveOptions) {
  const opts = Array.isArray(first) ? (second ?? {}) : first;
  const generator = opts.unstable_target ?? opts.unstable_shaderGenerator;
  record('resolve', generator?.languageKey ?? 'wgsl', code, {
    input: Array.isArray(first) ? 'array' : 'template',
    names: typeof opts.names === 'object' ? 'namespace' : (opts.names ?? 'strict'),
    minify: opts.unstable_minify,
    extensions: opts.enableExtensions,
    configured: !!opts.config,
    generator: generator?.constructor.name,
    stage: generator && stages.get(generator),
  });
}

const descriptors = new WeakMap<GPUShaderModuleDescriptor, Options>();
export function createModule(
  device: GPUDevice,
  root: { nameRegistrySetting: string; minify: boolean },
  extensions: string[],
  descriptor: GPUShaderModuleDescriptor,
) {
  descriptors.set(descriptor, { names: root.nameRegistrySetting, minify: root.minify, extensions });
  return device.createShaderModule(descriptor);
}

export function shaderModule(descriptor?: GPUShaderModuleDescriptor) {
  if (!descriptor) return 'mockShaderModule';
  const { code } = descriptor;
  const stages = new Set(
    Array.from(code.matchAll(/@\s*(compute|vertex|fragment)\b/g), (m) => m[1]),
  );
  const kind = ['compute', 'vertex', 'fragment'].filter((stage) => stages.has(stage)).join('+');
  record(kind || 'module', 'wgsl', code, descriptors.get(descriptor));
  return 'mockShaderModule';
}
