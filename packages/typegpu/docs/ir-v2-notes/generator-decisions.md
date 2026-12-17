# The v2 generator: decisions that are already made

This file is the design brief for step 5 of the plan (the generator on the IR). It is read together with `BRIEF.md` in the same folder. Every decision below comes from a measurement or a finding of this run or of v1; the source is named so you can check it. If you find one of them wrong, say so with evidence, do not silently work around it.

`S` is this folder.

## What exists on `ir-v2` when you start

| Piece | Where | Report |
| --- | --- | --- |
| IR spec: 106 kinds, kind table, `forEachChild`, `mapChildren`, validator | `packages/typegpu/src/wgsir/index.ts`, `meta.ts`, `source.ts`, `entryIo.ts`, `docs/ir.md` | `S/spec/REPORT.md` |
| Type rules on nodes | `packages/typegpu/src/wgsir/typing.ts`, `typeNodes.ts` (shared vector and matrix nodes, open structs), `layout.ts` | `S/typing/REPORT.md`, `S/typing-final/REPORT.md` |
| Flattener: shared pass (discovery, names, order, transaction), WGSL printer, `Target` | `packages/typegpu/src/wgsir/flatten/` (`shared.ts`, `state.ts`, `wgsl.ts`, `children.ts`) | `S/flatten/REPORT.md` |
| Tokenizer and front end for user WGSL (`rawSource`) | `packages/typegpu/src/wgsir/tokenize.ts`, `core/resolve/rawSource.ts`, `externals.ts` | `S/raw/REPORT.md`, `S/raw-reconcile/REPORT.md` |
| Std as data: descriptors, signature families, one emitter | `packages/typegpu/src/std/*`, `std/signatures.ts`, `core/function/dualImpl.ts`, `callArguments.ts`, `tgsl/stdLowering.ts` | `S/std/REPORT.md` |
| Linker on the string generator, namespaces removed | `core/resolve/link.ts`, `linkCapture.ts`, `bindingTable.ts`; contract tests `tests/link.test.ts`, `link.review.test.ts` | `S/linker/REPORT.md` |
| Acceptance: corpus of old output, `wgsl-equiv`, v1's regression tests with a findings checklist | `packages/typegpu-testing-utility/wgsl-equiv`; the baseline to compare against is `S/corpus-3/base` (captured on the last commit of the string generator, `f68ea99c7`) | `S/corpus/REPORT.md`, `S/corpus-2/REPORT.md`, `S/tests/REPORT.md`, `S/tests/CHECKLIST.md`, `S/tests-linker/REPORT.md` |
| v1's generator, for reference only | `S/ref/packages/typegpu/src/tgsl/`, `resolutionCtx.ts`, `core/resolve/` | `S/ref/packages/typegpu/docs/ir-port.md` |

Research that decides the shape of the generator: `S/builders/REPORT.md` (how nodes are built), `S/typing-inventory/REPORT.md` (what stays on JavaScript objects; read "Boundary for v2" and "Identity compatibility"), `S/visitors/REPORT.md` (walks and rewrites).

## Decisions

1. **Generation never builds a string of code, never invents an identifier, never indents, keeps no declaration list.** It returns nodes. A module is its roots; declarations are found by reachability.

2. **An expression is its node. There is no snippet wrapper.** Generation of an expression returns either
   - an IR expression node, whose type is the type node at index 1, or
   - a **box**: an instance of one small class that holds a JavaScript value that is not shader code (a captured object, a schema, a function, a slot, a resource, a vector or struct instance known at generation time, a string, `undefined`).
   Never tell the two apart by shape. A JavaScript array can look like a tuple and a bare number can be a kind (`S/builders/REPORT.md`, "Removing the snippet wrapper"). A number or boolean known at generation time is a literal node (the value is readable at index 2), so folding needs no box for scalars.

