import type { BindingAttributeNode } from '../../wgsir/index.ts';
import type { TgpuBindGroup, TgpuLayoutEntry } from '../../tgpuBindGroupLayout.ts';
import type { ShaderStage } from '../../types.ts';
import type { ExperimentalTgpuRoot } from '../root/rootTypes.ts';
import type { BindingTable } from './bindingTable.ts';
import { ALL_STAGES } from './bindingVisibility.ts';
import { Probe } from './probe.ts';

export interface FixedBindingConfig {
  readonly attribute: BindingAttributeNode;
  layoutEntry: TgpuLayoutEntry;
  resource: object;
  /**
   * Builds the catch-all bind group of a table, from the automatic bindings that `include`
   * accepts. Every automatic binding carries the same function (`fixedDecl.ts`), so that only code
   * with fixed resources depends on bind group layouts.
   */
  readonly catchall: (
    table: BindingTable,
    root: ExperimentalTgpuRoot | undefined,
    include: (binding: FixedBindingConfig) => boolean,
  ) => TgpuBindGroup;
}

export interface BindingUse {
  readonly binding: FixedBindingConfig;
  readonly entryStage: ShaderStage | 'none';
}

export const bindingUseProbe = new Probe<BindingUse>();

export function layoutEntryForUses(
  binding: FixedBindingConfig,
  uses: readonly BindingUse[],
): TgpuLayoutEntry {
  const stages = uses.filter((use) => use.binding === binding).map((use) => use.entryStage);
  if (stages.length === 0 || stages.includes('none')) {
    return binding.layoutEntry;
  }
  return {
    ...binding.layoutEntry,
    visibility: ALL_STAGES.filter((stage) => stages.includes(stage)),
  };
}
