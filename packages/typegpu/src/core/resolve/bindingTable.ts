import { catchallGroup, layoutGroups } from '../../resolutionCtx.ts';
import { getName } from '../../shared/meta.ts';
import {
  bindGroupLayout,
  type TgpuBindGroup,
  TgpuBindGroupImpl,
  type TgpuBindGroupLayout,
  type TgpuLayoutEntry,
} from '../../tgpuBindGroupLayout.ts';
import type * as wgsir from '../../wgsir/index.ts';
import type { ExperimentalTgpuRoot } from '../root/rootTypes.ts';
import {
  type BindingUse,
  bindingUseProbe,
  type FixedBindingConfig,
  layoutEntryForUses,
  layoutUseProbe,
} from './bindingUse.ts';
import type { ProbeSets } from './probe.ts';

/**
 * The group and binding indices the resolutions that share names have committed to (a linker, or a
 * namespace of the user's). Numbers never change once code that spells them out has been handed
 * out. A single resolve doesn't keep a table, see `numberBindings`.
 */
export interface BindingTable {
  /** The group index of each bind group layout, and of the catch-all group (`catchallGroup`) */
  readonly groups: ReadonlyMap<TgpuBindGroupLayout | wgsir.GroupAttributeNode, number>;
  /** The binding index of each automatic binding in the catch-all group */
  readonly fixed: ReadonlyMap<FixedBindingConfig, number>;
  /** Every stage use of the automatic bindings, which decides their visibility */
  readonly uses: readonly BindingUse[];
}

type GroupKey = TgpuBindGroupLayout | wgsir.GroupAttributeNode;

function describeGroup(key: GroupKey): string {
  return key === catchallGroup ? 'the catch-all group' : (getName(key) ?? '<unnamed>');
}

/**
 * Numbers the bind groups and automatic bindings that `probes` report. Explicit `$idx` pins
 * come first, then the catch-all group, then the remaining layouts in the order they were
 * first used, each taking the lowest index that's free among the groups it's used together with.
 * Everything in `committed` keeps its number: a pin that conflicts with a committed number
 * throws, and nothing is committed by this function (the caller keeps the returned table if what
 * it generated is published).
 *
 * Without `modules`, every group of the table is used together with every other (one module can
 * hold all of them). With it, only the groups that one of the modules uses are: groups that
 * never meet can share an index, which keeps each module within `maxBindGroups`.
 */
export function numberOnTable(
  probes: ProbeSets,
  committed?: BindingTable,
  modules?: readonly ProbeSets[],
) {
  const groups = new Map<GroupKey, number>(committed?.groups);
  const fixed = new Map(committed?.fixed);
  const ownUses = probes.get(bindingUseProbe);
  const uses = committed ? [...committed.uses] : [];
  for (const use of ownUses) {
    if (!uses.includes(use)) uses.push(use);
  }
  for (const use of ownUses) {
    if (!fixed.has(use.binding)) fixed.set(use.binding, fixed.size);
  }
  const usedLayouts = probes.get(layoutUseProbe);

  const together: Set<GroupKey>[] = modules
    ? modules.map((module) => {
        const set = new Set<GroupKey>(module.get(layoutUseProbe));
        if (module.get(bindingUseProbe).size > 0) set.add(catchallGroup);
        return set;
      })
    : [new Set([...groups.keys(), ...usedLayouts, ...(fixed.size > 0 ? [catchallGroup] : [])])];
  const number = (key: GroupKey) => {
    const taken = new Set<number>();
    for (const set of together) {
      if (!set.has(key)) continue;
      for (const other of set) {
        const idx = groups.get(other);
        if (idx !== undefined) taken.add(idx);
      }
    }
    let idx = 0;
    while (taken.has(idx)) idx++;
    groups.set(key, idx);
  };

  for (const layout of usedLayouts) {
    if (layout.index === undefined) {
      continue;
    }
    const known = groups.get(layout);
    if (known !== undefined && known !== layout.index) {
      throw new Error(
        `Bind group layout '${getName(layout) ?? '<unnamed>'}' already has the group index ${known} in this link, it cannot be moved to ${layout.index} (set with '.$idx()').`,
      );
    }
    groups.set(layout, layout.index);
  }
  // Retrieving the catch-all binding index first, because it's inherently
  // the least swapped bind group (fixed and cannot be swapped).
  if (fixed.size > 0 && !groups.has(catchallGroup)) {
    number(catchallGroup);
  }
  for (const layout of usedLayouts) {
    if (!groups.has(layout)) number(layout);
  }
  for (const set of together) {
    const byIndex = new Map<number, GroupKey>();
    for (const key of set) {
      const idx = groups.get(key);
      if (idx === undefined) continue;
      const other = byIndex.get(idx);
      if (other !== undefined) {
        const pinned =
          (other as TgpuBindGroupLayout).index !== undefined ||
          (key as TgpuBindGroupLayout).index !== undefined;
        throw new Error(
          pinned
            ? `Bind group layouts '${describeGroup(other)}' and '${describeGroup(key)}' are both used by the shader, and both have the group index ${idx} (set with '.$idx()').`
            : `Bind group layouts '${describeGroup(other)}' and '${describeGroup(key)}' were given the group index ${idx} by earlier requests that didn't use them together. Pin one of them with '.$idx()' before it is first linked.`,
        );
      }
      byIndex.set(idx, key);
    }
  }

  // Bind group indices are only known now. The attributes of the variables stay as they are
  // (the variables are cached, and can be shared with other modules), the module maps them
  // to their indices instead.
  const bindings = new Map<wgsir.GroupAttributeNode | wgsir.BindingAttributeNode, number>();
  for (const [key, idx] of groups) {
    bindings.set(
      key === catchallGroup
        ? catchallGroup
        : (layoutGroups.get(key as TgpuBindGroupLayout) as wgsir.GroupAttributeNode),
      idx,
    );
  }
  for (const [binding, idx] of fixed) bindings.set(binding.attribute, idx);

  // The same table when nothing was added, so that what's derived from it can be kept
  const table: BindingTable =
    committed &&
    groups.size === committed.groups.size &&
    fixed.size === committed.fixed.size &&
    uses.length === committed.uses.length
      ? committed
      : { groups, fixed, uses };
  return { bindings, table };
}

/**
 * The catch-all group of `table`, with the automatic bindings that `include` accepts (all of
 * them by default) at the binding numbers of the table, visible to the stages that use them
 */
export function catchallOf(
  table: BindingTable,
  root: ExperimentalTgpuRoot | undefined,
  include: (binding: FixedBindingConfig) => boolean = () => true,
): [number, TgpuBindGroup] | undefined {
  const idx = table.groups.get(catchallGroup);
  if (idx === undefined) {
    return undefined;
  }
  const entries: Record<string, TgpuLayoutEntry | null> = {};
  // oxlint-disable-next-line typescript/no-explicit-any -- it's fine
  const resources: Record<string, any> = {};
  let skipped: string[] = [];
  for (const [binding, i] of table.fixed) {
    if (!include(binding)) {
      skipped.push(String(i));
      continue;
    }
    // The bindings in between keep their numbers free
    for (const key of skipped) entries[key] = null;
    skipped = [];
    entries[String(i)] = layoutEntryForUses(binding, table.uses);
    resources[String(i)] = binding.resource;
  }
  const layout = bindGroupLayout(entries);
  return [
    idx,
    // The root is undefined only without one, where the group is never unwrapped
    new TgpuBindGroupImpl(root as ExperimentalTgpuRoot, layout, resources),
  ];
}
