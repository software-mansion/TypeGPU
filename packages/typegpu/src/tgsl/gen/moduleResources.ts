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
 * what was reported. `effectsOf` gives the effects that generating a declaration reported.
 */
export function reachableResources(
  roots: Iterable<ir.Node>,
  effectsOf: (node: ir.RootNode) => ProbeSets | undefined,
): ReachableResources {
  const found: ReachableResources = { layouts: new Set(), fixed: new Set(), immediates: new Set() };
  const stack: ir.Node[] = [];
  const given = [...roots];
  for (let i = given.length - 1; i >= 0; i--) stack.push(given[i] as ir.Node);
  const seen = new Set<ir.Node>();
  while (stack.length) {
    const node = stack.pop() as ir.Node;
    if (typeof node === 'number' || seen.has(node)) continue;
    seen.add(node);
    if (node[0] === ir.globalVarKind) {
      const effects = effectsOf(node);
      for (const layout of effects?.get(layoutUseProbe) ?? []) found.layouts.add(layout);
      for (const { binding } of effects?.get(bindingUseProbe) ?? []) found.fixed.add(binding);
      for (const immediate of effects?.get(immediateUseProbe) ?? [])
        found.immediates.add(immediate);
    }
    // Children go on the stack in reverse, so that they are visited in source order and the sets
    // list what they found in the order a reader of the code meets it (error messages name them)
    const children: ir.Node[] = [];
    forEachChild(node, (child) => children.push(child));
    if (ir.isRoot(node)) {
      for (const extra of effectsOf(node)?.get(explicitRootProbe) ?? []) children.push(extra);
    }
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i] as ir.Node);
  }
  return found;
}

export function moduleImmediate(effects: ProbeSets, reachable?: ReachableResources) {
  const [first, second] = [...effects.get(immediateUseProbe)].filter(
    (immediate) => !reachable || reachable.immediates.has(immediate),
  );
  if (first && second) {
    throw new Error(
      `Cannot use both immediate variables '${getName(first) ?? '<unnamed>'}' and '${getName(second) ?? '<unnamed>'}' in a single shader. At most one immediate variable is allowed per resolution.`,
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
