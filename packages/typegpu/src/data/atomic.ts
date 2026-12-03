import type { Infer, MemIdentity } from '../shared/repr.ts';
import { $internal } from '../shared/symbols.ts';
import {
  $gpuRepr,
  $memIdent,
  $repr,
  $validStorageSchema,
  $validUniformSchema,
  $validVertexSchema,
} from '../shared/symbols.ts';
import * as wgsir from '../wgsir/index.ts';
import type { Atomic, atomicI32, atomicU32, I32, U32, Vec2u } from './wgslTypes.ts';
import { defineLazyWgsirNode } from './wgsirNode.ts';

// ----------
// Public API
// ----------

/**
 * Marks a concrete integer type schema (u32, i32 or vec2u) as a WGSL atomic.
 *
 * `d.atomic(d.vec2u)` requires the 'atomic-vec2u-min-max' feature. It can only be used in
 * storage buffers, and only with `std.atomicStoreMin` and `std.atomicStoreMax`.
 *
 * @example
 * const atomicU32 = d.atomic(d.u32);
 * const atomicI32 = d.atomic(d.i32);
 * const atomicVec2u = d.atomic(d.vec2u);
 *
 * @param data Underlying type schema.
 */
export function atomic<TSchema extends U32 | I32 | Vec2u>(data: TSchema): Atomic<TSchema> {
  return new AtomicImpl(data);
}

// --------------
// Implementation
// --------------

class AtomicImpl<TSchema extends U32 | I32 | Vec2u> implements Atomic<TSchema> {
  readonly [$internal] = {};
  readonly type = 'atomic';
  readonly inner: TSchema;

  // Type-tokens, not available at runtime
  declare readonly [$repr]: Infer<TSchema>;
  declare readonly [$memIdent]: MemIdentity<TSchema>;
  declare readonly [$gpuRepr]: Atomic<TSchema>[typeof $gpuRepr];
  declare readonly [$validStorageSchema]: true;
  declare readonly [$validUniformSchema]: Atomic<TSchema>[typeof $validUniformSchema];
  declare readonly [$validVertexSchema]: Atomic<TSchema>[typeof $validVertexSchema];
  // ---

  constructor(inner: TSchema) {
    this.inner = inner;
  }
}

defineLazyWgsirNode(AtomicImpl.prototype, (atomic) => {
  const innerNode = wgsir.nodeOf(atomic.inner) as wgsir.AtomicTypeNode[1] | undefined;
  return innerNode === undefined ? undefined : [wgsir.atomicKind, innerNode];
});
