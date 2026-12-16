import type { TgpuBindGroupLayout, TgpuLayoutEntry } from '../../tgpuBindGroupLayout.ts';
import type { TgpuImmediateVar } from '../immediate/immediateVar.ts';
import type { ShaderStage } from '../../types.ts';
import type * as wgsir from '../../wgsir/index.ts';
import { ALL_STAGES } from '../pipeline/webgpuLimitations.ts';
import { Probe } from './probe.ts';

export interface FixedBindingConfig {
  layoutEntry: TgpuLayoutEntry;
  resource: object;
  /** The `@binding` attribute of the variable, mapped to an index by each module that uses it */
  attribute: wgsir.BindingAttributeNode;
}

export interface BindingUse {
  readonly binding: FixedBindingConfig;
  readonly entryStage: ShaderStage | 'none';
}

export const bindingUseProbe = new Probe<BindingUse>();

/**
 * Bind group layouts used by the generated code. A probe rather than a list kept by the
 * resolution context, since probes are replayed when a cached item is reused by another
 * resolution, and that resolution has to number the layout's bind group too.
 */
export const layoutUseProbe = new Probe<TgpuBindGroupLayout>();

/** The immediate variable used by the generated code (at most one per shader) */
export const immediateUseProbe = new Probe<TgpuImmediateVar>();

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
