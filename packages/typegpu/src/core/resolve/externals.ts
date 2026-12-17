import { isLooseData } from '../../data/dataTypes.ts';
import { rawSource, type Parts, type RawShell } from './rawSource.ts';
import { ResolvableString } from './resolvableString.ts';
import { getName, hasTinyestMetadata, isNamable, setName } from '../../shared/meta.ts';
import { logger } from '../../tgpuLogger.ts';
import { isWgsl, type ResolutionCtx } from '../../types.ts';
import type { FnExternals } from '../function/fnCore.ts';

/**
 * A key-value mapping where keys represent identifiers within shader code,
 * and values can either be another ExternalMap, or be any type that can be resolved to a code string.
 */
export type ExternalMap = Record<string, unknown>;

function isResolvable(value: unknown) {
  return isWgsl(value) || isLooseData(value) || hasTinyestMetadata(value);
}

/**
 * Merges function externals into one map.
 */
export function mergeFunctionExternals(fnExternals: FnExternals): ExternalMap {
  const base = fnExternals.pluginProvided ?? fnExternals.userProvided ?? {};
  if (fnExternals.args === undefined && fnExternals.out === undefined) {
    // Nothing to merge in, and consumers never mutate the map
    return base;
  }
  // avoid calling any of the getters
  const result: ExternalMap = Object.defineProperties({}, Object.getOwnPropertyDescriptors(base));
  for (const flatExternal of [fnExternals.args, fnExternals.out].filter((e) => e !== undefined)) {
    for (const [key, value] of Object.entries(flatExternal)) {
      if (key in result && result[key] !== value) {
        throw new Error(
          `Key '${key}' appears in externals despite already being used for argument/return type. Please rename this external.`,
        );
      }
      result[key] = value;
    }
  }
  return result;
}

/** Free names travel with memoized inline snippets, never with independent declarations. */
export const snippetNames = new WeakMap<object, Set<string>>();

export function resolveRaw(
  ctx: ResolutionCtx,
  code: string,
  externals: ExternalMap,
  shell?: RawShell,
) {
  const raw = rawSource(
    code,
    externals,
    shell,
    shell || ctx.gen.languageKey !== 'glsl' ? 'wgsl' : 'glsl',
  );
  for (const name of raw.declared) ctx.reserveIdentifier(name, 'global');

  function render(parts: Parts) {
    let result = '';
    for (const part of parts) {
      if (typeof part === 'string') {
        result += part;
        continue;
      }
      const { path, text, ends } = part;
      let value: unknown = part.externals;
      for (const [i, key] of path.entries()) {
        value = (value as ExternalMap)[key];
        if (isResolvable(value) || typeof value === 'string') {
          if (isNamable(value) && getName(value) === undefined)
            setName(value, path.slice(0, i + 1).join('_'));
          const resolved = ctx.resolve(value);
          if (value instanceof ResolvableString) raw.used.add(resolved.value);
          const nested = snippetNames.get(resolved);
          if (nested) for (const name of nested) raw.used.add(name);
          result += resolved.value + text.slice(ends[i]);
          break;
        }
        if (typeof value !== 'object' || value === null || i === path.length - 1) {
          raw.used.add(path[0] as string);
          logger.warn(
            'external-omitted',
            `During resolution, the external '${path.slice(0, i + 1).join('.')}' has been omitted. Only TGPU resources, 'use gpu' functions, primitives, and plain JS objects can be used as externals.`,
          );
          result += text;
          break;
        }
      }
    }
    return result;
  }

  // Resolve discarded signature dependencies in source order before emitting the shell.
  const header = raw.header;
  function typeOf(field: { attributes: Parts[]; type: Parts }) {
    for (const attr of field.attributes) render(attr);
    return render(field.type).replaceAll(' ', '');
  }
  if (raw.locals.size) ctx.pushBlockScope();
  try {
    for (const name of raw.locals) ctx.reserveIdentifier(name, 'block');
    if (header) render(header.prefix);
    const signature = header && {
      args: header.args.map((arg) => ({ identifier: arg.identifier, type: typeOf(arg) })),
      ret: header.ret && { type: typeOf(header.ret) },
    };
    return {
      signature,
      body: render(raw.parts),
      used: raw.used,
      directives: raw.directives.join(''),
    };
  } finally {
    if (raw.locals.size) ctx.popBlockScope();
  }
}
