import type * as ir from '../../wgsir/index.ts';
import type { TgpuBindGroupLayout } from '../../tgpuBindGroupLayout.ts';
import { getName } from '../../shared/meta.ts';
import { bindingUseProbe, immediateUseProbe, layoutUseProbe } from '../../core/resolve/effects.ts';
import type { ProbeSets } from '../../core/resolve/probe.ts';
import {
  type BindingTable,
  catchallGroup as catchallKey,
  catchallOf,
  numberOnTable,
} from '../../core/resolve/bindingTable.ts';
import type { ExperimentalTgpuRoot } from '../../core/root/rootTypes.ts';
import { catchallGroup, groupOf } from './resources.ts';

/** Project a standalone or linked numbering onto the attributes the flattener sees. */
export function moduleBindings(table: BindingTable) {
  const bindings = new Map<ir.GroupAttributeNode | ir.BindingAttributeNode, number>();
  for (const [group, index] of table.groups) {
    bindings.set(group === catchallKey ? catchallGroup : groupOf(group), index);
  }
  for (const [config, index] of table.fixed) {
    bindings.set(config.attribute, index);
  }
  return bindings;
}

export function moduleImmediate(effects: ProbeSets) {
  const [first, second] = effects.get(immediateUseProbe);
  if (first && second) {
    throw new Error(
      `Cannot use both immediate variables '${getName(first) ?? '<unnamed>'}' and '${getName(second) ?? '<unnamed>'}' in a single shader. At most one immediate variable is allowed per resolution.`,
    );
  }
  return first;
}

/** Number a standalone module from its effects without changing any memoized declarations. */
export function moduleResources(effects: ProbeSets, root: ExperimentalTgpuRoot | undefined) {
  const uses = [...effects.get(bindingUseProbe)];
  const layouts = [...effects.get(layoutUseProbe)];
  const table = numberOnTable({ layouts, fixed: uses.map((use) => use.binding), uses }, undefined);
  const usedBindGroupLayouts: TgpuBindGroupLayout[] = [];
  for (const [group, index] of table.groups) {
    if (group !== catchallKey) usedBindGroupLayouts[index] = group;
  }
  const catchall = catchallOf(table, root);
  if (catchall) usedBindGroupLayouts[catchall[0]] = catchall[1].layout;
  return {
    bindings: moduleBindings(table),
    usedBindGroupLayouts,
    catchall,
    usedImmediate: moduleImmediate(effects),
  };
}
