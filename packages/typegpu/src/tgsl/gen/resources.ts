import * as ir from '../../wgsir/index.ts';
import type { BaseData } from '../../data/wgslTypes.ts';
import type { TgpuBindGroupLayout } from '../../tgpuBindGroupLayout.ts';
import type { ResolutionCtx } from '../../types.ts';
import { layoutUseProbe } from '../../core/resolve/effects.ts';

// Work package `resources`: the global declarations of buffers, variables, constants,
// textures, samplers, the immediate, and their bindings.
//
// Bind group and binding numbers are per module (decision 7). A declaration holds `@group` and
// `@binding` attribute nodes without an index, and `Module.bindings` maps those nodes to numbers:
//
// - every variable of one bind group layout shares that layout's `@group` node (`groupOf`), and
//   its `@binding` carries the entry's index, which belongs to the layout, not to a module;
// - a fixed resource (catch-all group) gets one shared `@group` node (`catchallGroup`) and its own
//   `@binding` node without an index, numbered from `bindingUseProbe` when the module is
//   assembled.

const layoutGroups = new WeakMap<TgpuBindGroupLayout, ir.GroupAttributeNode>();

/** The `@group` node shared by every variable of `layout` */
export function groupOf(layout: TgpuBindGroupLayout): ir.GroupAttributeNode {
  let node = layoutGroups.get(layout);
  if (!node) {
    node = [ir.groupKind, undefined];
    layoutGroups.set(layout, node);
  }
  return node;
}

/** The `@group` node of the catch-all group, numbered per module */
export const catchallGroup: ir.GroupAttributeNode = [ir.groupKind, undefined];

export type BufferUsage = 'uniform' | 'readonly' | 'mutable';

/** The declaration of a buffer entry of a bind group layout. Reports the layout's use. */
export function laidOutBufferDecl(
  ctx: ResolutionCtx,
  layout: TgpuBindGroupLayout,
  bindingIndex: number,
  usage: BufferUsage,
  dataType: BaseData,
  nameHint: string | undefined,
): ir.GlobalVarDecl {
  ctx.report(layoutUseProbe, layout);
  return [
    ir.globalVarKind,
    ctx.resolveType(dataType),
    nameHint,
    undefined,
    [groupOf(layout), [ir.bindingKind, bindingIndex]],
    usage === 'uniform' ? 'uniform' : 'storage',
    usage === 'uniform' ? undefined : usage === 'readonly' ? 'read' : 'read_write',
  ];
}
