import { schemaReadProbe } from '../core/resolve/effects.ts';
import { forEachChild } from '../wgsir/meta.ts';
import { INTERNAL_createPtr } from '../data/ptr.ts';
import { arrayOf } from '../data/array.ts';
import { undecorate } from '../data/dataTypes.ts';
import { mat2x2f, mat3x3f, mat4x4f } from '../data/matrix.ts';
import { abstractFloat, abstractInt, bool, f16, f32, i32, u32 } from '../data/numeric.ts';
import { vecTypeToConstructor } from '../data/vector.ts';
import {
  type AnyWgslData,
  type BaseData,
  isPtr,
  isWgslArray,
  isWgslData,
  isWgslStruct,
} from '../data/wgslTypes.ts';
import type { ResolutionCtx } from '../types.ts';
import * as ir from '../wgsir/index.ts';
import { isArray, isMatrix, isVector } from '../wgsir/typing.ts';

/** Public reflection and log decoding need the JS schema, including the identity of user types. */
export function publicSchema(ctx: ResolutionCtx, type: ir.TypeNode): AnyWgslData | undefined {
  switch (type) {
    case ir.abstractFloat:
      return abstractFloat;
    case ir.abstractInt:
      return abstractInt;
    case ir.f16:
      return f16;
    case ir.f32:
      return f32;
    case ir.i32:
      return i32;
    case ir.u32:
      return u32;
    case ir.bool:
      return bool;
  }
  if (isVector(type)) {
    return Object.values(vecTypeToConstructor).find((schema) => ir.nodeOf(schema) === type);
  }
  if (isMatrix(type)) {
    return [mat2x2f, mat3x3f, mat4x4f].find((schema) => ir.nodeOf(schema) === type);
  }

  // Follow the schemas read by this item, including schemas of members. A structurally
  // identical array from a different producer must not replace the original schema.
  const candidates = new Set<BaseData>(ctx.rootEffects.get(schemaReadProbe));
  for (const candidate of candidates) {
    const schema = undecorate(candidate);
    if (!isWgslData(schema)) continue;
    if (ir.nodeOf(schema) === type) return schema;
    if (isWgslStruct(schema)) {
      for (const field of Object.values(schema.propTypes)) candidates.add(field);
    } else if (isWgslArray(schema)) candidates.add(schema.elementType);
    else if (isPtr(schema)) candidates.add(schema.inner);
  }
  // An array literal can have an inferred type without a schema supplied by the user.
  // Buffer views and explicit references likewise produce their own pointer types.
  if (
    typeof type === 'object' &&
    (type[0] === ir.ptrKind || (isArray(type) && typeof type[2] === 'number'))
  ) {
    let inner: AnyWgslData | undefined;
    forEachChild(type, (child) => {
      if (ir.isType(child)) inner = publicSchema(ctx, child);
    });
    if (!inner) return undefined;
    if (type[0] === ir.ptrKind) {
      return INTERNAL_createPtr(type[1], inner, type[3] === 'read_write' ? 'read-write' : type[3]);
    }
    return arrayOf(inner, type[2] as number);
  }
  return undefined;
}
