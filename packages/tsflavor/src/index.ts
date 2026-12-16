import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type { Node, Span } from 'oxc-parser';
import { expand } from './expand.ts';
import { compose } from './mapping.ts';

export type Mapping = [generated: number, size: number, original: number, length: number, kind: 0];
export type Output = { text: string; mappings: Mapping[] };
export type Diagnostic = { start: number; length: number; code: number; messageText: string };
export type Edit = Span & { text: string };
export type Context = { fileName: string; lang: 'ts' | 'tsx'; mode: 'check' | 'emit' };

export interface Flavor {
  /** Return node-local edits, or replace the entire node with a string. */
  expand(node: Node, context: Context & { source: string }): readonly Edit[] | string;
  /** Optional file-wide projection for checking, after removing macro syntax. */
  project?(source: string, context: Context): Output;
}

export type Flavors = ReadonlyMap<string, Flavor>;
export type Options = { flavors: readonly string[] | Record<string, string> };

// Only configuration can name executable modules. Never resolve a specifier
// from source text, or relative to a file from a different project.
export function loadFlavors(configFileName: string, options: unknown): Flavors {
  const entries = (options as Options | undefined)?.flavors;
  if (!entries || typeof entries !== 'object') throw new Error('Expected tsflavor options.flavors');
  const require = createRequire(resolve(configFileName));
  const result = new Map<string, Flavor>();
  const pairs = Array.isArray(entries)
    ? entries.map((name) => [name, name + '/$tsflavor'] as const)
    : Object.entries(entries);
  for (const [name, specifier] of pairs) {
    if (!/^[\w-]+$/.test(name) || typeof specifier !== 'string')
      throw new Error('Invalid flavor registration: ' + name);
    const flavor = require(specifier).default;
    if (typeof flavor?.expand !== 'function')
      throw new Error(specifier + ' must default-export a flavor with expand()');
    result.set(name, flavor);
  }
  return result;
}

export function typecheck(source: string, fileName: string, flavors: Flavors) {
  const lang = fileName.endsWith('.tsfx') ? 'tsx' : 'ts';
  const context = { fileName, lang, mode: 'check' } as const;
  const { text, mappings, diagnostics } = expand(source, context, flavors);
  let output: Output = { text, mappings };
  for (const flavor of new Set(flavors.values())) {
    if (!flavor.project) continue;
    const projected = flavor.project(output.text, context);
    if (projected.text !== output.text) {
      output = { text: projected.text, mappings: compose(output.mappings, projected.mappings) };
    }
  }
  return {
    ...output,
    diagnostics,
    extension: lang === 'tsx' ? ('.tsx' as const) : ('.ts' as const),
  };
}

export function emit(source: string, fileName: string, flavors: Flavors) {
  const lang = fileName.endsWith('.tsfx') ? 'tsx' : 'ts';
  return expand(source, { fileName, lang, mode: 'emit' }, flavors);
}
