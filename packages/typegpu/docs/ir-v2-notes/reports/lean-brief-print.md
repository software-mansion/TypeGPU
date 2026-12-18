# Task `ir-v2-lean-print`: flattening, the printer and the IR's own tables

Read `<scratch>/rebase/lean/COMMON.md` first. It holds the goal, the numbers, what you may and may not do, the checks and the report format.
Branch `ir-v2-lean-print` from `ir-v2-small` (`023dc4115`). Report folder `<scratch>/rebase/lean/print/`. Source paths below start at
`packages/typegpu/src/`. Row names are those of the two cost reports; each has a patch of the same name that shows the
lines.

## Your files

`wgsir/flatten/*`, `wgsir/{meta,index,layout,typeNodes,entryIo,state}.ts`, `data/wgsirNode.ts`,
`core/resolve/resolveData.ts`, `nameUtils.ts`.
Not yours: `core/resolve/{rawSource,externals}.ts`, `wgsir/{tokenize,typeNames}.ts` (`ir-v2-lean-raw`),
`resolutionCtx.ts`, `tgsl/gen/{entry,moduleResources,resources}.ts`, `core/resolve/bindingTable.ts`
(`ir-v2-lean-entry`), `wgsir/typing.ts` (`ir-v2-lean-types`).

By the back-end report's accounting this is where the pipeline itself costs more than what it replaced: IR data and
traversal +4,488 B minified against `main`, text emission +1,502 B, discovery and allocation +1,963 B. The context and
the resources gave back 7.3 kB, which is why the back end nets out near +3.7 kB minified, +2.7 kB brotli.

## Known cases

1. **Byte layout twice.** `wgsir/layout.ts` (1,128 B) computes sizes and alignments on type nodes. `data/sizeOf.ts` and
   `data/alignmentOf.ts` do it on schemas, and the app has both. The report says the node version also answers
   buffer-view compatibility and that the CPU representation can be packed differently. Find out whether one can serve
   both, or whether the node version can ask the schema it came from.
2. **Kind predicates, child layouts, type builders, schema nodes** (about 6.3 kB together: child metadata and traversal
   2,029 B, tags and predicates 1,726 B, schema nodes 931 B, type builders 493 B, `resolveData` and name reconciliation
   1,026 B). The kind table is data. Check what the production bundle keeps of it that only the validator, the parser
   or the linker reads, and move that beside its reader. Check whether predicates can be derived from the table
   instead of written out.
3. **Discovery and the printer walk the same tree.** Fusing the child-stack driver saves 300–600 B by the report. A
   printer that discovers as it goes needs forward name reservation: read the report's paragraph "Where work overlaps"
   before trying.
4. **Syntax only the parser and the linker produce** (row "Non-generator syntax", 604 B minified, 194 B brotli):
   `loop` with `continuing`, `break if`, `const_assert`, aliases, overrides, attributed statements, external
   references. The generator never builds them. Their printer cases can live in a module that the linker and the
   parser's consumers import, registered on the printer, so that an app that only generates does not ship them. Same
   for **linker records** (331 B) where the fields are not needed for ordering.
5. **`DEV` candidates**: "Printer diagnostics" (1,001 B: naming the unprintable node and its declaration; production
   still throws), "Literal boundaries" (308 B) only where WGSL rejects the literal itself, "Contradictory directives"
   (521 B, WGSL rejects an `enable` after use and conflicting diagnostics: confirm). "Raw identifier reservation"
   (928 B) is not a check: it prevents a generated name from capturing a name in pasted WGSL, which would be a valid
   shader that does something else. It stays; look for a cheaper form (one set, filled once).
6. **Minimal parentheses** (1,100 B) and **type inference in text** (552 B) decide what the output looks like, so they
   stay. The precedence logic was already reworked once (`reports/small-print.md`). Only touch it with a new idea.
7. **Late struct names** (460 B), **root name priority** (98 B), **stable declaration order** (412 B): naming and
   ordering rules that exist to match `main`'s output. Byte-identical output is required, so they stay unless you find
   the cheaper form. Price what a simpler rule would save in "For the maintainer to decide".
