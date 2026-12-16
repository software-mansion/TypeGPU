import { isWgslBuffer, type WgslBuffer } from '../data/buffer.ts';
import { UnknownData } from '../data/dataTypes.ts';
import { undecorate } from '../data/dataTypes.ts';
import { derefSnippet, RefOperator } from '../data/ref.ts';
import { schemaCallWrapperGPU } from '../data/schemaCallWrapper.ts';
import { isResolved, rsnip, snip, withDataType, type Snippet } from '../data/snippet.ts';
import {
  type AbstractFloat,
  type AnyWgslData,
  type BaseData,
  type F16,
  type F32,
  type I32,
  isMat,
  isPtr,
  isVec,
  isWgslStruct,
  type Ptr,
  type U32,
  type WgslStruct,
} from '../data/wgslTypes.ts';
import { invariant, WgslTypeError } from '../errors.ts';
import { getName } from '../shared/meta.ts';
import { safeStringify } from '../shared/stringify.ts';
import { assertExhaustive } from '../shared/utilityTypes.ts';
import { DEV } from '../shared/env.ts';
import { logger } from '../tgpuLogger.ts';
import type { ResolutionCtx } from '../types.ts';
import { accessStructProp } from './accessStructProp.ts';
import { stringifySnippet } from './stringifySnippet.ts';
import { construct } from './irBuilders.ts';

type ConversionAction = 'ref' | 'deref' | 'cast' | 'abstract-cast' | 'none';

type ConversionRankInfo =
  | { rank: number; action: 'cast'; targetType: BaseData }
  | { rank: number; action: 'abstract-cast'; targetType: BaseData }
  | {
      rank: number;
      action: Exclude<ConversionAction, 'cast' | 'abstract-cast'>;
    };

const INFINITE_RANK: ConversionRankInfo = {
  rank: Number.POSITIVE_INFINITY,
  action: 'none',
};

function getAutoConversionRank(src: BaseData, dest: BaseData): ConversionRankInfo {
  const trueSrc = undecorate(src);
  const trueDst = undecorate(dest);

  if (
    isPtr(trueSrc) &&
    isPtr(trueDst) &&
    isWgslBuffer(trueSrc.inner) &&
    isWgslBuffer(trueDst.inner)
  ) {
    return fitsBufferParameter(trueSrc.inner, trueDst.inner)
      ? { rank: 0, action: 'none' }
      : INFINITE_RANK;
  }

  if (trueSrc.type === trueDst.type) {
    if (trueSrc.type === 'struct' && trueSrc !== trueDst) {
      return { rank: 1, action: 'cast', targetType: dest };
    }
    return { rank: 0, action: 'none' };
  }

  if (trueSrc.type === 'abstractFloat') {
    if (trueDst.type === 'f32') return { rank: 1, action: 'none' };
    if (trueDst.type === 'f16') return { rank: 2, action: 'none' };
  }

  if (trueSrc.type === 'abstractInt') {
    if (trueDst.type === 'i32') return { rank: 3, action: 'abstract-cast', targetType: dest };
    if (trueDst.type === 'u32') return { rank: 4, action: 'abstract-cast', targetType: dest };
    if (trueDst.type === 'abstractFloat') return { rank: 5, action: 'none' };
    if (trueDst.type === 'f32') return { rank: 6, action: 'none' };
    if (trueDst.type === 'f16') return { rank: 7, action: 'none' };
  }

  if (
    isVec(trueSrc) &&
    isVec(trueDst) &&
    // Same length vectors
    trueSrc.type[3] === trueDst.type[3]
  ) {
    return getAutoConversionRank(trueSrc.primitive, trueDst.primitive);
  }

  if (
    isMat(trueSrc) &&
    isMat(trueDst) &&
    // Same dimensions
    trueSrc.type[3] === trueDst.type[3]
  ) {
    // Matrix conversion rank depends only on component type (always f32 for now)
    return { rank: 0, action: 'none' };
  }

  return INFINITE_RANK;
}

function fitsBufferParameter(src: WgslBuffer, dest: WgslBuffer): boolean {
  return dest.byteSize === 0 || (src.byteSize !== 0 && dest.byteSize <= src.byteSize);
}

