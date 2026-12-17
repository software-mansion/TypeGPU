import type * as ir from '../index.ts';
import { flattenWith, type FlattenResult, type Printer } from '../flatten/shared.ts';
import type { FlattenState } from '../flatten/state.ts';

type Origins = ReadonlyMap<ir.RootNode, ir.RootNode>;

/** Compose a pass's original → copy map with the preceding passes. */
export function trackCopies(origins: Map<ir.RootNode, ir.RootNode>, copies: Origins) {
  for (const [from, to] of copies) origins.set(to, origins.get(from) ?? from);
}

/**
 * A later linker request may make a fresh copy of an earlier declaration. Give that copy the
 * committed name before discovery. This preserves the current pass's side tables (in particular
 * by-reference parameters) without having to rewrite the graph to reuse old copies.
 */
export function flattenLowered(
  printer: Printer,
  module: ir.Module,
  state: FlattenState,
  origins: Origins,
): FlattenResult {
  if (!origins.size) return flattenWith(printer, module, state);
  const layer = state.begin();
  const copies = new Map<ir.RootNode, ir.RootNode>();
  for (const [copy, original] of origins) {
    copies.set(original, copy);
    const name = state.names.get(original);
    if (name !== undefined) layer.names.set(copy, name);
  }
  const priority = module.namePriority?.map((node) => copies.get(node) ?? node);
  const result = flattenWith(
    printer,
    priority ? { ...module, namePriority: priority } : module,
    layer,
  );
  for (const { node, name } of result.declarations) {
    const original = origins.get(node);
    if (original) layer.names.set(original, name ?? '');
  }
  layer.commit();
  return result;
}

/** Linker records use the original identities, including dependencies printed in earlier requests. */
export function originalRecords(result: FlattenResult, origins: Origins): FlattenResult {
  if (!origins.size) return result;
  const back = (node: ir.RootNode) => origins.get(node) ?? node;
  return {
    ...result,
    declarations: result.declarations.map((d) => ({
      ...d,
      node: back(d.node),
      deps: d.deps.map(back),
      inferredTypes:
        d.inferredTypes && new Set([...d.inferredTypes].map((t) => back(t) as ir.StructTypeNode)),
    })),
  };
}
