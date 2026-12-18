import { DEV } from '../../shared/env.ts';
import type { BaseData } from '../../data/wgslTypes.ts';
import type { ResolutionCtx } from '../../types.ts';
import * as ir from '../../wgsir/index.ts';
import { forEachChild } from '../../wgsir/meta.ts';
import { extensionsSlot, schemaReadProbe, type RawScope } from './effects.ts';

export function resolveData(ctx: ResolutionCtx, schema: BaseData): ir.TypeNode {
  const node = ir.nodeOf(schema);
  if (node === undefined) {
    throw new Error(`${schema.type} has no representation in WGSL`);
  }

  // A buffer can only be a whole variable or the pointee of a pointer.
  const type = typeof node === 'object' && node[0] === ir.ptrKind ? node[2] : node;
  if (
    typeof type === 'object' &&
    type[0] === ir.bufferKind &&
    typeof type[1] === 'number' &&
    type[1] % 4 !== 0 &&
    !ctx.readSlot(extensionsSlot).includes('f16')
  ) {
    throw new Error(
      `d.buffer(${type[1]}) needs the 'f16' extension${DEV ? ', without it buffer sizes have to be a multiple of 4.' : '.'}`,
    );
  }
  ctx.report(schemaReadProbe, schema);
  return node;
}

/**
 * A template can spell a member's type by name when it imports the enclosing struct.
 * Reserving that spelling would rename the member type and leave a dangling reference.
 * Only consider unbound tokens. A local or declaration of the same name still wins.
 */
export function templateNames({ node, free, fixed }: RawScope): ReadonlySet<string> | undefined {
  if (!fixed || !free.size || node[0] !== ir.rawDeclKind || node[2] !== undefined) return fixed;
  const types = new Set<ir.TypeNode>();
  const addType = (child: ir.Node) => {
    if (typeof child === 'object' && ir.isType(child)) types.add(child);
  };
  forEachChild(node, addType);
  if (!types.size) return fixed;
  const unbound = new Set(free.values());
  let result: Set<string> | undefined;
  for (const type of types) {
    if (typeof type !== 'object') continue;
    if (type[0] === ir.structKind) {
      const hint = type[1];
      if (hint && unbound.has(hint)) (result ??= new Set(fixed)).delete(hint);
    }
    forEachChild(type, addType);
  }
  return result ?? fixed;
}