function getImplicitConversionRank(src: BaseData, dest: BaseData): ConversionRankInfo {
  const trueSrc = undecorate(src);
  const trueDst = undecorate(dest);

  if (
    isPtr(trueSrc) &&
    // Only dereferencing implicit pointers, otherwise we'd have a types mismatch between TS and WGSL
    trueSrc.implicit &&
    getAutoConversionRank(trueSrc.inner, trueDst).rank < Number.POSITIVE_INFINITY
  ) {
    return { rank: 0, action: 'deref' };
  }

  if (
    isPtr(trueDst) &&
    getAutoConversionRank(trueSrc, trueDst.inner).rank < Number.POSITIVE_INFINITY
  ) {
    return { rank: 1, action: 'ref' };
  }

  const primitivePreference = {
    f32: 0,
    f16: 1,
    i32: 2,
    u32: 3,
    bool: 4,
  } as const;
  type PrimitiveType = keyof typeof primitivePreference;

  if (trueSrc.type in primitivePreference && trueDst.type in primitivePreference) {
    const srcType = trueSrc.type as PrimitiveType;
    const destType = trueDst.type as PrimitiveType;

    if (srcType !== destType) {
      const srcPref = primitivePreference[srcType];
      const destPref = primitivePreference[destType];

      const rank = destPref < srcPref ? 10 : 20;

      return { rank: rank, action: 'cast', targetType: trueDst };
    }
  }

  if ((trueSrc.type === 'u32' || trueSrc.type === 'i32') && trueDst.type === 'abstractFloat') {
    // When one of the types is a float (abstract or not), we don't want to cast it to a non-float type,
    // which would cause it to lose precision. We instead choose the common type to be f32.
    return {
      rank: 1,
      action: 'cast',
      targetType: (trueDst as AbstractFloat).concretized,
    };
  }

  if (trueSrc.type === 'abstractFloat') {
    if (trueDst.type === 'i32') {
      return { rank: 2, action: 'cast', targetType: trueDst };
    }
    if (trueDst.type === 'u32') {
      return { rank: 3, action: 'cast', targetType: trueDst };
    }
  }

  return INFINITE_RANK;
}

/**
 * Conversion ranks only depend on immutable facts about the two schemas (their type tags,
 * identity, inner types and pointer flags), so they're computed once per pair. Callers must
 * treat the returned info as read-only.
 */
const autoRankCache = new WeakMap<BaseData, WeakMap<BaseData, ConversionRankInfo>>();
const implicitRankCache = new WeakMap<BaseData, WeakMap<BaseData, ConversionRankInfo>>();

function getConversionRank(
  src: BaseData,
  dest: BaseData,
  allowImplicit: boolean,
): ConversionRankInfo {
  const cache = allowImplicit ? implicitRankCache : autoRankCache;
  let byDest = cache.get(src);
  if (!byDest) {
    byDest = new WeakMap();
    cache.set(src, byDest);
  }
  let rank = byDest.get(dest);
  if (!rank) {
    rank = computeConversionRank(src, dest, allowImplicit);
    byDest.set(dest, rank);
  }
  return rank;
}

function computeConversionRank(
  src: BaseData,
  dest: BaseData,
  allowImplicit: boolean,
): ConversionRankInfo {
  const autoRank = getAutoConversionRank(src, dest);
  if (autoRank.rank < Number.POSITIVE_INFINITY) {
    return autoRank;
  }
  if (allowImplicit) {
    return getImplicitConversionRank(src, dest);
  }
  return INFINITE_RANK;
}

export type ConversionResultAction = {
  sourceIndex: number;
  action: ConversionAction;
  targetType?: U32 | F32 | I32 | F16;
};

export type ConversionResult = {
  targetType: BaseData;
  actions: ConversionResultAction[];
  hasImplicitConversions?: boolean;
};

