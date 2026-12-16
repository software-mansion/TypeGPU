# Review fixes (generation side): #1–#7, #13

## #1 Bind group numbers vs. memoized declarations

Root cause: `[groupKind, -1]` nodes were per-context (`bindGroupLayoutGroups`, `catchallGroup`) and patched at the end of `generate`. Declarations memoized in a namespace kept the node of the context that generated them, while a cache hit only replayed probes, so the layout was never registered in the reusing context (repro 1: x and z both at group 0; repro 2: nested resolve flattens a node still at -1 and throws). Fixed (catch-all) bindings had the same problem one level down: `binding` was `ctx.fixedBindings.length`, and a cache hit didn't add the config to the reusing context's catch-all layout (two variables at `@binding(0)`, layout missing an entry).

Options weighed:
- (a) per-layout node + module-level table, layouts re-registered on a cache hit. Picked.
- (b) per-layout placeholder patched per resolve with save/restore around nested resolves. Rejected: still mutates nodes after the fact, so a module returned by `resolveToIR` changes when a later resolve of the same namespace patches the node; save/restore only covers strictly nested resolves; doesn't address fixed-binding numbers.
- (c) don't memoize declarations depending on automatic groups. Rejected: regenerating gives a new node, which the namespace's flatten state sees as a new declaration (re-emitted with a new name, `readA_1`), and every function transitively calling such a function would have to be excluded too.

Why (a) is the simplest: the cache already replays probes on a hit, so "re-register on a cache hit" is just reporting the layout through a probe (`layoutUseProbe`) instead of keeping a per-context map. `bindingUseProbe` already carried the fixed-binding config, so the catch-all list is now derived from it too. Nodes are never patched: one `[groupKind, -1]` node per layout (global WeakMap, so it's shared across namespaces, harmless since the table is per module), one global catch-all group node, one `[bindingKind, -1]` node per fixed-binding config, and `Module.bindings: Map<node, index>` built in `generate`. The WGSL flattener looks indices up there; `[groupKind, n >= 0]` (parser, hand-written IR) still prints as is.

Plumbing outside my files: `wgsir/flattenWgsl.ts` (constructor takes `module.bindings`, attribute printer looks up -1 indices; kept "bind group index" in the error so the existing flattener test still matches), `wgsir/parseWgsl.ts` (`lowerRaw` copies the graph, so it remaps the table keys through its `copies` map; `lowerWgsl` spreads the module instead of rebuilding it), `tgsl/wgslGenerator.ts` `declareGlobalVar` (binding can be a node), `tgsl/shaderGenerator.ts` option type. GL/JS/WASM flatteners don't read group/binding attributes, nothing to change there.

Changed an existing assertion (not a snapshot): `tests/resolveToIR.test.ts` "resolves bind group layouts to their entries" expected `[groupKind, 0]` in the returned module, i.e. the patched node. Now it checks `[groupKind, -1]` and `module.bindings.get(node) === 0`.

Behavior note: in the nested repro, main emits uniform+helper+outer in the OUTER result and nothing in the nested one. The branch emits them in whichever resolve of the namespace flattens them first (the nested one), as an existing test already documents ("declares a resource in whichever resolve of a shared namespace flattens it first"). Kept that; the fix makes it not throw and number groups correctly in both.

## #2 Raw headers spelling structs by name

Root cause: `checkAndReturnType` required every struct of the shell's type to come from a marker (an external). Structs that the header spells as text (`array<Pair,2>`, `ptr<function,Pair>`, compact `()->Pair{`) only get turned into externals by the regexes in `addArgTypesToExternals`/`addReturnTypeToExternals` when they're the whole type with the expected whitespace, so nested or compact ones stayed text, `wgslStructs` was empty, and the check failed with two identical spellings. Main compared spellings only (header text vs. resolved JS type) and resolving the shell type declared the struct.

Fix: compare spellings as before, and check identity only for the structs that come from markers: each marker type's span in the spelled-out header must cover exactly the same struct nodes (in order) as the shell's type at that offset. Structs spelled as text match by name. When some struct was text, the header gets the shell's `typeParts` (struct nodes) instead of the text, so the struct is referenced, declared and renamed consistently by the flattener (the struct isn't otherwise referenced by the function). When every struct came from a marker the header is the unmarked text as before, so existing output is unchanged.
Rejected: widening the regexes in externals.ts to register nested names (more regex guessing on WGSL text, and still wouldn't make the header reference the node for the compact return form); dropping identity checks altogether (an external named like the shell's struct but being a different struct would pass silently).

## #4 External key == raw parameter name

