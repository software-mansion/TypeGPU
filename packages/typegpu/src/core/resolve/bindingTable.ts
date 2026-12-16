import { catchallGroup, layoutGroups } from '../../resolutionCtx.ts';
import { getName } from '../../shared/meta.ts';
import {
  bindGroupLayout,
  type TgpuBindGroup,
  TgpuBindGroupImpl,
  type TgpuBindGroupLayout,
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

/**
 * Numbers the bind groups and automatic bindings that `probes` report. Explicit `$idx` pins
 * come first, then the catch-all group, then the remaining layouts in the order they were
 * first used, each taking the lowest free index. Everything in `committed` keeps its number:
 * a pin that conflicts with a committed number throws, and nothing is committed by this
 * function (the caller keeps the returned table if what it generated is published).
 */
export function numberOnTable(
  probes: ProbeSets,
  root: ExperimentalTgpuRoot | undefined,
  committed?: BindingTable,
  /** Report every committed layout and the catch-all group, not only what `probes` use */
  whole = false,
) {
  const groups = new Map(committed?.groups);
  const fixed = new Map(committed?.fixed);
  const ownUses = probes.get(bindingUseProbe);
  const uses = committed ? [...committed.uses] : [];
  for (const use of ownUses) {
    if (!uses.includes(use)) uses.push(use);
  }
  const usedLayouts = probes.get(layoutUseProbe);
  const taken = new Set(groups.values());

  for (const layout of usedLayouts) {
    if (layout.index === undefined || groups.has(layout)) {
      continue;
    }
    if (taken.has(layout.index)) {
      // In a link, the other one may be the catch-all group, numbered by earlier code
      let other = 'the catch-all group';
      for (const [key, idx] of groups) {
        if (idx === layout.index && key !== catchallGroup) other = getName(key) ?? '<unnamed>';
      }
      throw new Error(
        `Bind group layouts '${other}' and '${getName(layout) ?? '<unnamed>'}' are both used by the shader, and both have the group index ${layout.index} (set with '.$idx()').`,
      );
    }
    groups.set(layout, layout.index);
    taken.add(layout.index);
  }

  let next = 0;
  const nextFree = () => {
    while (taken.has(next)) next++;
    taken.add(next);
    return next;
  };

  for (const use of ownUses) {
    if (!fixed.has(use.binding)) fixed.set(use.binding, fixed.size);
  }
  // Retrieving the catch-all binding index first, because it's inherently
  // the least swapped bind group (fixed and cannot be swapped).
  if (fixed.size > 0 && !groups.has(catchallGroup)) {
    groups.set(catchallGroup, nextFree());
  }
  for (const layout of usedLayouts) {
    if (!groups.has(layout)) groups.set(layout, nextFree());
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

  const usedBindGroupLayouts: TgpuBindGroupLayout[] = [];
  let catchall: [number, TgpuBindGroup] | undefined;
  const catchallIdx = groups.get(catchallGroup);
  if (catchallIdx !== undefined && (whole || ownUses.size > 0 || !committed)) {
    const catchallLayout = bindGroupLayout(
      Object.fromEntries(
        [...fixed].map(([binding, idx]) => [String(idx), layoutEntryForUses(binding, uses)]),
      ),
    );
    usedBindGroupLayouts[catchallIdx] = catchallLayout;
    catchall = [
      catchallIdx,
      new TgpuBindGroupImpl(
        // Undefined only in rootless `tgpu.resolve()`, where the group is never unwrapped
        root as ExperimentalTgpuRoot,
        catchallLayout,
        Object.fromEntries(
          // oxlint-disable-next-line typescript/no-explicit-any -- it's fine
          [...fixed].map(([binding, idx]) => [String(idx), binding.resource] as [string, any]),
        ),
      ),
    ];
  }
  for (const [layout, idx] of groups) {
    if (layout !== catchallGroup && (whole || usedLayouts.has(layout as TgpuBindGroupLayout))) {
      usedBindGroupLayouts[idx] = layout as TgpuBindGroupLayout;
    }
  }

  // The same table when nothing was added, so that what's derived from it can be kept
  const table: BindingTable =
    committed &&
    groups.size === committed.groups.size &&
    fixed.size === committed.fixed.size &&
    uses.length === committed.uses.length
      ? committed
      : { groups, fixed, uses };
  return { bindings, usedBindGroupLayouts, catchall, table };
}
