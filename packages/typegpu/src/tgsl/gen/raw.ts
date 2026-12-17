import type * as ir from '../../wgsir/index.ts';
import type { ResolutionCtx } from '../../types.ts';
import { notPorted } from './value.ts';

// Work package `gen-raw`: user WGSL becomes raw nodes (decision 9). `rawSource` (in
// `core/resolve/rawSource.ts`) gives the header, the body as text with references, the directives
// and the declared names. The contract:
//
// - A function implemented in WGSL is `[rawDeclKind, fnType, nameHint, 'wgsl', parts]` where
//   `parts` alternates text and nodes, and the function's own name is the bare `rawSelf` node.
//   Its header is checked against the shell's types, then printed from `parts` as written.
// - A reference to an external becomes the node `ctx.resolve(external)` gives (a declaration, a
//   type, a literal) in `parts`. The flattener prints its name, so nothing is renamed in text.
// - Directives are reported with `directiveProbe` (they are effects of the memoized item), and
//   end up in `Module.directives`.
// - Declared names (functions, structs, aliases in the text) are spelled by the IR itself: the
//   flattener reserves every identifier of raw text before it names anything
//   (`rawIdentifiers` in `wgsir/flatten/shared.ts`), so no other pass scans the text again.
// - `tgpu.resolve({ template })` is one `rawDeclKind` root without a name; `tgpu['~unstable'].declare`
//   is a `rawDeclKind` reported with `explicitRootProbe`.

/** The declaration node of a function implemented as a WGSL string. */
export function rawFunction(_ctx: ResolutionCtx, _source: string): ir.RawDecl {
  return notPorted('gen-raw', 'functions implemented in WGSL');
}

/** The root node of a `tgpu.resolve` template. */
export function rawTemplate(
  _ctx: ResolutionCtx,
  _template: string,
  _externals: Readonly<Record<string, unknown>>,
): ir.RawDecl {
  return notPorted('gen-raw', 'tgpu.resolve templates');
}
