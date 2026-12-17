import type { LogGenerator, LogMeta } from '../../tgsl/consoleLog/types.ts';
import type * as ir from '../../wgsir/index.ts';
import type { BaseData } from '../../data/wgslTypes.ts';
import type { TgpuBindGroupLayout } from '../../tgpuBindGroupLayout.ts';
import type { TgpuImmediateVar } from '../immediate/immediateVar.ts';
import type { WgslEnableExtension } from '../../wgslExtensions.ts';
import { slot } from '../slot/slot.ts';
import { Probe } from './probe.ts';

export { bindingUseProbe } from './bindingUse.ts';

/**
 * Memoized generation is a pure function of its inputs plus recorded effects (decision 6).
 *
 * Generating an item may do two kinds of things besides returning its node:
 *
 * - **Report an effect** with `ctx.report(probe, payload)`. Every effect is recorded with the
 *   memo entry and reported again, in order, on every hit (lazies included). What depends on it
 *   is computed once, from the root frame, when the module is assembled. These are the probes
 *   below and `bindingUseProbe`.
 * - **Read an input**. Everything generation reads that can differ between resolves is a slot,
 *   and reading a slot makes its value part of the memo key. The slots below are bound at the
 *   bottom of the context's stack.
 *
 * Nothing else may be read or written. In particular: no names, no counters, no declaration
 * lists, no bind group numbers (decision 7). The table is repeated in `docs/ir-generation.md`.
 *
 * | Effect or input                          | Kind   | Reported or read by                                   |
 * | ---------------------------------------- | ------ | ----------------------------------------------------- |
 * | Bind group layout used                   | effect | `layoutUseProbe`, a laid-out resource's resolve       |
 * | Automatic (catch-all) binding used       | effect | `bindingUseProbe`, a fixed resource's resolve         |
 * | The immediate variable                   | effect | `immediateUseProbe`, at most one per module           |
 * | `console.log` use                        | effect | `logUseProbe`, the log generator                      |
 * | Explicit root (`declare`, nested request)| effect | `explicitRootProbe`                                   |
 * | Directive a raw snippet needs            | effect | `directiveProbe`, from `rawSource`                    |
 * | Raw identifiers, declarations, directives         | effect | `rawScopeProbe`, for binding snippets at each use    |
 * | Provider or anonymous external hint     | effect | `externalHintProbe`, the first path to a declaration |
 * | Schema whose node was read               | effect | `schemaReadProbe`, `ctx.resolveType`                  |
 * | Slot values                              | key    | `ctx.unwrap`, `ctx.readSlot`                          |
 * | Shader stage | key | `shaderStageSlot` (stage queries and log generation) |
 * | Target language                          | key    | `targetLanguageSlot` (`std.getTargetShaderLanguage`)  |
 * | Enabled extensions                       | key    | `extensionsSlot` (`std.extensionEnabled`)             |
 * | Extension observed to be disabled        | effect | `disabledExtensionProbe`, checked per WGSL output     |
 * | Varying locations                        | key    | `varyingLocationsSlot` (vertex and fragment functions)|
 * | Log generator                            | key    | `logGeneratorSlot` (an item with a log use)           |
 */

export const layoutUseProbe = new Probe<TgpuBindGroupLayout>();
export const immediateUseProbe = new Probe<TgpuImmediateVar>();

export interface LogUse {
  /** The log call's id within its generator */
  readonly id: number;
  readonly meta: LogMeta;
  /** Select only the logs reachable from the requested declarations. */
  readonly decl: ir.FnDecl;
}
export const logUseProbe = new Probe<LogUse>();

/**
 * A declaration that belongs to the module even if nothing references it: `tgpu.declare`, and
 * declarations described by a nested linker request while the item was generated.
 */
export const explicitRootProbe = new Probe<ir.RootNode>();

/** `enable`, `requires` and `diagnostic` directives a raw snippet asks for. */
export const directiveProbe = new Probe<ir.DirectiveNode>();

/** A false extensionEnabled result rules out enabling that extension in the same output. */
export const disabledExtensionProbe = new Probe<WgslEnableExtension>();

/** Token positions in a cached snippet are part indices, independent of printed names. */
export interface RawScope {
  readonly node: ir.RawExprNode | ir.RawDecl;
  readonly free: ReadonlyMap<number, string>;
  /** Leading directives belong to this fragment when a linker projects its records. */
  readonly directives?: readonly ir.DirectiveNode[];
  readonly directiveComments?: string;
  /** Names declared by this fragment alone, for the linker. */
  readonly declared: ReadonlySet<string>;
  /** Names available through declarations this fragment references. */
  readonly visible?: ReadonlySet<string>;
  /** Identifiers spelled by the fragment, excluding holes and member accesses. */
  readonly fixed?: ReadonlySet<string>;
}

export const rawScopeProbe = new Probe<RawScope>();
export const externalHintProbe = new Probe<readonly [ir.RootNode, string]>();

/**
 * A schema whose node generation read. Struct name hints are read when a node is first computed,
 * so the module assembly reads these nodes again before it flattens.
 */
export const schemaReadProbe = new Probe<BaseData>();

export const targetLanguageSlot = slot<string>('wgsl');
export const extensionsSlot = slot<readonly WgslEnableExtension[]>([]);
// A pipeline computes a fresh assignment. Equivalent assignments share a specialization.
export const varyingLocationsSlot = slot<Readonly<Record<string, number>>>({});
varyingLocationsSlot.areEqual = (a, b) =>
  a === b ||
  (Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every((key) => a[key] === b[key]));
export const logGeneratorSlot = slot<LogGenerator | undefined>(undefined);