Root cause: the header was built with `${argInfo.identifier}` from the marked text, so an identifier replaced by an external leaked its private-use marker. Main replaced the external everywhere, the parameter's name included (`fn f(v: f32) -> f32 {return v;}`).
Fix: unmark the identifier into parts, so the parameter is printed as the external's name (same text as main). Error messages use `describeMarked` so markers never leak there either.
Rejected: excluding locally bound names from replacement (arguably nicer, but changes main's output, which is the spec).

## #5 Switch pruning with raw `break`

Root cause: `containsBreak` only looked at structured `breakStmt` nodes; raw statements/expressions are opaque. Main tested the consequent text with `/\bbreak\b/`.
Fix: raw statements, raw expressions in statement position and expression statements wrapping a raw expression count as breaking when a text part matches `\bbreak\b` (same conservative test as main). Also looks into `attributedStmtKind`. Output now byte-identical to main.
Rejected: walking every raw node anywhere in the statement (would have to stop at declarations to avoid cycles, e.g. raw fns reference themselves, and expressions can't hold a break anyway).

## #3 Declarations dropped with a folded call

Root cause: a `declare` only reaches the module through the `useKind` in the body of the function that mentions it; when a fold (`h().length`) drops the only call of `h`, `h` and its declaration are unreachable.
Fix: `explicitRootProbe` in `core/resolve/moduleRoots.ts`, reported by `TgpuDeclareImpl`'s resolve; `generate` passes the probe's payloads to `moduleOf` as extra roots, after the regular ones, so declarations that are referenced anyway keep their place (no existing snapshot moved) and only otherwise unreachable ones are appended. Probe, again, so that cache hits in later resolves of a namespace replay it.
Checked: `declare('const_assert ...')` is the only way to get a const_assert from user code (no const_assert API), covered by the same test. console.log fallback: the fallback drops the arguments (main too, side effects included), so a helper called only there has no reference and is dropped, which is the "ordinary resource nothing references" case and stays dropped; a `declare` used inside such a helper is still emitted through the probe. Not bringing back "emit everything resolved": the folded `h` itself is not emitted (main emitted it), only its declarations. Output order differs from main for the folded case (K after `run`), irrelevant at module scope.

## #6 Struct nodes cached on the schema

Root cause: `defineLazyWgsirNode` replaced the getter with an own value property on first access: (i) `Object.defineProperty` throws on frozen schemas; (ii) the name hint was read once, so `$name` after a resolve (or a child renamed after its parent's node was built) never reached the output.
Fix (`src/data/wgsirNode.ts`): the getter stays. The cached node lives in a holder `{ node, generation }` under a non-enumerable symbol property, or in a WeakMap when the schema isn't extensible. `startGeneration()` (called by the `ResolutionCtxImpl` constructor) bumps a global counter; the first access in a new generation re-runs `compute` and copies the fresh struct's hint into the cached node. `compute` reads the children's nodes, so nested structs refresh through their own getters, and each schema refreshes at most once per resolution (linear on DAG-shaped schemas). Still one node per schema. `docs/ir.md` paragraph rewritten.
Alternatives: refreshing in `ctx.resolve(schema)` / the validation walk only (misses schemas that generation reaches through `typeNodeOf` directly: buffer var types, params, expression types, which is most of them); a WeakMap for every schema (an extra map lookup on every node access, while the own property keeps the common case a property read); building a new node per resolution (breaks "one node per schema", and node identity is what the flattener names).
Cost: struct/array/etc. node reads go through a getter every time instead of an own data property (one symbol property read + one compare). Didn't run the perf bench: it rebuilds `dist` in the shared checkout. Worth a look by the perf engineer.
Semantics note: the hint of a node can change after it was handed out (`resolveToIR` module) if the struct is renamed and resolved again; a namespace that already flattened the struct keeps its name (as main's memoization did).

## #7 Exponential validation

Root cause: `assertRepresentable` recursed into every field without memo; DAG-shaped structs (21 schemas, 2^20 paths) took 171 ms at depth 20.
Fix: per-context `Set` of schemas that passed (`#representableSchemas`); a schema is added only after its check passed, so a caught failure isn't remembered as valid. Per context because the buffer check depends on the context's extensions. Test: depth 30 (31 structs, 2^30 paths) resolves instantly; the old walk would time out.

## #13 Vertex attributes in loose schemas

Root cause: main normalized attribute objects (`layout.attrib`) to `formatToWGSLType[attrib.format]` in `resolveUnstruct`, `resolveDisarray` and for loose-decorated inner types; the IR node builders only looked for `'~wgsir'`.
Fix: `looseMemberSchema` in `vertexFormatData.ts`, used by the `unstruct`, `disarray` and (loose-)decorated node getters. Put it there instead of `wgsirNode.ts` to avoid a `wgsirNode` ↔ `vertexFormatData` import cycle. Output matches main's (apart from main naming unnamed resolved items `item`).

## Re-running the reviewer's probes against the live tree

`raw`: no differences from main left. `dag`: only the folded `length` helper isn't emitted (intended, see #3), DAG timings now flat. `more`: K placed after the caller and `h` not emitted (#3), nested resolve emits into the nested result (#1 note). `state`: `retry` (failed resolve, then retry in the same namespace) now emits x, h and y at groups 0 and 1. Main emitted only y plus a call to the undeclared `h`, so this is better than main. The bare `first` error message (no resolution trace) was already like that at the reviewed commit, not mine.

## Hurdles

- `flattenWgsl.ts` was mid-edit by its owner twice (`#pending`, `#chain` undefined), which broke every suite for a minute; waited and re-ran.
- `oxlint`/`oxfmt` given individual file paths in this worktree report "0 files"; directories work.
