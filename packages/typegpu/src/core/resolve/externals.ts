import { isLooseData } from '../../data/dataTypes.ts';
import { isWgslStruct } from '../../data/wgslTypes.ts';
import { getName, hasTinyestMetadata, isNamable, setName } from '../../shared/meta.ts';
import { logger } from '../../tgpuLogger.ts';
import { isWgsl, type ResolutionCtx } from '../../types.ts';
import type { FnExternals } from '../function/fnCore.ts';
import { rawHeader, rawTokens } from '../../wgsir/rawTokens.ts';
import type * as wgsir from '../../wgsir/index.ts';
import { ResolvableString } from './resolvableString.ts';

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

export function addArgTypesToExternals(
  implementation: string,
  argTypes: unknown[],
  core: { setExternals: (key: 'args', externals: ExternalMap) => void },
) {
  if (!argTypes.some(isWgslStruct)) return;
  const header = rawHeader(rawTokens(implementation));
  const args: ExternalMap = {};
  for (const [i, arg] of header.args.entries()) {
    // Only a bare type spelling is an automatic external. A compound type
    // or a type containing comments still goes through signature checking.
    const name = arg.type[0]?.[0];
    if (
      isWgslStruct(argTypes[i]) &&
      name &&
      arg.type.length === 1 &&
      implementation.slice(arg.colon + 1, arg.end).trim() === name
    ) {
      args[name] = argTypes[i];
    }
  }

  core.setExternals('args', args);
}

export function addReturnTypeToExternals(
  implementation: string,
  returnType: unknown,
  core: { setExternals: (key: 'out', externals: ExternalMap) => void },
) {
  const matched = implementation.match(/->\s(?<output>[\w\d_]+)\s{/);
  const outputName = matched ? matched[1]?.trim() : undefined;

  if (isWgslStruct(returnType) && outputName && !/\s/g.test(outputName)) {
    core.setExternals('out', { [outputName]: returnType });
  }
}

export const anyIdent = /([$_\p{XID_Start}][$\p{XID_Continue}]*)/u; // WGSL ident, modified to include $
const anyPropChain = new RegExp(`(${anyIdent.source})(\\.${anyIdent.source})*`, 'ug');
export const boundedPropChain = new RegExp(
  `(?<![\\p{XID_Continue}\\$.])${anyPropChain.source}(?![\\p{XID_Continue}\\$])`,
  'ug',
);

/**
 * Replaces all occurrences of external names in WGSL code with the IR nodes of their resolved
 * values. Resolving the externals makes everything they depend on part of the module.
 * @param ctx - The resolution context.
 * @param externalMap - The external map. Assumes that keys don't contain dots.
 * @param wgsl - The WGSL code.
 * @param visit - Observe each external and its position in the resulting parts.
 *
 * @returns The WGSL code split into parts, with the nodes of externals in place of their
 *   occurrences (property accesses past the external stay text).
 */
export function replaceExternalsInWgsl(
  ctx: ResolutionCtx,
  externalMap: ExternalMap,
  wgsl: string,
  visit?: (key: string, node: wgsir.Node, index: number) => void,
): wgsir.RawParts {
  const keys = Object.keys(externalMap);
  if (keys.length === 0) {
    return wgsl === '' ? [] : [wgsl];
  }

  const maybeInvalidKey = keys.find((key) => key.includes('.'));
  if (maybeInvalidKey) {
    throw new Error(`External key '${maybeInvalidKey}' contains invalid character '.'`);
  }

  const parts: (string | wgsir.Node)[] = [];
  let text = '';
  let lastEnd = 0;

  for (const found of wgsl.matchAll(boundedPropChain)) {
    const match = found[0];
    const chain = match.split('.');

    if (!Object.hasOwn(externalMap, chain.at(0) as string)) {
      // this prop access does not start with an external
      continue;
    }

    let currentItem: unknown = externalMap;
    let suffix = '';
    let omitted = false;

    for (const [i, elem] of chain.entries()) {
      currentItem = (currentItem as ExternalMap)[elem];
      if (
        isResolvable(currentItem) ||
        typeof currentItem === 'string' ||
        currentItem instanceof ResolvableString
      ) {
        suffix = chain
          .slice(i + 1)
          .map((s) => `.${s}`)
          .join('');

        if (isNamable(currentItem) && getName(currentItem) === undefined) {
          setName(currentItem, chain.slice(0, i + 1).join('_'));
        }

        break;
      }

      if (typeof currentItem !== 'object' || currentItem === null || i === chain.length - 1) {
        logger.warn(
          'external-omitted',
          `During resolution, the external '${chain.slice(0, i + 1).join('.')}' has been omitted. Only TGPU resources, 'use gpu' functions, primitives, and plain JS objects can be used as externals.`,
        );
        omitted = true;
        break;
      }
    }

    if (omitted) {
      continue;
    }

    const index = found.index;
    text += wgsl.slice(lastEnd, index);
    if (currentItem instanceof ResolvableString) {
      // Raw text standing in for an identifier (e.g. `in.position` in raw entry functions)
      text += currentItem.value;
    } else {
      const node = ctx.resolve(currentItem).value;
      if (text !== '') {
        parts.push(text);
        text = '';
      }
      visit?.(match.slice(0, match.length - suffix.length), node, parts.length);
      parts.push(node);
    }
    text += suffix;
    lastEnd = index + match.length;
  }

  text += wgsl.slice(lastEnd);
  if (text !== '') {
    parts.push(text);
  }
  return parts;
}
