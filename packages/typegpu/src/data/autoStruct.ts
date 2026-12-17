import * as ir from '../wgsir/index.ts';
import * as typing from '../wgsir/typing.ts';
import { addMember, closeStruct, isOpenStruct, openStruct } from '../wgsir/typeNodes.ts';
import { validateProp } from '../nameUtils.ts';
import { $internal, $repr, $resolve } from '../shared/symbols.ts';
import type { ResolutionCtx, SelfResolvable } from '../types.ts';
import { getName, setName } from '../shared/meta.ts';
import { interpolate, isBuiltin, location } from './attributes.ts';
import { getCustomLocation } from './dataTypes.ts';
import { f16, f32, i32, u32 } from './numeric.ts';
import { INTERNAL_createStruct } from './struct.ts';
import * as vec from './vector.ts';
import { attributesOf } from './wgsirNode.ts';
import type { BaseData, FlatInterpolatableData, WgslStruct } from './wgslTypes.ts';

/** A member an auto-struct can have: its type and its IO attributes (`@builtin`, `@location`, ...) */
export interface AutoMember {
  readonly type: ir.TypeNode;
  readonly attributes: readonly ir.AttributeNode[];
}

export interface AutoProp {
  /** The member's name in WGSL, the key without `$` */
  readonly prop: string;
  readonly type: ir.TypeNode;
}

/**
 * The inputs or outputs of an entry function without a shell (`root.createRenderPipeline` with
 * plain functions), found while its body is generated. Its node is an open struct
 * (`wgsir/typeNodes.ts`): expressions hold it right away, members are added as the body accesses
 * or returns them, and `complete()` assigns locations and closes it once the body is done.
 *
 * Non-builtin members have the same name in WGSL as in JS, so locations can be matched between
 * the vertex output and the fragment input.
 */
export class AutoStruct implements BaseData, SelfResolvable {
  // Prototype properties
  declare [$internal]: Record<string, never>;
  declare type: 'auto-struct';

  // Type-tokens, not available at runtime
  declare readonly [$repr]: Record<string, unknown>;
  // ---

  readonly #validProps: Record<string, BaseData | AutoMember>;
  /** js key -> allocated member, in order of allocation */
  readonly #allocated = new Map<string, AutoProp & AutoMember>();
  readonly #usedWgslKeys = new Set<string>();
  readonly #locations: Record<string, number> | undefined;
  readonly #typeForExtraProps: BaseData | undefined;
  readonly #autoInterpolateIntegers: boolean;
  /** js key -> the schema a member was read from (builtins, vertex attributes) */
  readonly #schemas = new Map<string, BaseData>();
  #node: ir.StructTypeNode | undefined;
  #struct: WgslStruct | undefined;

  static {
    AutoStruct.prototype[$internal] = {};
    AutoStruct.prototype.type = 'auto-struct';
  }

  /**
   * @param validProps members the struct may have, by JS key: schemas (builtins, vertex
   *   attributes) or members already known as nodes (varyings read off a vertex function).
   * @param typeForExtraProps the type of any other key, `undefined` to reject them.
   */
  constructor(
    validProps: Record<string, BaseData | AutoMember>,
    typeForExtraProps: BaseData | undefined,
    locations?: Record<string, number>,
    autoInterpolateIntegers = false,
  ) {
    this.#validProps = validProps;
    this.#typeForExtraProps = typeForExtraProps;
    this.#locations = locations;
    this.#autoInterpolateIntegers = autoInterpolateIntegers;
  }

