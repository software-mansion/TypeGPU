import { getName, wgsir as ir, type ResolutionCtx } from 'typegpu/~internal';
import type { d } from 'typegpu';

/** The WebGL resource each declaration was resolved from, for the root to bind */
const resources = new WeakMap<ir.RootNode, object>();

export function resourceOf(node: ir.RootNode): object | undefined {
  return resources.get(node);
}

/** The declaration of a uniform, texture or sampler of the WebGL root */
export function declare(
  ctx: ResolutionCtx,
  resource: object,
  schema: d.BaseData,
  space: 'uniform' | 'handle',
): ir.GlobalVarDecl {
  const node: ir.GlobalVarDecl = [
    ir.globalVarKind,
    ctx.resolveType(schema),
    getName(resource),
    undefined,
    [],
    space,
    undefined,
  ];
  resources.set(node, resource);
  return node;
}
