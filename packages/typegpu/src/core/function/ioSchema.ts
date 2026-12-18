import { DEV } from '../../shared/env.ts';
import {
  type Decorate,
  type HasCustomLocation,
  type IsBuiltin,
  interpolate,
  location,
} from '../../data/attributes.ts';
import { isBuiltin } from '../../data/attributes.ts';
import { getCustomLocation, isData } from '../../data/dataTypes.ts';
import { INTERNAL_createStruct } from '../../data/struct.ts';
import {
  type BaseData,
  type FlatInterpolatableData,
  isDecorated,
  isInteger,
  isIntegerVec,
  isInterpolateAttrib,
  isVoid,
  type Location,
  type WgslStruct,
} from '../../data/wgslTypes.ts';
import type { SeparatedEntryArgs } from './fnTypes.ts';
import * as ir from '../../wgsir/index.ts';
import { attributesOf } from '../../data/wgsirNode.ts';

export type WithLocations<T extends Record<string, BaseData>> = {
  [Key in keyof T]: IsBuiltin<T[Key]> extends true
    ? T[Key]
    : HasCustomLocation<T[Key]> extends true
      ? T[Key]
      : Decorate<T[Key], Location>;
};

export type IOLayoutToSchema<T> = T extends BaseData
  ? HasCustomLocation<T> extends true
    ? T
    : Decorate<T, Location<0>>
  : T extends Record<string, BaseData>
    ? WgslStruct<WithLocations<T>>
    : T extends { type: 'void' }
      ? void
      : never;

/**
 * Assigns locations to members.
 * The priority of assigned location is as follows:
 * - location already present in member,
 * - location provided in `locations`,
 * - a free number.
 *
 * Assumes `locations` are consistent with already decorated `members`,
 * throws if a location is repeated.
 */
export function withLocations<T extends BaseData>(
  members: Record<string, T> | undefined,
  locations: Record<string, number> = {},
  autoInterpolateIntegers = false,
): Record<string, BaseData> {
  const entries = Object.entries(members ?? {});
  const assigned = assignLocations(
    entries.map(([key, member]) => [key, ioAttributesOf(member), isIntegerData(member)]),
    locations,
    autoInterpolateIntegers,
  );
  return Object.fromEntries(
    entries.map(([key, member], i) => {
      const [at, flat] = assigned[i] as [number | undefined, boolean];
      const interpolated: BaseData = flat
        ? interpolate('flat', member as BaseData as FlatInterpolatableData)
        : member;
      return [key, at === undefined ? interpolated : location(at, interpolated)];
    }),
  );
}

/**
 * The rules of `withLocations` on IO attributes, shared with automatic IO structs. A member is
 * its key, its IO attributes, whether its type is an integer scalar or vector, and the name
 * duplicates are reported by. Gives each member the location it gets (`undefined` when it has
 * one or is a builtin) and whether it gets flat interpolation: with `autoInterpolateIntegers`,
 * an integer that isn't a builtin and has no interpolation of its own.
 */
export function assignLocations(
  members: readonly (readonly [string, readonly ir.AttributeNode[], boolean, string?])[],
  locations: Record<string, number>,
  autoInterpolateIntegers: boolean,
): [number | undefined, boolean][] {
  let next = 0;
  const used = new Set<number>(Object.values(locations));
  for (const [, attributes] of members) {
    const own = locationOf(attributes);
    if (own !== undefined) used.add(own);
  }
  const taken = new Map<number, string>();
  return members.map(([key, attributes, integer, name = key]) => {
    const builtin = attributes.some((a) => ir.kindOf(a) === ir.builtinKind);
    const own = locationOf(attributes);
    let at: number | undefined;
    if (!builtin && own === undefined) {
      at = Object.hasOwn(locations, key) ? locations[key] : undefined;
      if (at === undefined) {
        while (used.has(next)) next++;
        at = next++;
      }
    }
    // WGSL rejects two members at one location, and so does WebGPU in vertex buffer layouts
    const location = DEV ? (own ?? at) : undefined;
    if (location !== undefined) {
      const other = taken.get(location);
      if (other !== undefined) {
        throw new Error(`Location '${location}' is used by multiple keys: '${other}', '${name}'.`);
      }
      taken.set(location, name);
    }
    return [
      at,
      autoInterpolateIntegers &&
        integer &&
        !builtin &&
        !attributes.some((a) => ir.kindOf(a) === ir.interpolateKind),
    ];
  });
}

