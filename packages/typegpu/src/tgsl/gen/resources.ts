import { constructKnown } from './construct.ts';
import { WgslTypeError } from '../../errors.ts';
import * as ir from '../../wgsir/index.ts';
import type { BaseData } from '../../data/wgslTypes.ts';
import type {
  LayoutMembership,
  TgpuBindGroupLayout,
  TgpuLayoutEntry,
} from '../../tgpuBindGroupLayout.ts';
import type { ResolutionCtx } from '../../types.ts';
import { getResolutionCtx } from '../../execMode.ts';
import { bindingUseProbe, layoutUseProbe } from '../../core/resolve/effects.ts';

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

/** A resource proxy reads the declaration in the active context, even when reused. */
export function resourceNode(resource: object): ir.ExprNode {
  return (getResolutionCtx() as ResolutionCtx).resolve(resource) as ir.ExprNode;
}

export function laidOutDecl(
  ctx: ResolutionCtx,
  { layout, idx }: LayoutMembership,
  usage: BufferUsage | 'handle',
  dataType: BaseData,
  nameHint: string | undefined,
): ir.GlobalVarDecl {
  ctx.report(layoutUseProbe, layout);
  return resourceDecl(ctx, usage, dataType, nameHint, [groupOf(layout), [ir.bindingKind, idx]]);
}

export function fixedDecl(
  ctx: ResolutionCtx,
  resource: object,
  layoutEntry: TgpuLayoutEntry,
  usage: BufferUsage | 'handle',
  dataType: BaseData,
  nameHint: string | undefined,
): ir.GlobalVarDecl {
  const attribute: ir.BindingAttributeNode = [ir.bindingKind, undefined];
  ctx.report(bindingUseProbe, {
    binding: { layoutEntry, resource, attribute },
    entryStage: 'none',
  });
  return resourceDecl(ctx, usage, dataType, nameHint, [catchallGroup, attribute]);
}

/** A byte buffer must be a whole storage, uniform or workgroup variable. */
export function variableType(
  ctx: ResolutionCtx,
  schema: BaseData,
  space: ir.AddressSpace,
): ir.TypeNode {
  const type = ctx.resolveType(schema);
  if (typeof type === 'object' && type[0] === ir.bufferKind && space !== 'storage') {
    if (space !== 'uniform' && space !== 'workgroup') {
      throw new WgslTypeError(
        `d.${schema} cannot be used in the '${space}' address space, only in storage, uniform and workgroup variables.`,
      );
    }
    if (type[1] === 0) {
      throw new WgslTypeError(
        `d.${schema} needs a size in the '${space}' address space, only storage allows runtime-sized buffers. Give it a size, e.g. d.buffer(256).`,
      );
    }
  }
  return type;
}

function resourceDecl(
  ctx: ResolutionCtx,
  usage: BufferUsage | 'handle',
  dataType: BaseData,
  nameHint: string | undefined,
  attributes: readonly ir.AttributeNode[],
): ir.GlobalVarDecl {
  const space = usage === 'readonly' || usage === 'mutable' ? 'storage' : usage;
  return [
    ir.globalVarKind,
    variableType(ctx, dataType, space),
    nameHint,
    undefined,
    attributes,
    space,
    usage === 'readonly' ? 'read' : usage === 'mutable' ? 'read_write' : undefined,
  ];
}

/** The value of a typed resource, including the element type of an array or struct. */
export function initializer(ctx: ResolutionCtx, type: ir.TypeNode, value: unknown): ir.ExprNode {
  const node = constructKnown(ctx, value, type);
  if (!node) {
    throw new WgslTypeError(`Cannot construct a value of type ${ctx.gen.describe(type)}`);
  }
  return node;
}
