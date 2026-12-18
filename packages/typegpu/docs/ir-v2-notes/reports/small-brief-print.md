# Task `ir-v2-small-print`: one table for the kinds, and a printer that reads it

Common rules: `<scratch>/rebase/small/COMMON.md`. Read them first. Branch `ir-v2-small-print`. Report folder
`<scratch>/rebase/small/print/`.

## Your part

The IR's own machinery on the resolve path, Rolldown minified: 21.9 kB that `main` does not have.

| Module | Bytes |
| --- | ---: |
| `wgsir/flatten/wgsl.js` (the WGSL printer, a hand-written switch over 106 kinds) | 9,743 |
| `wgsir/flatten/shared.js` (discovery, naming, ordering, the transaction) | 5,510 |
| `wgsir/meta.js` (kind table `LAYOUT`, `forEachChild`, `mapChildren`) | 2,735 |
| `wgsir/index.js` (kinds, builders, builtin type nodes) | 1,685 |
| `wgsir/flatten/state.js` | 1,240 |
| `data/wgsirNode.js` | 874 |

**Target: this group at 11 kB or less**, which is about 5 kB brotli off the resolve entry.

## Direction

The earlier study on this branch (`report.html`, "Robust and compact IR consumers") measured walkers. It rejected templates
per kind for **walkers** (+153 B) and kept printers as hand-written switches "because a printer needs every slot by name".
Nobody measured a table-driven **printer**. That is the first thing to measure.

- **One table per kind that says how a node prints**, for example a template string with slot references, a precedence
  and an optional hook for the few kinds that need code (literals, struct declarations, functions with attributes).
  `forEachChild` and `mapChildren` can read their layout from the same table, so there is one table and not two. A small
  interpreter prints. Parentheses come from precedence data, and the output has to stay byte-identical, so the table has to
  reproduce the current rules exactly (read `wgsl.ts` for the lexical boundary rules: a comparison read as a template list,
  where a comment ends, where a raw hole needs parentheses).
- **The GLSL and JavaScript printers** (`packages/typegpu-gl/src/glsl/printer.ts`, 1,043 lines, and `wgsir/js/printer.ts`)
  are hand-written switches too. If the table-driven printer works, a target is the WGSL table with overrides. They are not
  in the resolve entry and are not your target, but say what your design would do for them, and convert them only if it
  is cheap and their tests pass.
- **The flattening pass.** `shared.ts` is built for three clients: a standalone resolve, the linker, other targets. A
  standalone resolve needs less (no transaction to roll back, no records, no projections). Find what the default path pays
  for the linker's needs and move it behind the linker's own entry. Look at whether discovery, naming and ordering can be
  one walk.
- **Kinds and builders.** Check that kind constants cost nothing after minification with both bundlers, and that builders
  the default path does not call are dropped.

Byte-identical output is the hard constraint here, and it is also your test: the corpus has 3,500 shaders.

Other files you own: `wgsir/flatten/*`, `wgsir/meta.ts`, `wgsir/index.ts`, `data/wgsirNode.ts`. The validator lives in
`meta.ts` and is tests-only: keep it out of production bundles, as now.