function findBestType(
  types: BaseData[],
  uniqueTypes: BaseData[],
  allowImplicit: boolean,
): ConversionResult | undefined {
  let bestTarget: BaseData | undefined;
  let bestDest: BaseData | undefined;
  let bestSum = Number.POSITIVE_INFINITY;

  for (const targetType of uniqueTypes) {
    /**
     * The type we end up converting to. Will be different than `targetType` if `targetType === abstractFloat`
     */
    let destType = targetType;
    let sum = 0;
    for (const sourceType of types) {
      const conversion = getConversionRank(sourceType, targetType, allowImplicit);
      sum += conversion.rank;
      if (conversion.rank === Number.POSITIVE_INFINITY) {
        break;
      }
      if (conversion.action === 'cast' || conversion.action === 'abstract-cast') {
        destType = conversion.targetType;
      }
    }
    // Ties keep the earlier candidate, so callers order their target types by preference.
    if (sum < bestSum) {
      bestTarget = targetType;
      bestDest = destType;
      bestSum = sum;
    }
  }
  if (bestTarget === undefined || bestDest === undefined) {
    return undefined;
  }

  // The ranks are cached, so looking them up again for the winner is cheaper than keeping
  // the details of every candidate around.
  let hasImplicitConversions = false;
  const actions: ConversionResultAction[] = [];
  for (let i = 0; i < types.length; i++) {
    const detail = getConversionRank(types[i] as BaseData, bestTarget, allowImplicit);
    if (detail.action === 'cast' || detail.action === 'abstract-cast') {
      hasImplicitConversions ||= detail.action === 'cast';
      actions.push({
        sourceIndex: i,
        action: detail.action,
        targetType: detail.targetType as U32 | F32 | I32 | F16,
      });
    } else {
      actions.push({ sourceIndex: i, action: detail.action });
    }
  }

  return { targetType: bestDest, actions, hasImplicitConversions };
}

/**
 * Whether converting values of these types (restricted to `restrictTo`, if given) leaves every
 * one of them as it is: they all share one undecorated type, and that type is the only candidate.
 * That's the case for most operands, so it's worth skipping the search for a common type.
 */
function isIdentityConversion(
  types: readonly (BaseData | UnknownData)[],
  restrictTo: readonly BaseData[] | undefined,
): boolean {
  const first = types[0];
  if (first === undefined || first === UnknownData || undecorate(first) !== first) {
    return false;
  }
  if (
    restrictTo !== undefined &&
    (restrictTo.length !== 1 || undecorate(restrictTo[0] as BaseData) !== first)
  ) {
    return false;
  }
  for (let i = 1; i < types.length; i++) {
    if (types[i] !== first) {
      return false;
    }
  }
  return true;
}

/** The lists are short (usually one to three types), so a Set isn't worth allocating. */
function uniqueUndecorated(types: readonly BaseData[]): BaseData[] {
  const result: BaseData[] = [];
  for (const type of types) {
    const undecorated = undecorate(type);
    if (!result.includes(undecorated)) {
      result.push(undecorated);
    }
  }
  return result;
}

/**
 * Operators and calls mostly convert one or two values, to a single target type or to one of a
 * fixed list of them. Those conversions only depend on the types involved, so they're computed once
 * per combination. A list of targets is keyed by identity, which pays off for the module-level
 * lists that std functions and index access restrict to. Lists can be changed in place though
 * (e.g. by a `dualImpl` signature), so a copy is kept to compare against. The results are shared,
 * callers must not modify them.
 */
const conversionCache = new WeakMap<
  BaseData,
  WeakMap<object, WeakMap<object, [ConversionResult | undefined, BaseData[] | undefined]>>
>();
const noType = {};

