import * as ir from '../wgsir/index.ts';
import * as typing from '../wgsir/typing.ts';
import { addMember, closeStruct, isOpenStruct, openStruct } from '../wgsir/typeNodes.ts';
import { validateProp } from '../nameUtils.ts';
import { getName } from '../shared/meta.ts';
import { DEV } from '../shared/env.ts';
import { $internal, $repr, $resolve } from '../shared/symbols.ts';
import type { ResolutionCtx, SelfResolvable } from '../types.ts';
import { assignLocations, ioAttributesOf } from '../core/function/ioSchema.ts';
import type { BaseData } from './wgslTypes.ts';

/** A member an auto-struct can have: its type and its IO attributes (`@builtin`, `@location`, ...) */
export interface AutoMember {
  readonly type: ir.TypeNode;
  readonly attributes: readonly ir.AttributeNode[];
}

export interface AutoProp {
  /** The member's name in WGSL, the key without `$` */
  readonly prop: string;
  readonly key: string;
  readonly type: ir.TypeNode;
}

/**
 * The inputs or outputs of an entry function without a shell (`root.createRenderPipeline` with
 * plain functions), found while its body is generated. Its node is an open struct
 * (`wgsir/typeNodes.ts`): expressions hold it right away, members are added as the body accesses
 * or returns them, and `complete()` assigns locations and closes it once the body is done.
 *
 * Stage matching uses the original JavaScript key even if WGSL requires a different spelling.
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
  readonly #usedWgslKeys = DEV ? new Set<string>() : undefined;
  readonly #locations: Record<string, number> | undefined;
  readonly #typeForExtraProps: BaseData | undefined;
  readonly #autoInterpolateIntegers: boolean;
  #node: ir.StructTypeNode | undefined;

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
    const known = Object.hasOwn(this.#validProps, key)
      ? this.#validProps[key]
      : this.#typeForExtraProps;
    if (!known) {
      return undefined;
    }
    const member = isAutoMember(known)
      ? known
      : { type: ir.nodeOf(known) as ir.TypeNode, attributes: ioAttributesOf(known) };
    return this.provideProp(key, member.type, member.attributes);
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
        throw new Error(
          DEV
            ? `Cannot add '${key}' to ${String(this)}, its members are already known`
            : 'Struct already complete',
        );
      }
      const wgslKey = key.replaceAll('$', '');
      // Two members of one name: WGSL rejects the struct, or the returned object has a duplicate key
      if (DEV && this.#usedWgslKeys?.has(wgslKey)) {
        throw new Error(
          `Property name '${wgslKey}' causes naming clashes. Choose a different name.`,
        );
      }
      const result = validateProp(wgslKey);
      if (!result.success) {
        throw new Error(
          DEV
            ? `Invalid property key '${key}'${result.error ? `: ${result.error}` : ''}`
            : 'Invalid property key',
        );
      }

      if (DEV) this.#usedWgslKeys?.add(wgslKey);
      alloc = { key, prop: wgslKey, type, attributes };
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
    const members = [...this.#allocated.values()];
    const assigned = assignLocations(
      members.map(({ key, prop, type, attributes }) => [
        key,
        attributes,
        isIntegerLike(type),
        prop,
      ]),
      this.#locations ?? {},
      this.#autoInterpolateIntegers,
    );
    members.forEach(({ prop, type, attributes }, i) => {
      const [at, flat] = assigned[i] as [number | undefined, boolean];
      let attrs = flat ? [...attributes, [ir.interpolateKind, 'flat'] as const] : attributes;
      if (at !== undefined) attrs = [[ir.locationKind, at], ...attrs];
      addMember(node, [prop, type, attrs]);
    });
    return closeStruct(node);
  }

  [$resolve](_ctx: ResolutionCtx): ir.StructTypeNode {
    return this.node;
  }

  toString(): string {
    return `auto-struct:${getName(this) ?? '<unnamed>'}`;
  }
}

function isAutoMember(value: BaseData | AutoMember): value is AutoMember {
  return 'attributes' in value && Array.isArray(value.attributes);
}

function isIntegerLike(type: ir.TypeNode): boolean {
  const component = typing.componentOf(type) ?? type;
  return component === ir.i32 || component === ir.u32;
}