3. **Facts that a node cannot carry live on scope bindings or are derived when a decision needs them.**
   - Origin and ownership: derived from the node for globals, parameters, members, indexing and single-component swizzles; recorded on the function's local binding for locals; never stored per expression. The exceptions the research found (an explicit copy, an alias, a borrowed parameter) are recorded on the binding.
   - The implicit-pointer fact is not part of a pointer type node. It is a bit on the binding, passed to the typing functions as an argument.
   - Possible side effects: asked at the few sites that omit, duplicate or reorder an expression, computed by a walk that uses the effect bit on std descriptors, treats calls to user functions and raw code as effectful, and stops at references.

4. **Types are type nodes.** Use `wgsir/typing.ts` for every type question. Schemas stay only where JavaScript semantics need them: constructing values, `std.typeOf`, attributes that belong to a holder (member, parameter, result), loose and vertex-format layout, auto-structs under construction. Do not keep a reverse map from type node to schema. Follow WGSL's rules; the old tag comparison for arrays, pointers and atomics survives only as the named compatibility predicate until its three users are fixed.

5. **One choke point for typed calls.** Overload choice, conversion of arguments, folding on the CPU and the result type happen in one place for std functions, operators and constructors (`core/function/dualImpl.ts`, `callArguments.ts`), and that place builds the call node. No call site supplies a result type or converts arguments on its own. Nodes are plain tuples written in place; per-kind builder functions cost bytes and caught nothing (`S/builders/REPORT.md`).

6. **Memoized generation is a pure function of its inputs plus recorded effects.** A cache entry is the generated node plus the list of effects generating it reported: bind group layouts used, automatic bindings used, the immediate, log uses, explicit roots (`declare`), schema reads. Effects are replayed on every hit, also for lazies. Anything else generation reads (slot values, target language, extensions, varying locations, the log generator) is part of the key. v1 found each row of this table through a reviewer; it is in `S/ref/packages/typegpu/docs/ir-port.md`, section "Caching". Design the list first. The five linker defects in `S/tests-linker/REPORT.md` are the tests for it.

7. **Per-resolve facts are not on nodes.** Bind group and binding numbers are a table on the module keyed by the shared attribute nodes. Nothing patches a node that a cache entry holds, with one exception inside a function that is still being generated (`let` becoming `var`).

8. **Names exist only in a flattening.** `tgpu.resolve` and a pipeline flatten with a fresh state. A linker keeps one state and commits per request; a request that throws leaves nothing. The linker's public contract and its tests stay as they are. Its string-generator internals (`linkCapture.ts`, tokens for names and numbers, cache layers) are replaced by the flattener's records and transaction; v1's version of that is `S/ref/packages/typegpu/src/core/resolve/link.ts`.

9. **User WGSL is a raw node.** `rawSource` gives the header, the body as text and references, the directives and the declared names. A reference becomes the declaration node in `parts`. Directives become directive nodes of the module. Declared names are reserved by the flattener before it names anything. No second scan of text anywhere.

10. **Output may change once.** No node or flag exists to reproduce an old spelling. Acceptance is: every WGSL output validates with Naga wherever the old output did; `wgsl-equiv` finds the new corpus equivalent to the old one, with every difference explained; v1's regression tests pass, and their `it.fails` flip to `it`; `assertValidModule` runs on every generated module in tests. Inline snapshots are updated in one sweep after that, one file at a time.

11. **Struct construction evaluates in tuple order.** Where JavaScript source order differs from member order and an argument may have side effects, the generator hoists into `let`s. No target reorders.

12. **Size is measured at every checkpoint** with the bench scripts (`S/ref/packages/typegpu/docs/ir-notes/bench/`, copies under `S/std/bench` and `S/raw`): default resolve path, data-only entry, all exports, esbuild and Rolldown, minified and brotli. The string generator at the start of this run is the baseline: resolve 309,208 / 74,062 (esbuild) and 178,526 / 44,018 (Rolldown). New capabilities (the parser, CPU targets, the validator) sit behind their own entry points and must not appear on the default path.

13. **Walks and rewrites use the kind table** (`forEachChild`, copy-on-write `mapChildren`). Printers are hand-written switches with a `never` check in `default`. A rewrite never writes into a node another module can reach (`S/visitors/REPORT.md`).
