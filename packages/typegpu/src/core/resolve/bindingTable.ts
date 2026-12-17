import { getName } from '../../shared/meta.ts';
import {
  bindGroupLayout,
  type TgpuBindGroup,
  TgpuBindGroupImpl,
  type TgpuBindGroupLayout,
  type TgpuLayoutEntry,
} from '../../tgpuBindGroupLayout.ts';
import type { ExperimentalTgpuRoot } from '../root/rootTypes.ts';
import { type BindingUse, type FixedBindingConfig, layoutEntryForUses } from './bindingUse.ts';

/** The key of the catch-all group (the automatic bindings) in a {@link BindingTable} */
export const catchallGroup: unique symbol = Symbol('catchall');

export type GroupKey = TgpuBindGroupLayout | typeof catchallGroup;

/**
 * The group and binding indices a linker has committed to. Numbers never change once code that
 * spells them out has been handed out.
 */
export interface BindingTable {
  /** The group index of each bind group layout, and of the catch-all group */
  readonly groups: ReadonlyMap<GroupKey, number>;
  /** The binding index of each automatic binding in the catch-all group */
  readonly fixed: ReadonlyMap<FixedBindingConfig, number>;
  /** Every stage use of the automatic bindings, which decides their visibility */
  readonly uses: readonly BindingUse[];
}

/** The groups that one module uses together */
export interface ModuleGroups {
  readonly layouts: ReadonlySet<TgpuBindGroupLayout>;
  readonly catchall: boolean;
}

export interface NumberingRequest {
  /** Every layout the request's declarations use, in the order they were first used */
  readonly layouts: readonly TgpuBindGroupLayout[];
  /** Every automatic binding the request's declarations use, in the order they were first used */
  readonly fixed: readonly FixedBindingConfig[];
  readonly uses: Iterable<BindingUse>;
  /**
   * The modules the request makes. Without it, every group of the table is used together with
   * every other (one module can hold all of them). With it, only the groups that one of the
   * modules uses are: groups that never meet can share an index, which keeps each module within
   * `maxBindGroups`.
   */
  readonly modules?: readonly ModuleGroups[] | undefined;
}

function describeGroup(key: GroupKey): string {
  return key === catchallGroup ? 'the catch-all group' : (getName(key) ?? '<unnamed>');
}

function pinnedConflict(a: GroupKey, b: GroupKey, idx: number): never {
  throw new Error(
    `Bind group layouts '${describeGroup(a)}' and '${describeGroup(b)}' are both used by the shader, and both have the group index ${idx} (set with '.$idx()').`,
  );
}

/** Standalone modules have no previous numbers and every layout must get a distinct group. */
export function numberModule(
  layouts: readonly TgpuBindGroupLayout[],
  uses: readonly BindingUse[],
): BindingTable {
  const groups = new Map<GroupKey, number>();
  const fixed = new Map<FixedBindingConfig, number>();
  for (const { binding } of uses) {
    if (!fixed.has(binding)) fixed.set(binding, fixed.size);
  }
  const taken = new Map<number, GroupKey>();
  for (const layout of layouts) {
    const idx = layout.index;
    if (idx === undefined) continue;
    const previous = taken.get(idx);
    if (previous) pinnedConflict(previous, layout, idx);
    taken.set(idx, layout);
  }
  let next = 0;
  const allocate = () => {
    while (taken.has(next)) next++;
    return next++;
  };
  if (fixed.size) groups.set(catchallGroup, allocate());
  for (const layout of layouts) groups.set(layout, layout.index ?? allocate());
  return { groups, fixed, uses };
}

/**
 * Numbers the bind groups and automatic bindings of a request. Explicit `$idx` pins come first,
 * then the catch-all group, then the remaining layouts in the order they were first used, each
 * taking the lowest index that's free among the groups it's used together with. Everything in
 * `committed` keeps its number: a pin that conflicts with a committed number throws. Nothing is
 * committed by this function, the caller keeps the returned table if what it generated is
 * published.
 */
export function numberOnTable(
  request: NumberingRequest,
  committed: BindingTable | undefined,
): BindingTable {
  const groups = new Map<GroupKey, number>(committed?.groups);
  const fixed = new Map(committed?.fixed);
  const uses = committed ? [...committed.uses] : [];
  let addedUses = false;
  for (const use of request.uses) {
    if (!uses.some((u) => u.binding === use.binding && u.entryStage === use.entryStage)) {
      uses.push(use);
      addedUses = true;
    }
  }
  for (const binding of request.fixed) {
    if (!fixed.has(binding)) fixed.set(binding, fixed.size);
  }
  const usedLayouts = request.layouts;

  const together: Set<GroupKey>[] = request.modules
    ? request.modules.map((module) => {
        const set = new Set<GroupKey>(module.layouts);
        if (module.catchall) set.add(catchallGroup);
        return set;
      })
    : [
        new Set<GroupKey>([
          ...groups.keys(),
          ...usedLayouts,
          ...(fixed.size > 0 ? [catchallGroup as GroupKey] : []),
        ]),
      ];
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
        if (other === catchallGroup || key === catchallGroup) {
          const layout = other === catchallGroup ? key : other;
          throw new Error(
            `Bind group layout '${describeGroup(layout)}' and the catch-all group both have the group index ${idx}. Pin the layout to a different index with '.$idx()' before linking. The catch-all group cannot be pinned.`,
          );
        }
        const pinned =
          (other as TgpuBindGroupLayout).index !== undefined ||
          (key as TgpuBindGroupLayout).index !== undefined;
        if (pinned) pinnedConflict(other, key, idx);
        throw new Error(
          `Bind group layouts '${describeGroup(other)}' and '${describeGroup(key)}' were given the group index ${idx} by earlier requests that didn't use them together. Pin one of them with '.$idx()' before it is first linked.`,
        );
      }
      byIndex.set(idx, key);
    }
  }

  // The same table when nothing was added, so that what's derived from it can be kept
  return committed &&
    groups.size === committed.groups.size &&
    fixed.size === committed.fixed.size &&
    !addedUses
    ? committed
    : { groups, fixed, uses };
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
