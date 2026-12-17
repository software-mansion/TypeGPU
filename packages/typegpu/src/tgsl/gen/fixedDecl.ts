import {
  bindGroupLayout,
  type TgpuBindGroup,
  TgpuBindGroupImpl,
  type TgpuLayoutEntry,
} from '../../tgpuBindGroupLayout.ts';
import type { BindingTable } from '../../core/resolve/bindingTable.ts';
import {
  bindingUseProbe,
  type FixedBindingConfig,
  layoutEntryForUses,
} from '../../core/resolve/bindingUse.ts';
import type { ExperimentalTgpuRoot } from '../../core/root/rootTypes.ts';
import type { BaseData } from '../../data/wgslTypes.ts';
import type { ResolutionCtx } from '../../types.ts';
import type * as ir from '../../wgsir/index.ts';
import { bindingKind } from '../../wgsir/index.ts';
import { type BufferUsage, catchallGroup, resourceDecl } from './resources.ts';

// A fixed resource (a buffer usage, a fixed texture view or sampler) is bound in the catch-all
// group. Only fixed resources import this module, so code that never creates one has no
// dependency on bind group layouts: the catch-all group is built by the function that every
// reported automatic binding carries.

/** The declaration of a fixed resource, reported as an automatic binding */
export function fixedDecl(
  ctx: ResolutionCtx,
  resource: object,
  layoutEntry: TgpuLayoutEntry,
  usage: BufferUsage | 'handle',
  dataType: BaseData,
  nameHint: string | undefined,
): ir.GlobalVarDecl {
  const attribute: ir.BindingAttributeNode = [bindingKind, undefined];
  ctx.report(bindingUseProbe, {
    binding: { layoutEntry, resource, attribute, catchall: catchallBindGroup },
    entryStage: 'none',
  });
  return resourceDecl(ctx, usage, dataType, nameHint, [catchallGroup, attribute]);
}

/** {@link FixedBindingConfig.catchall} */
function catchallBindGroup(
  table: BindingTable,
  root: ExperimentalTgpuRoot | undefined,
  include: (binding: FixedBindingConfig) => boolean,
): TgpuBindGroup {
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
  // The root is undefined only without one, where the group is never unwrapped
  return new TgpuBindGroupImpl(root as ExperimentalTgpuRoot, bindGroupLayout(entries), resources);
}