/** The `@location` among `attributes`, if there is one */
export function locationOf(attributes: readonly ir.AttributeNode[]): number | undefined {
  for (const a of attributes) {
    if (typeof a === 'object' && a[0] === ir.locationKind && typeof a[1] === 'number') {
      return a[1];
    }
  }
  return undefined;
}

export function separateBuiltins(
  schema: Record<string, BaseData>,
  locations: Record<string, number> = {},
): SeparatedEntryArgs {
  const positionalArgs: SeparatedEntryArgs['positionalArgs'] = [];
  const dataFields: Record<string, BaseData> = {};

  for (const [key, type] of Object.entries(schema)) {
    if (isBuiltin(type)) {
      positionalArgs.push({ schemaKey: key, type });
    } else {
      dataFields[key] = type;
    }
  }

  const dataSchema =
    Object.keys(dataFields).length > 0
      ? INTERNAL_createStruct(withLocations(dataFields, locations), /* isAbstruct */ false)
      : undefined;

  return { dataSchema, positionalArgs };
}

export function separateAllAsPositional(schema: Record<string, BaseData>): SeparatedEntryArgs {
  const withLocs = withLocations(schema);
  const positionalArgs = Object.entries(withLocs).map(([key, type]) => ({ schemaKey: key, type }));
  return { dataSchema: undefined, positionalArgs };
}

export function createIoSchema<T extends BaseData | Record<string, BaseData>>(
  layout: T,
  locations: Record<string, number> = {},
  autoInterpolateIntegers = false,
) {
  if (isData(layout)) {
    if (isVoid(layout) || isBuiltin(layout)) {
      return layout as unknown as IOLayoutToSchema<T>;
    }

    return (
      getCustomLocation(layout) !== undefined ? layout : location(0, layout)
    ) as IOLayoutToSchema<T>;
  }

  return INTERNAL_createStruct(
    withLocations(layout as Record<string, BaseData>, locations, autoInterpolateIntegers),
    /* isAbstruct */ false,
  ) as IOLayoutToSchema<T>;
}

function isIntegerData(data: BaseData): boolean {
  const inner = isDecorated(data) ? data.inner : data;
  return isInteger(inner) || isIntegerVec(inner);
}

function needsFlatInterpolation(data: BaseData): boolean {
  return (
    !isBuiltin(data) &&
    !(isDecorated(data) && data.attribs.some(isInterpolateAttrib)) &&
    isIntegerData(data)
  );
}

/**
 * WGSL requires integer inter-stage values to be flat interpolated. Interpolation is only
 * inferred for shellless entry functions, so shells have to specify it explicitly.
 */
export function assertIntegerVaryingsInterpolated(
  layout: BaseData | Record<string, BaseData> | undefined,
  location: string,
) {
  if (layout === undefined || isData(layout)) {
    // A single value is either a builtin or a fragment output, neither are varyings
    return;
  }

  for (const [key, member] of Object.entries(layout)) {
    if (needsFlatInterpolation(member)) {
      throw new Error(
        `Integer value "${key}" in ${location} requires flat interpolation. Wrap its schema in d.interpolate('flat', ...) or d.interpolate('flat, either', ...).`,
      );
    }
  }
}

const ioAttributeKinds = [ir.locationKind, ir.builtinKind, ir.interpolateKind, ir.invariant];

/** The attributes of a schema that belong to an entry point's input or output */
export function ioAttributesOf(schema: unknown): ir.AttributeNode[] {
  return attributesOf(schema).filter((a) => ioAttributeKinds.includes(ir.kindOf(a)));
}
