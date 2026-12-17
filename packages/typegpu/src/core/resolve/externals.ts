import { isLooseData } from '../../data/dataTypes.ts';
import {
  checkAlias,
  externalValue,
  rawDeclaration,
  rawSource,
  type Parts,
  type RawShell,
} from './rawSource.ts';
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
  for (const flatExternal of [fnExternals.args, fnExternals.out]) {
    if (!flatExternal) continue;
    for (const [key, value] of Object.entries(flatExternal)) {
      checkAlias(result, key, value);
      result[key] = value;
    }
  }
  return result;
}

/** Free names travel with memoized inline snippets, never with independent declarations. */
type FreeName = { offset: number; name: string };
export const snippetNames = new WeakMap<object, FreeName[]>();
export const declarationNames = new WeakMap<object, Set<string>>();

export function reserveDeclaration(ctx: ResolutionCtx, item: unknown) {
  (item as { [rawDeclaration]?: (ctx: ResolutionCtx) => void } | undefined)?.[rawDeclaration]?.(
    ctx,
  );
}

export function reserveRaw(ctx: ResolutionCtx, raw: ReturnType<typeof rawSource>) {
  for (const name of raw.declared) ctx.reserveIdentifier(name, 'global');
  // A later declare can have the same spelling as an earlier external. Only
  // inspect actual holes, without invoking getters or changing resolution order.
  function reserve(parts: Parts) {
    for (const part of parts) {
      if (typeof part === 'string') continue;
      let value: unknown = part.externals;
      for (const key of part.path) {
        value = externalValue(value as ExternalMap, key);
        if (!value || typeof value !== 'object' || isResolvable(value)) break;
      }
      reserveDeclaration(ctx, value);
    }
  }
  if (raw.header) reserve(raw.header.prefix);
  reserve(raw.parts);
}

export function prepareRaw(
  ctx: ResolutionCtx,
  code: string,
  externals: ExternalMap,
  shell?: RawShell,
  inline = false,
) {
  const raw = rawSource(
    code,
    externals,
    shell,
    shell || ctx.gen.languageKey !== 'glsl' ? 'wgsl' : 'glsl',
    inline,
  );
  reserveRaw(ctx, raw);
  return raw;
}

export function resolveRaw(ctx: ResolutionCtx, raw: ReturnType<typeof rawSource>) {
  const declared = new Set(raw.declared);

  const free: FreeName[] = [];
  const directives = raw.directives.join('');
  function render(parts: Parts) {
    let result = '';
    let cursor = 0;
    for (const [index, part] of parts.entries()) {
      if (typeof part === 'string') {
        while (raw.free[cursor]?.part === index) {
          const { offset, name } = raw.free[cursor++] as FreeName;
          free.push({ offset: directives.length + result.length + offset, name });
        }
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
          const names = declarationNames.get(resolved);
          if (names) for (const name of names) declared.add(name);
          let start = 0;
          // The same cached snippet may be pasted into two signatures with
          // different type aliases. Never match a generated name in its text.
          for (const { offset, name } of snippetNames.get(resolved) ?? []) {
            if (part.shadowed?.has(name)) continue;
            raw.used.add(name);
            if (raw.inline) free.push({ offset: directives.length + result.length + offset, name });
            const type = raw.automatic[name];
            if (type) {
              result += resolved.value.slice(start, offset) + ctx.resolve(type).value;
              start = offset + name.length;
            }
          }
          result += resolved.value.slice(start) + text.slice(ends[i]);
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
      directives,
      declared,
      free: free.filter(({ name }) => !declared.has(name)),
    };
  } finally {
    if (raw.locals.size) ctx.popBlockScope();
  }
}
