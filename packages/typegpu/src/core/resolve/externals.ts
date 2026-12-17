import { isLooseData } from '../../data/dataTypes.ts';
import { checkAlias, type rawSource, type Parts, type RawReference } from './rawSource.ts';
import * as ir from '../../wgsir/index.ts';
import { directiveProbe, externalHintProbe, rawScopeProbe, type RawScope } from './effects.ts';
import { getName, hasTinyestMetadata, isNamable } from '../../shared/meta.ts';
import { logger } from '../../tgpuLogger.ts';
import { getOwnSnippet, isWgsl, type ResolutionCtx } from '../../types.ts';
import type { FnExternals } from '../function/fnCore.ts';

/**
 * A key-value mapping where keys represent identifiers within shader code,
 * and values can either be another ExternalMap, or be any type that can be resolved to a node.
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

type Source = ReturnType<typeof rawSource>;
type Output = (string | ir.Node)[];

/** A namespace ends at its first resolvable value. The rest is shader syntax. */
function external(ref: RawReference) {
  let value: unknown = ref.externals;
  for (const [i, key] of ref.path.entries()) {
    value = (value as ExternalMap)[key];
    if (isResolvable(value) || typeof value === 'string') {
      return { value, index: i, suffix: ref.text.slice(ref.ends[i]) };
    }
    if (typeof value !== 'object' || value === null || i === ref.path.length - 1) {
      logger.warn(
        'external-omitted',
        `During resolution, the external '${ref.path.slice(0, i + 1).join('.')}' has been omitted. Only TGPU resources, 'use gpu' functions, primitives, and plain JS objects can be used as externals.`,
      );
      return;
    }
  }
}

/** Resolve token holes once, retaining free identifiers by part index for each caller. */
export function resolveRaw(
  ctx: ResolutionCtx,
  raw: Source,
  positional?: ReadonlySet<string>,
  entryExternals?: ExternalMap,
) {
  const scopes = new Map<ir.Node, RawScope>();
  const declared = new Set(raw.declared);
  const free = new Map<number, string>();
  const used = new Set(raw.used);
  const fixed = new Set([...raw.locals, ...raw.declared]);
  const dependencies: ir.UseNode[] = [];
  for (const directive of raw.directives) ctx.report(directiveProbe, directive);

  function insert(out: Output, ref: RawReference) {
    const [key, field] = ref.path;
    if (key === 'in' && positional && ref.externals === entryExternals) {
      if (field && positional.has(field)) {
        used.add(field);
        out.push(field, ref.text.slice(ref.ends[1]));
      } else {
        used.add('in');
        out.push(ref.text);
      }
      return;
    }
    const match = external(ref);
    if (!match) {
      used.add(key as string);
      out.push(ref.text);
      return;
    }
    const own = getOwnSnippet(match.value);
    const node = own === undefined ? ctx.resolve(match.value) : ctx.toNode(own);
    const scope = scopes.get(node);
    if (scope?.visible) for (const name of scope.visible) declared.add(name);
    if (
      own === undefined &&
      ir.isRoot(node) &&
      isNamable(match.value) &&
      getName(match.value) === undefined
    ) {
      ctx.report(externalHintProbe, [node, ref.path.slice(0, match.index + 1).join('_')]);
    }
    if (scope && typeof node === 'object' && node[0] === ir.rawExprKind) {
      // A raw snippet can be a fragment (a constructor head, even a single token).
      // Pasting its parts keeps its JS externals and lets the caller bind its aliases.
      for (const name of scope.fixed ?? []) if (!raw.automatic[name]) fixed.add(name);
      for (const [i, part] of node[3].entries()) {
        const name = scope.free.get(i);
        if (name && !ref.shadowed?.has(name)) {
          if (raw.inline) free.set(out.length, name);
          if (raw.automatic[name]) {
            out.push(ctx.resolve(raw.automatic[name]));
            continue;
          }
          used.add(name);
        }
        out.push(part);
      }
    } else if (scope?.visible && typeof node === 'object' && node[0] === ir.rawDeclKind) {
      out.push([ir.useKind, node]);
    } else {
      out.push(node);
    }
    if (match.suffix) out.push(match.suffix);
  }

  function partsOf(parts: Parts): Output {
    const out: Output = [];
    let cursor = 0;
    for (const [index, part] of parts.entries()) {
      if (typeof part !== 'string') {
        insert(out, part);
        continue;
      }
      let start = 0;
      while (raw.free[cursor]?.part === index) {
        const { offset, name } = raw.free[cursor++] as Source['free'][number];
        if (start < offset) out.push(part.slice(start, offset));
        free.set(out.length, name);
        out.push(name);
        start = offset + name.length;
      }
      if (start < part.length) out.push(part.slice(start));
    }
    return out;
  }

  function headerParts(parts: Parts, discard = false) {
    const result: Output = [];
    for (const part of partsOf(parts)) {
      if (typeof part === 'object' && part[0] === ir.useKind) dependencies.push(part);
      else if (!discard) result.push(part);
      else if (typeof part === 'object' && ir.isRoot(part)) dependencies.push([ir.useKind, part]);
    }
    return result;
  }

  function field(arg: { attributes: Parts[]; type: Parts }) {
    for (const attr of arg.attributes) headerParts(attr, true);
    return headerParts(arg.type);
  }

  return ctx.withProbeTransform(
    rawScopeProbe,
    (scope) => {
      scopes.set(scope.node, scope);
      return scope;
    },
    () => {
      const header = raw.header;
      if (header) headerParts(header.prefix, true);
      const signature = header && {
        args: header.args.map((arg) => ({ identifier: arg.identifier, type: field(arg) })),
        ret: header.ret && field(header.ret),
      };
      const body = partsOf(raw.parts);
      for (const [index, name] of free) if (declared.has(name)) free.delete(index);
      for (const name of used) fixed.add(name);
      return {
        signature,
        body,
        used,
        dependencies,
        scope: {
          directives: raw.directives,
          directiveComments: raw.directiveComments,
          declared: raw.declared,
          visible: declared,
          free,
          fixed,
        },
      };
    },
  );
}
