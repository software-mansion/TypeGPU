import type { lowerRaw } from '../lowerRaw.ts';
import * as ir from '../index.ts';
import { createFlattenState } from '../flatten/shared.ts';
import { createJsTarget } from './target.ts';
import { jsRuntime } from './runtime.ts';

export interface JsOptions {
  /** Plain values keyed by emitted name. Storage writes update this record. */
  buffers?: Record<string, unknown>;
  overrides?: Record<string, number | boolean>;
  /** Opt into parsing WGSL by passing lowerRaw from typegpu/~internal. */
  lowerRaw?: typeof lowerRaw;
}

type Shader = (...args: unknown[]) => unknown;

/** Compile trusted typed IR. The source is available separately via jsTarget for CSP users. */
export function compileJs(module: ir.Module, options: JsOptions = {}) {
  const result = createJsTarget(options.lowerRaw).flatten(module, createFlattenState());
  const names = new Map<ir.RootNode, string>();
  for (const { node, name } of result.declarations) {
    if (name !== undefined) names.set(node, name);
  }
  const exports = module.roots.flatMap((root) => {
    if (root[0] !== ir.fnKind && root[0] !== ir.rawDeclKind) return [];
    const name = names.get(root);
    return name ? [`[${JSON.stringify(name)}]: ${name}`] : [];
  });
  // oxlint-disable-next-line typescript/no-implied-eval -- compile trusted IR into executable JavaScript
  const factory = new Function(
    '$',
    '$buffers',
    '$overrides',
    `"use strict";\n${result.code}\nreturn {${exports.join(', ')}};`,
  );
  const functions = factory(jsRuntime, options.buffers ?? {}, options.overrides ?? {}) as Record<
    string,
    Shader
  >;
  return { code: result.code, names, functions };
}