function sameTypes(a: BaseData[], b: BaseData[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function getCachedConversion(
  types: BaseData[],
  targetTypes: BaseData[] | undefined,
): ConversionResult | undefined {
  const first = types[0] as BaseData;
  const second = types[1] ?? noType;
  const target =
    targetTypes === undefined
      ? noType
      : targetTypes.length === 1
        ? (targetTypes[0] as BaseData)
        : targetTypes;

  let bySecond = conversionCache.get(first);
  if (!bySecond) {
    bySecond = new WeakMap();
    conversionCache.set(first, bySecond);
  }
  let byTarget = bySecond.get(second);
  if (!byTarget) {
    byTarget = new WeakMap();
    bySecond.set(second, byTarget);
  }
  let cached = byTarget.get(target);
  if (cached === undefined || (cached[1] && !sameTypes(cached[1], target as BaseData[]))) {
    cached = [
      computeBestConversion(types, targetTypes),
      target === targetTypes ? [...(target as BaseData[])] : undefined,
    ];
    byTarget.set(target, cached);
  }
  return cached[0];
}

export function getBestConversion(
  types: BaseData[],
  targetTypes?: BaseData[],
): ConversionResult | undefined {
  if (types.length === 0) return undefined;

  if (types.length <= 2) {
    return getCachedConversion(types, targetTypes);
  }
  return computeBestConversion(types, targetTypes);
}

function computeBestConversion(
  types: BaseData[],
  targetTypes: BaseData[] | undefined,
): ConversionResult | undefined {
  const uniqueTargetTypes = uniqueUndecorated(targetTypes || types);

  const explicitResult = findBestType(types, uniqueTargetTypes, false);
  if (explicitResult) {
    return explicitResult;
  }

  const implicitResult = findBestType(types, uniqueTargetTypes, true);
  if (implicitResult) {
    return implicitResult;
  }

  return undefined;
}

function applyActionToSnippet(
  ctx: ResolutionCtx,
  snippet: Snippet,
  action: ConversionResultAction,
  targetType: BaseData,
  verbose: boolean,
): Snippet {
  if (action.action === 'none') {
    if (targetType === snippet.dataType) {
      return snippet;
    }

    return withDataType(targetType, snippet);
  }

  switch (action.action) {
    case 'ref':
      return snip(
        new RefOperator(snippet, targetType as Ptr),
        targetType,
        snippet.origin,
        snippet.possibleSideEffects,
      );
    case 'deref':
      return derefSnippet(snippet);
    case 'abstract-cast':
      const converted = schemaCallWrapperGPU(ctx, targetType, snippet);

      if (DEV && verbose && converted.value !== snippet.value) {
        logger.warn(
          'implicit-conversion',
          `Implicit abstract conversion from ${stringifySnippet(snippet)}: ${safeStringify(snippet.dataType)} to ${safeStringify(targetType)} changes the value to ${stringifySnippet(converted)}. Use an explicit conversion if this behavior is intended.`,
        );
      }

      return converted;
    case 'cast': {
      if (isWgslStruct(snippet.dataType) && isWgslStruct(targetType)) {
        const typeName = getName(snippet.dataType) ?? '<unnamed>';
        const targetName = getName(targetType) ?? '<unnamed>';

        // Struct to struct casting
        if (snippet.possibleSideEffects) {
          throw new Error(
            `Cannot resolve struct cast from '${typeName}' to '${targetName}'. Store the value to a variable first, then cast it.`,
          );
        }

        const propSnips = Object.entries(targetType.propTypes).map(([key, dataType]) => {
          const accessedProp = accessStructProp(snippet, key);
          if (!accessedProp) {
            throw new Error(
              `Cannot auto-convert struct '${typeName}' to '${targetName}' because the property '${key}' is missing.`,
            );
          }
          const converted = convertToCommonType(ctx, [accessedProp], [dataType]);
          if (!converted || !converted[0]) {
            throw new Error(
              `Cannot auto-convert struct '${typeName}' to '${targetName}' because type '${getName(accessedProp.dataType) ?? '<unnamed>'}' is not convertible to '${getName(undecorate(dataType)) ?? '<unnamed>'}'.`,
            );
          }
          return converted[0];
        });
        return rsnip(construct(ctx, targetType, propSnips), targetType, 'runtime', false);
      }
      // Casting means calling the schema with the snippet as an argument.
      return schemaCallWrapperGPU(ctx, targetType, snippet);
    }
    default: {
      assertExhaustive(action.action, 'applyActionToSnippet');
    }
  }
}

/**
 * Unifies input types to a common type.
 * Ties between equally good `restrictTo` candidates go to the one listed first.
 */
export function unify<T extends (BaseData | UnknownData)[] | []>(
  inTypes: T,
  restrictTo?: BaseData[],
): { [K in keyof T]: BaseData } | undefined {
  if (isIdentityConversion(inTypes, restrictTo)) {
    return [...inTypes] as { [K in keyof T]: BaseData };
  }

  if (inTypes.some((type) => type === UnknownData)) {
    return undefined;
  }

  const conversion = getBestConversion(inTypes as BaseData[], restrictTo);
  if (!conversion) {
    return undefined;
  }

  return inTypes.map((type) => (isVec(type) || isMat(type) ? type : conversion.targetType)) as {
    [K in keyof T]: BaseData;
  };
}

/**
 * Unifies input types to a common type.
 * Unlike `unify`, it does not allow implicit conversions.
 * Ties between equally good `restrictTo` candidates go to the one listed first.
 */
export function unifyStrict<T extends (BaseData | UnknownData)[] | []>(
  inTypes: T,
  restrictTo?: BaseData[],
): { [K in keyof T]: BaseData } | undefined {
  if (inTypes.some((type) => type === UnknownData)) {
    return undefined;
  }

  const uniqueTargetTypes = uniqueUndecorated((restrictTo || inTypes) as BaseData[]);
  const conversion = findBestType(inTypes as BaseData[], uniqueTargetTypes, false);
  if (!conversion) {
    return undefined;
  }

  return inTypes.map((type) => (isVec(type) || isMat(type) ? type : conversion.targetType)) as {
    [K in keyof T]: BaseData;
  };
}

export function convertToCommonType<T extends Snippet[]>(
  ctx: ResolutionCtx,
  values: T,
  restrictTo?: BaseData[],
  verbose = true,
): T | undefined {
  // Plain loops instead of `.map`: this runs for most expressions, and `.map` is measurably
  // slower on JavaScriptCore. The arrays are created with their final length, since growing an
  // empty array allocates room for more elements than these ever have.
  // oxlint-disable-next-line unicorn/no-new-array -- exact length up front, push over-allocates
  const types = new Array<BaseData>(values.length);
  for (let i = 0; i < values.length; i++) {
    const dataType = (values[i] as Snippet).dataType;
    if (dataType === UnknownData) {
      return undefined;
    }
    types[i] = dataType;
  }

  // Calling convertToCommonType with an empty restrictTo array
  // prevents any conversions from being made. If you intend to allow
  // all conversions, pass undefined instead. If this was intended call
  // the function conditionally since the result will always be undefined.
  invariant(
    !(Array.isArray(restrictTo) && restrictTo.length === 0),
    "Internal error, expected 'restrictTo' to not be an empty array.",
  );

  if (isIdentityConversion(types, restrictTo)) {
    return values;
  }

  const conversion = getBestConversion(types, restrictTo);
  if (!conversion) {
    return undefined;
  }

  if (DEV && verbose && conversion.hasImplicitConversions) {
    logger.warn(
      'implicit-conversion',
      `Implicit conversions from [\n${values
        .map((v) => `  ${stringifySnippet(v)}: ${safeStringify(v.dataType)}`)
        .join(',\n')}\n] to ${conversion.targetType.type} are supported, but not recommended.
Consider using explicit conversions instead.`,
    );
  }

  // oxlint-disable-next-line unicorn/no-new-array -- exact length up front, push over-allocates
  const converted = new Array<Snippet>(values.length);
  for (let i = 0; i < values.length; i++) {
    const action = conversion.actions[i];
    invariant(action, 'Action should not be undefined');
    converted[i] = applyActionToSnippet(
      ctx,
      values[i] as Snippet,
      action,
      conversion.targetType,
      verbose,
    );
  }
  return converted as T;
}

export function tryConvertSnippet(
  ctx: ResolutionCtx,
  snippet: Snippet,
  targetDataTypes: BaseData | BaseData[],
  verbose = true,
): Snippet {
  const { value, dataType, origin, possibleSideEffects } = snippet;

  if (!Array.isArray(targetDataTypes) || targetDataTypes.length === 1) {
    const target = (
      Array.isArray(targetDataTypes) ? targetDataTypes[0] : targetDataTypes
    ) as AnyWgslData;

    if (target === dataType) {
      // Nothing to convert, and snippets are immutable, so there's no need for a copy
      return snippet;
    }

    if (dataType === UnknownData) {
      // Commit unknown to the expected type.
      return isResolved(snippet)
        ? withDataType(target, snippet)
        : ctx.resolveSnippet(snip(value, target, origin, possibleSideEffects));
    }
  }

  const targets = Array.isArray(targetDataTypes) ? targetDataTypes : [targetDataTypes];
  const converted = convertToCommonType(ctx, [snippet], targets, verbose);
  if (converted) {
    return converted[0] as Snippet;
  }

  throw new WgslTypeError(
    `Cannot convert '${stringifySnippet(snippet)}' of type '${String(
      dataType,
    )}' to any of the target types: [${targets.map((t) => t.type).join(', ')}]`,
  );
}

export function convertStructValues(
  ctx: ResolutionCtx,
  structType: WgslStruct,
  values: Record<string, Snippet>,
): Snippet[] {
  return Object.entries(structType.propTypes).map(([key, targetType]) => {
    const val = values[key];
    if (!val) {
      throw new Error(`Missing property ${key}`);
    }

    const converted = convertToCommonType(ctx, [val], [targetType]);
    return converted?.[0] ?? val;
  });
}
