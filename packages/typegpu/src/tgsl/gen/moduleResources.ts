import { DEV } from '../../shared/env.ts';
import * as ir from '../../wgsir/index.ts';
import { forEachChild } from '../../wgsir/meta.ts';
import type { TgpuBindGroupLayout } from '../../tgpuBindGroupLayout.ts';
import { getName } from '../../shared/meta.ts';
import {
  bindingUseProbe,
  explicitRootProbe,
  immediateUseProbe,
  layoutUseProbe,
} from '../../core/resolve/effects.ts';
import type { ProbeSets } from '../../core/resolve/probe.ts';
import {
  type BindingTable,
  catchallGroup as catchallKey,
  catchallOf,
  numberModule,
} from '../../core/resolve/bindingTable.ts';
import type { ExperimentalTgpuRoot } from '../../core/root/rootTypes.ts';
import type { FixedBindingConfig } from '../../core/resolve/bindingUse.ts';
import type { TgpuImmediateVar } from '../../core/immediate/immediateVar.ts';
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

/** What the global variables reachable from a module's roots bind */
export interface ReachableResources {
  readonly layouts: Set<TgpuBindGroupLayout>;
  readonly fixed: Set<FixedBindingConfig>;
  readonly immediates: Set<TgpuImmediateVar>;
}

/**
 * The layouts, automatic bindings and immediates of the global variables reachable from
 * `roots`. A use is reported when a resource is generated, also when the expression it's in is
 * folded or pruned afterwards (`[u1.$, u2.$][0]`), so numbering follows what is reachable, not
 * what was reported. `effectsByNode` gives the effects that generating a declaration reported.
 */
export function reachableResources(
  roots: Iterable<ir.Node>,
  effectsByNode: WeakMap<ir.RootNode, ProbeSets>,
  reported?: ProbeSets,
): ReachableResources {
  const found: ReachableResources = { layouts: new Set(), fixed: new Set(), immediates: new Set() };
  // On a standalone resolve, every use is replayed into the module frame. Stop when
  // all have been found. Several stages can report the same binding, so the bound
  // can be high. Linker projections may reach uses outside the current frame.
  const limit = reported
    ? reported.get(layoutUseProbe).size +
      reported.get(bindingUseProbe).size +
      reported.get(immediateUseProbe).size
    : Infinity;
  if (!limit) return found;

  const stack: ir.Node[] = [];
  const children = [...roots];
  const push = (child: ir.Node) => {
    if (typeof child !== 'number') children.push(child);
  };
  const seen = new Set<ir.Node>();
  while (children.length || stack.length) {
    // Reverse the children onto the stack to visit them in source order (diagnostics).
    while (children.length) stack.push(children.pop() as ir.Node);
    const node = stack.pop() as ir.Node;
    if (typeof node === 'number' || seen.has(node)) continue;
    seen.add(node);
    forEachChild(node, push);
    const effects = ir.isRoot(node) && effectsByNode.get(node);
    if (!effects) continue;
    if (node[0] === ir.globalVarKind) {
      for (const layout of effects.get(layoutUseProbe)) found.layouts.add(layout);
      for (const { binding } of effects.get(bindingUseProbe)) found.fixed.add(binding);
      for (const immediate of effects.get(immediateUseProbe)) found.immediates.add(immediate);
      if (found.layouts.size + found.fixed.size + found.immediates.size === limit) break;
    }
    for (const extra of effects.get(explicitRootProbe)) children.push(extra);
  }
  return found;
}

function moduleImmediate(effects: ProbeSets, reachable?: ReachableResources) {
  const [first, second] = [...effects.get(immediateUseProbe)].filter(
    (immediate) => !reachable || reachable.immediates.has(immediate),
  );
  if (first && second) {
    throw new Error(
      `Cannot use both immediate variables '${getName(first) ?? '<unnamed>'}' and '${getName(second) ?? '<unnamed>'}' in a single shader.${DEV ? ' At most one immediate variable is allowed per resolution.' : ''}`,
    );
  }
  return first;
}

/**
 * Number a standalone module from its effects without changing any memoized declarations.
 * With `reachable`, only the uses of the reachable global variables count (in the order they
 * were reported).
 */
export function moduleResources(
  effects: ProbeSets,
  root: ExperimentalTgpuRoot | undefined,
  reachable?: ReachableResources,
) {
  const uses = [...effects.get(bindingUseProbe)].filter(
    (use) => !reachable || reachable.fixed.has(use.binding),
  );
  const layouts = [...effects.get(layoutUseProbe)].filter(
    (layout) => !reachable || reachable.layouts.has(layout),
  );
  const table = numberModule(layouts, uses);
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
    usedImmediate: moduleImmediate(effects, reachable),
  };
}
