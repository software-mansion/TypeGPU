import type { TgpuBindGroupLayout } from '../../tgpuBindGroupLayout.ts';
import type { LogGenerator } from '../../tgsl/consoleLog/types.ts';
import type { TgpuImmediateVar } from '../immediate/immediateVar.ts';
import type { ExperimentalTgpuRoot } from '../root/rootTypes.ts';
import type { FixedBindingConfig } from './bindingUse.ts';
import { Probe } from './probe.ts';

/**
 * What the string generator tells a linker while it resolves. Only contexts created by a linker
 * have these hooks, a plain resolve behaves as it always did.
 */

/** One `addDeclaration` call: the text of one module-scope declaration, with placeholders */
export interface CapturedDeclaration {
  readonly name: string | undefined;
  readonly code: string;
  /** Capture order across every context of the linker. Dependencies are captured first. */
  readonly seq: number;
  readonly immediate: TgpuImmediateVar | undefined;
}

/**
 * The link facts of one cache entry (one specialization of one item): the declarations it added
 * itself, and the entries it reached directly (generated or cache hits).
 */
export interface LinkEntry {
  readonly own: readonly CapturedDeclaration[];
  readonly reached: readonly LinkEntry[];
  /** Committed by a describe. Until then, it belongs to the describe whose context created it. */
  committed: boolean;
}

export interface EntryFrame {
  readonly own: CapturedDeclaration[];
  readonly reached: LinkEntry[];
  immediate: TgpuImmediateVar | undefined;
}

/** What a describe added to the linker's namespace, so that it can be taken back if it fails */
export interface LinkJournal {
  readonly names: string[];
  readonly entries: LinkEntry[];
  readonly undo: (() => void)[];
}

export interface LinkHooks {
  readonly journal: LinkJournal;
  /** The placeholder of a layout's group index, the same in every context of the linker */
  layoutPlaceholder(layout: TgpuBindGroupLayout): string;
  /** A placeholder for the binding index of an automatic binding */
  fixedPlaceholder(config: FixedBindingConfig): string;
  /** One log generator for the whole linker, so that log IDs don't collide between describes */
  logGenerator(root: ExperimentalTgpuRoot | undefined): LogGenerator | undefined;
  nextSeq(): number;
}

/** Layouts reached while generating, in first-use order. Replayed on cache hits. */
export const layoutUseProbe = new Probe<TgpuBindGroupLayout>();
/**
 * Declarations a nested describe handed out while this item was being generated. The item may
 * spell the name out with no reference the generator can see, so it needs them anyway.
 */
export const explicitRootProbe = new Probe<object>();

export function newFrame(): EntryFrame {
  return { own: [], reached: [], immediate: undefined };
}
