import type { TgpuBindGroupLayout, TgpuLayoutEntry } from '../../tgpuBindGroupLayout.ts';
import type { TgpuImmediateVar } from '../immediate/immediateVar.ts';
import type { ShaderStage } from '../../types.ts';
import * as ir from '../../wgsir/index.ts';
import { ALL_STAGES } from '../pipeline/webgpuLimitations.ts';
import type { LogMeta } from '../../tgsl/consoleLog/types.ts';
import { refreshHint } from '../../data/wgsirNode.ts';
import { getName } from '../../shared/meta.ts';
import { isDeferred } from '../../wgsir/flattenWgsl.ts';
import type { Dependency } from './generationCache.ts';

export interface FixedBindingConfig {
  layoutEntry: TgpuLayoutEntry;
  resource: object;
  attribute: ir.BindingAttributeNode;
}

// Intrinsic facts, independent of the module that eventually uses these nodes.
export const layouts = new WeakMap<ir.GroupAttributeNode, TgpuBindGroupLayout>();
export const fixed = new WeakMap<ir.BindingAttributeNode, FixedBindingConfig>();
export const immediates = new WeakMap<object, TgpuImmediateVar>();
export const logSites = new WeakMap<ir.FnDecl | ir.RawDecl, { id: number; meta: LogMeta }>();
// Raw entry points have no structured stage attribute.
export const stages = new WeakMap<object, ShaderStage>();

type Stage = ShaderStage | 'none';

export function layoutEntryForUses(binding: FixedBindingConfig, uses: Set<Stage>): TgpuLayoutEntry {
  return uses.has('none')
    ? binding.layoutEntry
    : {
        ...binding.layoutEntry,
        visibility: ALL_STAGES.filter((stage) => uses.has(stage)),
      };
}

/**
 * Follow generation edges only for explicit inclusions. A folded call can lose its
 * last IR reference, and a lazy returning a primitive has no IR node of its own.
 * Do not count ordinary resources on this graph.
 */
export function explicitRoots(deps: readonly Dependency[] | undefined) {
  const roots = new Map<ir.GlobalDecl, Set<Stage>>();
  const seen = new Map<Stage, Set<Dependency>>();
  function visit(edges: readonly Dependency[], stage: Stage) {
    let visited = seen.get(stage);
    if (!visited) {
      visited = new Set();
      seen.set(stage, visited);
    }
    for (const edge of edges) {
      if ('root' in edge) {
        const uses = roots.get(edge.root) ?? new Set();
        uses.add(stage);
        roots.set(edge.root, uses);
      } else if (edge.deps && !visited.has(edge)) {
        visited.add(edge);
        const node = edge.result.value;
        visit(edge.deps, typeof node === 'object' ? (stages.get(node) ?? stage) : stage);
      }
    }
  }
  if (deps) visit(deps, 'none');
  return roots;
}

/**
 * Walk before lowering. resolveToIR needs bindings without printing, lowering can
 * copy nodes, and emitted declarations still contribute to the current module.
 */
export function requirements(module: ir.Module, extra?: Map<ir.GlobalDecl, Set<Stage>>) {
  const usedLayouts = new Set<TgpuBindGroupLayout>();
  const bindings = new Map<FixedBindingConfig, Set<Stage>>();
  const logs = new Map<number, LogMeta>();
  let immediate: TgpuImmediateVar | undefined;
  const seen = new Map<Stage, Set<object>>();
  function walk(start: unknown, stage: Stage) {
    if (!Array.isArray(start)) return;
    let visited = seen.get(stage);
    if (!visited) {
      visited = new Set();
      seen.set(stage, visited);
    }
    // Deep expression chains (e.g. std.max) must not use the JS call stack.
    const pending: unknown[][] = [start];
    while (pending.length) {
      const node = pending.pop() as unknown[];
      const kind = node[0];
      if (kind === ir.fnKind || kind === ir.rawDeclKind) {
        const entryStage = stages.get(node);
        if (entryStage && entryStage !== stage) {
          walk(node, entryStage);
          continue;
        }
      }
      // Self-referencing raw declarations and shared local initializers.
      if (typeof kind === 'number' && (kind >= ir.TAG_DECL || kind === ir.structKind)) {
        if (visited.has(node)) continue;
        visited.add(node);
      }
      if (kind === ir.globalVarKind) {
        const variable = node as unknown as ir.GlobalVarDecl;
        const used = immediates.get(variable);
        if (used) {
          if (immediate && used !== immediate) {
            throw new Error(
              `Cannot use both immediate variables '${getName(immediate) ?? '<unnamed>'}' and '${getName(used) ?? '<unnamed>'}' in a single shader. At most one immediate variable is allowed per resolution.`,
            );
          }
          immediate = used;
        }
        for (const attribute of variable[6]) {
          if (typeof attribute !== 'object') continue;
          if (attribute[0] === ir.groupKind) {
            const layout = layouts.get(attribute);
            if (layout) usedLayouts.add(layout);
          } else if (attribute[0] === ir.bindingKind) {
            const binding = fixed.get(attribute);
            if (binding) {
              const uses = bindings.get(binding) ?? new Set();
              uses.add(stage);
              bindings.set(binding, uses);
            }
          }
        }
      } else if (kind === ir.structKind) {
        refreshHint(node as unknown as ir.StructTypeNode);
      } else if (kind === ir.fnKind || kind === ir.rawDeclKind) {
        const site = logSites.get(node as unknown as ir.FnDecl | ir.RawDecl);
        if (site) logs.set(site.id, site.meta);
      }
      // Match the printer's deferred operand order for automatic numbering.
      if (
        kind === ir.binaryKind &&
        isDeferred(node[3] as ir.Expr) &&
        !isDeferred(node[4] as ir.Expr)
      ) {
        pending.push(node[3] as unknown[], node[4] as unknown[]);
        if (Array.isArray(node[1])) pending.push(node[1]);
        continue;
      }
      for (let i = node.length - 1; i >= 0; i--) {
        const operand = node[i];
        if (Array.isArray(operand)) pending.push(operand);
      }
    }
  }
  for (const root of module.roots) {
    const uses = extra?.get(root);
    if (uses) {
      for (const stage of uses) walk(root, stage);
    } else walk(root, 'none');
  }
  walk(module.template, 'none');
  return { usedLayouts, bindings, logs, immediate };
}
