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

/**
 * Merges function externals into one map.
 */
export function mergeFunctionExternals(fnExternals: FnExternals): ExternalMap {
  const base = fnExternals.pluginProvided ?? fnExternals.userProvided ?? {};
  if (fnExternals.in === undefined && fnExternals.out === undefined) {
    // Nothing to merge in, and consumers never mutate the map
    return base;
  }
  // avoid calling any of the getters
  const result: ExternalMap = Object.defineProperties({}, Object.getOwnPropertyDescriptors(base));
  for (const flatExternal of [fnExternals.in, fnExternals.out]) {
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

/** Resolve token holes once, retaining free identifiers by part index for each caller. */
export function resolveRaw(
  ctx: ResolutionCtx,
  raw: Source,
  input?: (ref: RawReference, out: Output) => void,
) {
  const scopes = new Map<ir.Node, RawScope>();
  const declared = new Set(raw.declared);
  const free = new Map<number, string>();
  const { used, automatic, directives, directiveComments } = raw;
  const fixed = new Set([...raw.locals, ...raw.declared]);
  const dependencies: ir.UseNode[] = [];
  for (const directive of directives) ctx.report(directiveProbe, directive);

  function insert(out: Output, ref: RawReference) {
    const { path, text, ends, externals } = ref;
    if (input && path[0] === 'in') return input(ref, out);

    // A namespace ends at its first resolvable value. The rest is shader syntax.
    let value: unknown = externals;
    let i = 0;
    for (;;) {
      value = (value as ExternalMap)[path[i] as string];
      if (
        isWgsl(value) ||
        isLooseData(value) ||
        hasTinyestMetadata(value) ||
        typeof value === 'string'
      )
        break;
      if (typeof value !== 'object' || value === null || i === path.length - 1) {
        logger.warn(
          'external-omitted',
          `During resolution, the external '${path.slice(0, i + 1).join('.')}' has been omitted. Only TGPU resources, 'use gpu' functions, primitives, and plain JS objects can be used as externals.`,
        );
        used.add(path[0] as string);
        out.push(text);
        return;
      }
      i++;
    }
    const own = getOwnSnippet(value);
    const node = own === undefined ? ctx.resolve(value) : ctx.toNode(own);
    const scope = scopes.get(node);
    if (scope?.visible) for (const name of scope.visible) declared.add(name);
    if (own === undefined && ir.isRoot(node) && isNamable(value) && getName(value) === undefined) {
      ctx.report(externalHintProbe, [node, path.slice(0, i + 1).join('_')]);
    }
    if (scope && typeof node === 'object' && node[0] === ir.rawExprKind) {
      // A raw snippet can be a fragment (a constructor head, even a single token).
      // Pasting its parts keeps its JS externals and lets the caller bind its aliases.
      for (const name of scope.fixed ?? []) if (!automatic[name]) fixed.add(name);
      for (const [i, part] of node[3].entries()) {
        const name = scope.free.get(i);
        if (name && !ref.shadowed?.has(name)) {
          if (raw.inline) free.set(out.length, name);
          if (automatic[name]) {
            out.push(ctx.resolve(automatic[name]));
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
    if (ends[i] !== text.length) out.push(text.slice(ends[i]));
  }

  function partsOf(parts: Parts): Output {
    const out: Output = [];
    for (const part of parts) {
      if (typeof part === 'string') out.push(part);
      else if ('path' in part) insert(out, part);
      else {
        free.set(out.length, part.text);
        out.push(part.text);
      }
    }
    return out;
  }

  function headerParts(parts: Parts, discard = false) {
    const result: Output = [];
    for (const part of partsOf(parts)) {
      if (typeof part === 'object' && part[0] === ir.useKind) dependencies.push(part);
      // Split nested type closers after inserting snippets. Shift expressions
      // are not part of the shell's type grammar.
      else if (part === '>>' && !discard) result.push('>', '>');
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
          directives,
          directiveComments,
          declared: raw.declared,
          visible: declared,
          free,
          fixed,
        },
      };
    },
  );
}
