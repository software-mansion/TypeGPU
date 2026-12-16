import * as wgsir from '../wgsir/index.ts';
import { assertExhaustive } from '../shared/utilityTypes.ts';
import type { AnyAttribute } from './attributes.ts';
import { isLooseDecorated } from './dataTypes.ts';
import { isDecorated } from './wgslTypes.ts';

/**
 * Defines a lazily computed `'~wgsir'` getter on `target` (an instance or a shared prototype).
 *
 * Used by schemas whose IR depends on other schemas (e.g. structs, arrays, pointers). Computing
 * the node on first access means that struct name hints have already been assigned by then. The
 * node is then cached on the instance, unless it couldn't be computed (e.g. a nested schema has
 * no IR representation), in which case `undefined` is returned.
 *
 * The property is non-enumerable and intentionally left out of the public schema types.
 */
export function defineLazyWgsirNode<T extends object>(
  target: T,
  compute: (schema: T) => wgsir.TypeNode | undefined,
): void {
  Object.defineProperty(target, '~wgsir', {
    configurable: true,
    get(this: T) {
      const node = compute(this);
      if (node !== undefined) {
        Object.defineProperty(this, '~wgsir', { value: node, configurable: true });
      }
      return node;
    },
  });
}

const noAttributes: readonly wgsir.AttributeNode[] = [];

/**
 * Collects the IR attributes of a (possibly decorated) schema, e.g. the `@align(16)` of
 * `d.align(16, d.vec3f)`. Decorated schemas share the node of their inner type, so attributes
 * have to be read off the schema by whatever holds it (struct members, and later function IO).
 */
export function attributesOf(schema: unknown): readonly wgsir.AttributeNode[] {
  return isDecorated(schema) || isLooseDecorated(schema)
    ? (schema.attribs as AnyAttribute[]).map(attributeNodeOf)
    : noAttributes;
}

/**
 * Builds a struct IR node, or returns `undefined` if any member has no IR representation.
 * Shared with `d.unstruct`, which resolves to a regular WGSL struct.
 *
 * `nameHint` is only a suggestion. Members typed as a struct reference that struct's node
 * directly, and the flattening process gives each distinct struct node a unique name.
 */
export function structNodeOf(
  nameHint: string | undefined,
  propTypes: Record<string, unknown>,
): wgsir.StructTypeNode | undefined {
  const members: wgsir.StructMemberNode[] = [];
  for (const [key, schema] of Object.entries(propTypes)) {
    const memberNode = wgsir.nodeOf(schema);
    if (memberNode === undefined) {
      return undefined;
    }
    members.push([key, memberNode, attributesOf(schema)]);
  }
  return [wgsir.structKind, nameHint, members];
}

/**
 * Builds an array IR node, or returns `undefined` if the element has no IR representation.
 * Shared with `d.disarrayOf`, which resolves to a regular WGSL array.
 */
export function arrayNodeOf(
  elementType: unknown,
  elementCount: number,
): wgsir.ArrayTypeNode | undefined {
  const elementNode = wgsir.nodeOf(elementType);
  return elementNode === undefined ? undefined : [wgsir.arrayKind, elementNode, elementCount];
}

/**
 * Converts a TypeGPU attribute (e.g. the result of `d.align(16, ...)`) into an IR attribute node.
 */
export function attributeNodeOf(attrib: AnyAttribute): wgsir.AttributeNode {
  switch (attrib.type) {
    case '@align':
      return [wgsir.alignKind, attrib.params[0]];
    case '@size':
      return [wgsir.sizeKind, attrib.params[0]];
    case '@location':
      return [wgsir.locationKind, attrib.params[0]];
    case '@interpolate': {
      // e.g. 'perspective, centroid'
      const [type, sampling] = attrib.params[0].split(', ') as [
        wgsir.InterpolationType,
        wgsir.InterpolationSampling?,
      ];
      return sampling === undefined
        ? [wgsir.interpolateKind, type]
        : [wgsir.interpolateKind, type, sampling];
    }
    case '@builtin':
      return [wgsir.builtinKind, attrib.params[0]];
    case '@invariant':
      return wgsir.invariant;
    default:
      return assertExhaustive(attrib, 'attributeNodeOf');
  }
}

/**
 * Returns the IR type node of a schema, or throws if the schema has no WGSL representation.
 * Attributes of decorated schemas aren't part of the node, see {@link attributesOf}.
 */
export function typeNodeOf(schema: unknown): wgsir.TypeNode {
  const node = wgsir.nodeOf(schema);
  if (node === undefined) {
    throw new Error(`'${String(schema)}' has no WGSL representation`);
  }
  return node;
}
