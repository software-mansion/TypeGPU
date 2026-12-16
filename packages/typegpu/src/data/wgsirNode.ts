import * as wgsir from '../wgsir/index.ts';
import { assertExhaustive } from '../shared/utilityTypes.ts';
import type { AnyAttribute } from './attributes.ts';
import { isLooseDecorated } from './dataTypes.ts';
import { isDecorated } from './wgslTypes.ts';
import type { Probe } from '../core/resolve/probe.ts';

interface CachedNode {
  readonly node: wgsir.TypeNode;
  generation: number;
  /**
   * The id of the frame the node was last read in, see `readNodesInto`. Nodes without a struct
   * in them have no name hint to refresh, so they're never reported (-1).
   */
  frame: number;
}

function holdsStruct(node: wgsir.TypeNode): boolean {
  let type = node;
  while (typeof type === 'object') {
    const kind = type[0];
    if (kind === wgsir.structKind) {
      return true;
    }
    if (kind === wgsir.arrayKind || kind === wgsir.arrayExprKind || kind === wgsir.atomicKind) {
      type = type[1];
    } else if (kind === wgsir.ptrKind) {
      type = type[2];
    } else {
      return false;
    }
  }
  return false;
}

/**
 * The probe frame of the item being generated (`ProbeFrame` of the resolution context), which
 * collects every schema whose lazily computed node was read. Typed structurally, so that schemas
 * don't depend on resolution code.
 */
interface SchemaReads {
  report(probe: Probe<object>, payload: object): void;
}

/**
 * Schemas read while generating an item. Replayed when the cached item is reused, so that the
 * resolution reusing it reads them again (refreshing their name hints, see
 * {@link defineLazyWgsirNode}) even though it never generates the code that read them.
 */
export const schemaReadProbe = {} as Probe<object>;

let readFrame: SchemaReads | undefined;
/** Changes with every call of `readNodesInto`, so that each schema is reported once per frame */
let readFrameId = 0;

/** Reports reads of lazily computed nodes to `frame` from now on, returns the previous frame */
export function readNodesInto(frame: SchemaReads | undefined): SchemaReads | undefined {
  const previous = readFrame;
  readFrame = frame;
  readFrameId++;
  return previous;
}

const $cachedNode = Symbol('typegpu:wgsir-node');
/** For schemas that can't hold the cache themselves (e.g. frozen ones) */
const cachedNodesOfSealed = new WeakMap<object, CachedNode>();

let currentGeneration = 0;

/**
 * Called by every resolution before generating anything, so that name hints of lazily computed
 * nodes are read from their schemas again (see {@link defineLazyWgsirNode}).
 */
export function startGeneration(): void {
  currentGeneration++;
}

/**
 * Defines a lazily computed `'~wgsir'` getter on `target` (an instance or a shared prototype).
 *
 * Used by schemas whose IR depends on other schemas (e.g. structs, arrays, pointers). The node
 * is computed on first access and cached, so that each schema has exactly one node, unless it
 * couldn't be computed (e.g. a nested schema has no IR representation), in which case
 * `undefined` is returned.
 *
 * Structs can be named after their node was first computed, so the first access during each
 * resolution computes the node again and copies the name hint into the cached node. Computing it
 * reads the nodes of nested schemas, which refreshes them too.
 *
 * The property is non-enumerable and intentionally left out of the public schema types.
 */
export function defineLazyWgsirNode<T extends object>(
  target: T,
  compute: (schema: T) => wgsir.TypeNode | undefined,
): void {
  Object.defineProperty(target, '~wgsir', {
    configurable: true,
    get(this: T & { [$cachedNode]?: CachedNode }) {
      const cached = this[$cachedNode] ?? cachedNodesOfSealed.get(this);

      if (cached === undefined) {
        const node = compute(this);
        if (node !== undefined) {
          const hinted = holdsStruct(node);
          if (hinted) {
            readFrame?.report(schemaReadProbe, this);
          }
          const entry: CachedNode = {
            node,
            generation: currentGeneration,
            frame: hinted ? readFrameId : -1,
          };
          if (Object.isExtensible(this)) {
            Object.defineProperty(this, $cachedNode, { value: entry });
          } else {
            cachedNodesOfSealed.set(this, entry);
          }
        }
        return node;
      }

      if (
        (cached.frame === readFrameId || cached.frame === -1) &&
        cached.generation === currentGeneration
      ) {
        return cached.node;
      }
      if (cached.frame !== readFrameId && cached.frame !== -1) {
        cached.frame = readFrameId;
        readFrame?.report(schemaReadProbe, this);
      }
      if (cached.generation !== currentGeneration) {
        cached.generation = currentGeneration;
        const fresh = compute(this);
        const node = cached.node;
        if (
          fresh !== undefined &&
          typeof node === 'object' &&
          node[0] === wgsir.structKind &&
          typeof fresh === 'object' &&
          fresh[0] === wgsir.structKind
        ) {
          // Nodes are mutable while generating, the readonly is for consumers
          (node as unknown as unknown[])[1] = fresh[1];
        }
      }
      return cached.node;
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
