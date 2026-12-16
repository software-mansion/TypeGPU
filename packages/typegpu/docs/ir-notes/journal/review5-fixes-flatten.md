# Review 5 fixes: #2, #3, #4 (flattener / module roots)

Shared checkout, nothing committed. No existing snapshot or assertion changed. Probe harness: SCRATCH/r5flat (`./run <probe>` copies the live src into r5flat/cur, runs the probe against review5/main and cur, and prints SAME/DIFF per key).

## #2: template declarations named after explicit roots

Cause: a template input has no ordinary roots, only `declare` roots (explicitRootProbe). The flattener names roots before it walks the template, so B (reached through D) got `size` before A.

First try: walk the template before the roots in flattenModule. That broke the testing utility's `flattenInModule`, which passes the template `[node]` with a function root whose locals have to be named first. Second try: always make template declarations roots in moduleOf. That broke `resolveToIR` "puts the template into the module" (roots must stay `[]`).

Fix: src/core/resolve/moduleRoots.ts:68. When a template has explicit roots, its declarations go in first (collectDeclarations, occurrence order, nested snippets included), followed by the explicit roots. Without explicit roots the module is unchanged. Caveat: collectDeclarations goes through operands in array order, not the flattener's "operands before the callee" order. Template externals are resource nodes, raw parts and types, so this only matters for exotic comptime values inside templates.

Test: tests/resolve.test.ts:1703 (u32 const, function D via $uses, transitive declare reaching a function). All five collision variants are byte-identical to main.

## #3: anonymous return struct first named `item`

Cause: fnCore built the raw node with `typeNodeOf(returnType)` before `replaceExternalsInWgsl` ran setName for '-> Pair'. The node was cached in this generation with no hint, so the getter didn't refresh it until the next resolve.

Fix: read the return type after external replacement. I made a two-line edit in fnCore, and its owner has since folded it into their restructure (fnCore.ts:177, node built after replaceExternalsInWgsl). I chose that over a wgsirNode-side refresh: refreshing at the end of generation would take the name the schema had at the end, while main uses the name it had when the struct was first resolved. Those differ when a struct is used anonymously first and named by a later header.

Test: tests/resolve.test.ts:1738 covers return, explicit, argument, array, `ns.P`, and a mock compute pipeline. It asserts first resolve === second resolve. Structs come from a helper, since `const Pair = d.struct(...)` would be auto-named by the plugin and make the test vacuous. more5 and drive match main, except `compact`, which throws on both sides with a different message ("item" vs "<unnamed>"). That is the error text of a rejected input, not #3.

## #4: hoisting moved the newline away from a trailing line comment

Two changes in src/wgsir/flattenWgsl.ts `hoistDirectives`:
- :1527: a template's directives only move when some non-directive declaration with tokens precedes them. Otherwise the template stays as written, like main (comments and directives may come first). This makes all 15 `comments` probes byte-identical to main.
- :1592: a declaration whose rest after its directives is only trivia keeps that trivia in the directive entry (`diagnostic(...); // shader` stays one piece, as on main). Before this, ` // shader` became its own declaration.
- :1586: when hoisting is needed and the moved text held a line break, a `\n` is put back at the splice point unless the rest already starts with one.

Tests in tests/declare.test.ts:358 and :371 cover comment, block comment, diagnostic + comment, and enable + comment dependencies, plus a hoisted case with an unterminated line comment in the last dependency and a same-line token (`K`) after the directive.

Not handled: a template with no line break before its directive (`enable f16; K D fn demo`) hoisted after a dependency that ends in `//`. Main is broken there too (an enable after declarations, and the comment swallows the enable).

## Differential runs (main vs live checkout)

Every emitted shader is identical. The remaining text differences are error messages, the same counts as review 5.

| Generator | Inputs | Emitted on both | Diffs (all error text) |
|---|---:|---:|---:|
| fuzz 921071 | 1600 | 1527 | 5 |
| fuzz 742907 | 1600 | 1511 | 1 |
| fuzz 378653 | 1600 | 1534 | 1 |
| operators | 380 | 367 | 8 |
| ordinary (template/declare-heavy) | 300 | 300 | 0 |

The boundary diffs (key0–6, builtin parameter dropped when a constant shares its name) and the extras5 partial diffs were already in review5's branch capture. They're in other owners' code.

## Checks

The full suite passed except probability.test.ts, which timed out under load and passes alone. A rawFn test from the concurrent engineer failed and then passed on the next run. tsc, oxlint --type-aware, oxfmt --check and circular-deps are all clean.
