import type { AnyData } from '../../data/dataTypes.ts';
import type { BaseData } from '../../data/wgslTypes.ts';
import { getName } from '../../shared/meta.ts';
import type { ResolutionCtx } from '../../types.ts';
import * as ir from '../../wgsir/index.ts';
import { forEachChild } from '../../wgsir/meta.ts';
import { extensionsSlot, schemaReadProbe, type RawScope } from './effects.ts';
import type { ProbeSets } from './probe.ts';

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
      `d.buffer(${type[1]}) needs the 'f16' extension, without it buffer sizes have to be a multiple of 4.`,
    );
  }
  ctx.report(schemaReadProbe, schema);
  return node;
}

/**
 * Snapshot late names without changing the identity or contents of any cached node.
 * A schema read can cover a whole DAG, including schemas whose own getters were
 * skipped because a parent was cached. Visit each schema only once.
 */
export function structNamesOf(effects: ProbeSets): ir.Module['structNames'] {
  const schemas = new Set(effects.get(schemaReadProbe));
  let names: Map<ir.StructTypeNode, string> | undefined;
  for (const schema of schemas) {
    const data = schema as AnyData;
    switch (data.type) {
      case 'struct':
      case 'unstruct': {
        const node = ir.nodeOf(data);
        if (typeof node !== 'object' || node[0] !== ir.structKind) break;
        const name = getName(data);
        if (name !== undefined && name !== node[1]) {
          (names ??= new Map()).set(node, name);
        }
        for (const member of Object.values(data.propTypes)) schemas.add(member);
        break;
      }
      case 'array':
      case 'disarray':
        schemas.add(data.elementType);
        break;
      case 'ptr':
      case 'decorated':
      case 'loose-decorated':
        schemas.add(data.inner);
        break;
    }
  }
  return names;
}

/**
 * A template can spell a member's type by name when it imports the enclosing struct.
 * Reserving that spelling would rename the member type and leave a dangling reference.
 * Only consider unbound tokens. A local or declaration of the same name still wins.
 */
export function templateNames(
  { node, free, fixed }: RawScope,
  names: ir.Module['structNames'],
): ReadonlySet<string> | undefined {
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
      const hint = names?.get(type) ?? type[1];
      if (hint && unbound.has(hint)) (result ??= new Set(fixed)).delete(hint);
    }
    forEachChild(type, addType);
  }
  return result ?? fixed;
}