  /** The struct's node: open until `complete()` */
  get node(): ir.StructTypeNode {
    return (this.#node ??= openStruct(getName(this)));
  }

  /** Whether `complete()` ran */
  get isComplete(): boolean {
    return this.#node !== undefined && !isOpenStruct(this.#node);
  }

  /**
   * Used for accessing builtins, varyings and attributes in code. `undefined` for a key the
   * struct can't have.
   */
  accessProp(key: string): AutoProp | undefined {
    const allocated = this.#allocated.get(key);
    if (allocated) {
      return allocated;
    }
    // If the prop is not found in validProps, we consider it an extra property
    const known = this.#validProps[key] ?? this.#typeForExtraProps;
    if (!known) {
      return undefined;
    }
    if (isAutoMember(known)) {
      return this.provideProp(key, known.type, known.attributes);
    }
    const alloc = this.provideProp(key, ir.nodeOf(known) as ir.TypeNode, ioAttributesOf(known));
    this.#schemas.set(key, known);
    return alloc;
  }

  /** Used for providing new varyings, whose type is inferred from the value. */
  provideProp(
    key: string,
    type: ir.TypeNode,
    attributes: readonly ir.AttributeNode[] = [],
  ): AutoProp {
    let alloc = this.#allocated.get(key);
    if (!alloc) {
      if (this.isComplete) {
        throw new Error(`Cannot add '${key}' to ${String(this)}, its members are already known`);
      }
      const wgslKey = key.replaceAll('$', '');
      if (this.#usedWgslKeys.has(wgslKey)) {
        throw new Error(
          `Property name '${wgslKey}' causes naming clashes. Choose a different name.`,
        );
      }
      const result = validateProp(wgslKey);
      if (!result.success) {
        throw new Error(`Invalid property key '${key}'${result.error ? `: ${result.error}` : ''}`);
      }

      this.#usedWgslKeys.add(wgslKey);
      alloc = { prop: wgslKey, type, attributes };
      this.#allocated.set(key, alloc);
    }
    return alloc;
  }

  /** Members in WGSL order (order of allocation), before locations are assigned */
  get props(): readonly AutoProp[] {
    return [...this.#allocated.values()];
  }

  /**
   * Gives every member that isn't a builtin a location (its own, the matched-up one, or the
   * next free one), flat interpolation to integers when asked to, and closes the node.
   */
  complete(): ir.StructTypeNode {
    const node = this.node;
    if (!isOpenStruct(node)) {
      return node;
    }
    const locations = this.#locations ?? {};
    const used = new Set<number>(Object.values(locations));
    for (const { attributes } of this.#allocated.values()) {
      const location = locationOf(attributes);
      if (location !== undefined) used.add(location);
    }

    let next = 0;
    const taken = new Map<number, string>();
    for (const { prop, type, attributes } of this.#allocated.values()) {
      let attrs = attributes;
      const builtin = attrs.some((a) => ir.kindOf(a) === ir.builtinKind);
      if (
        this.#autoInterpolateIntegers &&
        !builtin &&
        !attrs.some((a) => ir.kindOf(a) === ir.interpolateKind) &&
        isIntegerLike(type)
      ) {
        attrs = [...attrs, [ir.interpolateKind, 'flat']];
      }
      if (!builtin && locationOf(attrs) === undefined) {
        let location = locations[prop];
        if (location === undefined) {
          while (used.has(next)) next++;
          location = next++;
        }
        attrs = [[ir.locationKind, location], ...attrs];
      }
      const location = locationOf(attrs);
      if (location !== undefined) {
        const other = taken.get(location);
        if (other !== undefined) {
          throw new Error(
            `Location '${location}' is used by multiple keys: '${other}', '${prop}'.`,
          );
        }
        taken.set(location, prop);
      }
      addMember(node, [prop, type, attrs]);
    }
    return closeStruct(node);
  }

  /**
   * The completed struct as a schema, for the pipeline to match vertex attributes and color
   * targets by location. Not used in generation: code reads `node`.
   */
  get completeStruct(): WgslStruct {
    if (this.#struct) {
      return this.#struct;
    }
    const node = this.complete();
    const members = node[2] as readonly ir.StructMemberNode[];
    const keys = [...this.#allocated.keys()];
    const props: Record<string, BaseData> = {};
    members.forEach(([prop, type, attributes], i) => {
      const key = keys[i] as string;
      props[prop] = schemaWithAttributes(
        this.#schemas.get(key) ?? schemaOfIoType(type),
        attributes,
      );
    });
    this.#struct = INTERNAL_createStruct(props, /* isAbstruct */ false);
    const name = getName(this);
    if (name) {
      setName(this.#struct, name);
    }
    return this.#struct;
  }

  [$resolve](_ctx: ResolutionCtx): ir.StructTypeNode {
    return this.node;
  }

  toString(): string {
    return `auto-struct:${getName(this) ?? '<unnamed>'}`;
  }
}

let ioSchemas: [ir.TypeNode, BaseData][] | undefined;

/** The schema of a type an entry point's input or output can have: a scalar or a vector */
function schemaOfIoType(type: ir.TypeNode): BaseData {
  ioSchemas ??= [
    f32,
    f16,
    i32,
    u32,
    vec.vec2f,
    vec.vec3f,
    vec.vec4f,
    vec.vec2h,
    vec.vec3h,
    vec.vec4h,
    vec.vec2i,
    vec.vec3i,
    vec.vec4i,
    vec.vec2u,
    vec.vec3u,
    vec.vec4u,
  ].map((schema) => [ir.nodeOf(schema) as ir.TypeNode, schema]);
  const found = ioSchemas.find(([t]) => typing.typesEqual(t, type));
  if (!found) {
    throw new Error(`Type ${String(type)} cannot be an entry point's input or output`);
  }
  return found[1];
}

function schemaWithAttributes(schema: BaseData, attributes: readonly ir.AttributeNode[]): BaseData {
  if (isBuiltin(schema)) {
    return schema;
  }
  let result = schema;
  const loc = locationOf(attributes);
  if (loc !== undefined && getCustomLocation(result) !== loc) {
    result = location(loc, result);
  }
  const flat = attributes.some((a) => typeof a === 'object' && a[0] === ir.interpolateKind);
  if (flat && !attributesOf(schema).some((a) => ir.kindOf(a) === ir.interpolateKind)) {
    result = interpolate('flat', result as FlatInterpolatableData);
  }
  return result;
}

function isAutoMember(value: BaseData | AutoMember): value is AutoMember {
  return 'attributes' in value && Array.isArray((value as AutoMember).attributes);
}

const ioAttributeKinds = [ir.locationKind, ir.builtinKind, ir.interpolateKind, ir.invariant];

/** The attributes of a schema that belong to an entry point's input or output */
export function ioAttributesOf(schema: unknown): ir.AttributeNode[] {
  return attributesOf(schema).filter((a) => ioAttributeKinds.includes(ir.kindOf(a)));
}

function locationOf(attributes: readonly ir.AttributeNode[]): number | undefined {
  for (const a of attributes) {
    if (typeof a === 'object' && a[0] === ir.locationKind && typeof a[1] === 'number') {
      return a[1];
    }
  }
  return undefined;
}

function isIntegerLike(type: ir.TypeNode): boolean {
  const component = typing.componentOf(type) ?? type;
  return component === ir.i32 || component === ir.u32;
}
