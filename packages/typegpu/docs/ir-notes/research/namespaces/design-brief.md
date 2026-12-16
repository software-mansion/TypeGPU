# Superseding namespaces: design brief for the prototype round

Read this whole file before starting. It is shared by four prototype agents. Each has its own section at the end.

## Where we are

TypeGPU's branch `typegpu-ir-scaffold` generates a name-free IR module (references are node identity, nodes carry name hints) and a flattener assigns names and prints WGSL/GLSL/JS/WASM. Background: `packages/typegpu/docs/ir.md`, `packages/typegpu/docs/ir-port.md`, `packages/typegpu/docs/ir-report.html`.

A "namespace" (`tgpu['~unstable'].namespace()`, passed as `names:` to `tgpu.resolve`) is a stateful object shared by several resolve calls. Three studies of it are done. Read them, they are the evidence base:

- `usage/REPORT.md` (same folder as this file): who uses namespaces and why.
- `internals/REPORT.md`: what shared state costs inside the port, 14 mechanisms (M1..M14), 42 behaviour variants (V1..V42).
- `priorart/REPORT.md`: how linkers, WESL, naga_oil, Three's NodeBuilder, Rollup etc. solve it, and twelve candidate designs (D1..D12).

Findings that matter here:

1. `@typegpu/three` is the only real consumer of sharing. It needs: declarations installed exactly once in a host-owned shader, no name clashes, the final identifier of a function or variable, the declaration text of a specific function even if it was first reached as someone's dependency, the set of host (TSL) values a function transitively reads, an analysis pass with no output, and re-entrant use (a host node built during generation triggers another TypeGPU resolve). Today it gets identifiers by resolving a one-identifier template a second time, finds declarations by name in a list it accumulates itself, and loses host dependencies whenever a helper is a cache hit (verified bug).
2. Pipelines create a fresh namespace per resolve. They only need a naming strategy. GL needs the opposite of a namespace: two complete outputs that agree on names.
3. A namespace conflates three facts that should be separate: **generation identity** (this specialization was generated, here is its IR), **spelling** (this declaration is called `foo_1`), and **installation** (this declaration's text is already in that output). On main the first and third were one thing. The IR split them and most of the port's fix machinery (claims, named vs emitted, effect replay, rollback overlay, lowering aliases) manages the gaps.
4. Facts that belong to a whole module (bind group and binding numbers, `enable` directives, log IDs, the immediate) have no defined owner when outputs are produced piecewise. Sequential resolves in one namespace collide on `@group(0) @binding(0)` on main and on the branch.

## The design under test

Replace the namespace with three separate things.

**A. Complete, structured link results.** A link takes roots, assigns names, orders declarations, numbers bindings, and returns records, not just a string:

```ts
interface DeclarationRecord {
  readonly id: object;                 // the declaration's IR node: stable identity
  readonly name: string | undefined;   // final spelling (undefined for nameless raw declarations)
  readonly code: string;               // this declaration alone, in the link's target language
  readonly deps: readonly DeclarationRecord[]; // direct dependencies
}
```

A one-shot link of a set of roots is always complete and self-contained. `tgpu.resolve(items)` without a namespace is that. Several complete outputs that agree on names and bindings are projections of one link (one naming and numbering pass, then one output per set of entry roots).

**B. A linker scope for hosts that learn their inputs over time.** This is what supersedes the namespace. Working name `tgpu['~unstable'].linker({ target?, names? })`. It is an append-only catalogue of records with these rules:

1. `linker.describe(item)` (name open) generates the item if needed, links its closure, and returns `{ entry: DeclarationRecord, roots, enables, ... }`. It is **idempotent and non-consuming**: asking again returns the same records. Asking for an item that was first reached as a dependency returns its record.
2. A declaration gets its name the first time it is committed to the linker and keeps it for the linker's life. Names are assigned in a defined order (dependencies first, roots in request order).
3. The linker has **no emitted set**. Installation belongs to the host. A host that wants exactly-once installation keeps a set of record ids, or maps each record to a canonical host object (for Three: one `TSL.code(record.code, record.deps.map(include))` node per record, so Three's own include mechanism gives exactly-once and dependency order). A delta view ("what is new since I last asked") is a small helper on top, and is how the deprecated `names: namespace` path can be kept alive.
4. A failed describe commits nothing.
5. **Re-entrancy:** a describe (or resolve) that starts while another one is still generating runs to completion and commits first. The outer one, when it links, finds those declarations already named. There are no ancestor claims: nothing depends on which declarations the outer call had "reached" before the inner one started. This intentionally drops the branch's current rule ("a nested resolve returns only what the outer has not reached").
6. Module-level facts are owned by the linker: group and binding numbers are pinned when first committed and never change, a late conflicting explicit pin throws before anything is committed, `enable`s are reported per request so the host can put them in its header.
7. A linker is bound to one target language and one lowering policy.

**C. Generation reuse as an invisible cache.** Caching generated IR is an optimisation with no observable semantics. Cached IR contains no names. For the cache to be invisible, a cache hit must bring back every effect of the original generation (layouts and bindings used, immediates, log sites, explicit roots, schema reads, host values read) and every input generation can observe must be in the key (`internals/REPORT.md` V27 found `enableExtensions` missing). The open question is whether those effects can be *derived from the IR* (side tables keyed by node, explicit roots stored on the owning function node) instead of recorded per cache entry and replayed.

## Ground rules for every prototype

- You work in your own git worktree of the repo (your current directory), branched from `typegpu-ir-scaffold`. Commit your work locally on your branch with clear messages. **Do not push. Never open PRs or issues.** Do not touch other checkouts.
- A prototype is evidence, not a product. Prefer the smallest change that answers your questions. Where you stop short, say exactly what is missing.
- Tests: `pnpm vitest run --project='!browser' <path>` from the worktree root. Type check: `pnpm run test:types`. Lint/format: `pnpm run test:style`. Never run vitest with `-u` from the repo root. If a snapshot must change because behaviour changes on purpose, edit it by hand or use `-u` with one explicit file path from inside that package's directory, and list every changed expectation with the reason in your report.
- Bundle size: `packages/typegpu/docs/ir-notes/bench/bundle-size.mjs` (read `packages/typegpu/docs/ir-notes/bench/README.md` first). Timing: `packages/typegpu/docs/ir-notes/bench/perf.mjs`. Compare against the parent commit, interleaved, not against old numbers.
- Write `REPORT.md` and a short `journal.md` (hurdles, dead ends, surprises) into your scratch folder (given in your task). The report must have: what you built (API as it ended up, with a short code sample), what you measured (lines added/removed by file, bundle bytes, timings, tests passing/failing/changed), which of the brief's rules held and which you had to change and why, problems you found, and what you would do differently. Mark anything not verified by running it.
- Do not start subagents.

## Prototype 1: catalogue and the Three.js integration (scratch: `proto-catalog/`)

Build B (rules 1-4 and 6's `enable`s) far enough to port `packages/typegpu-three/src/typegpu-node.ts` off namespaces, and port it.

- Extend the flattener's per-declaration output with identity and direct dependencies (`FlattenedDeclaration` in `packages/typegpu/src/wgsir/target.ts`; the GLSL flattener in `packages/typegpu-gl/src/glsl/flattener.ts` already tracks dependencies per output). Both WGSL and the GL target must work, because Three has a WebGL path.
- Add the linker scope with `describe` and a name lookup. Keep the existing `names: namespace` path working untouched (other prototypes look at removing it).
- Port `@typegpu/three`: no second resolve of `template: 'impl'`, no `$var$` template for bridge variables, no `existingDeclarations` search by name, one canonical `TSL.code` node per record with its dependencies as includes. Fix the dependency leak (`usage/REPORT.md` 2.1 "a verified dependency leak"): the host values a function transitively reads must come back when a helper is a cache hit. Try to remove the throwaway "analyze" namespace.
- Run the experiment from `priorart/REPORT.md` ("Riskiest unknown" under recommendation 1): A and B share H → S and one accessor; inspect A only then build B; expose H directly afterwards; both orders; a second stage; a second builder; a caught nested failure; a bridge variable; void return. Assert on the final builder strings where the existing test fixtures allow it. Report what Three's builder actually does with canonical include nodes (sub-builds, `getNodeType` before `generate`).
- Measure: lines in `typegpu-node.ts` before and after, lines added to core, bundle bytes of the resolve bundle, and whether the existing typegpu-three, namespace and resolve tests still pass.

## Prototype 2: nested semantics and what can be deleted (scratch: `proto-nested/`)

Adopt rule 5 and rule 3 inside the existing implementation and delete what they make unnecessary.

- Change nested resolves that share a namespace to "inner completes and commits first, outer finds its declarations already emitted". Remove the claims machinery (M1 in `internals/REPORT.md`: `Claim`, `ClaimedNames`, `ClaimedDecls`, `CachedResolve.deps`, `#reached`, `addRoot` as claim carrier, `FlattenState.claims`/`reserved`, the GL and lowering hooks) and anything else that only served it (the report infers lazy effect frames and `loggingLazy`; verify).
- Then make `tgpu.resolve` without a user namespace, and pipelines, use a throwaway flatten state so that the commit/rollback overlay (M6) and the lowering-namespace machinery (M8) are only needed for a user-supplied namespace. Remove them from the default path, or show why you cannot.
- For every test whose expectation changes, record the scenario, old and new output, and whether the new output is valid on its own and when joined in order (for WGSL, and note the GLSL ordering consequence). Pay particular attention to bind group numbers of resources declared by a nested resolve (V13, V20) and say what the defined behaviour should be.
- Check `packages/typegpu-three` tests still pass (Three relies on re-entrant resolves).
- Measure: lines removed by file, bundle bytes (resolve bundle, both bundlers), resolve time on the standard workloads and the "re-resolve an emitted pipeline in a shared namespace" case, test counts.

## Prototype 3: effects derived from the IR instead of replayed (scratch: `proto-effects/`)

Test part C. Today a cache hit replays recorded probes (M2: `packages/typegpu/src/core/resolve/probe.ts`, `#collect`/`#reportAll`/`#reuse`/`#store` in `packages/typegpu/src/resolutionCtx.ts`, `core/resolve/bindingUse.ts`, `core/resolve/moduleRoots.ts`, `data/wgsirNode.ts`, the log generator).

- For each effect in the "Memoization × effects matrix" of `packages/typegpu/docs/ir-port.md` (layout use, binding use and stage visibility, immediate use, log use, explicit roots, schema reads), decide whether it can be derived by walking the final module with side tables keyed by node (node → layout, node → resource, node → log site) or by storing it on the owning node (explicit roots as an operand of the function node). Implement the derivation for as many as you can and delete the corresponding recording and replay. The flattener already walks every reachable declaration, so try to fold the collection into that walk rather than adding one.
- Close the cache-key hole V27 (`std.extensionEnabled` reads `enableExtensions`, which is not a cache input). State the rule that makes such holes impossible (for example: generation can only read resolve options through slots) and say how far the code is from it.
- With effects derived, try moving the generation cache out of the namespace (per root, or one global weak cache) and say what breaks: shell-less repository identity, log generators (IDs and buffers are baked into cached IR today), the test-only generator override, garbage collection tests.
- Measure: lines removed and added by file, bundle bytes, timings (cold resolve, warm resolve in a shared namespace, re-resolve), test counts. Say plainly which effects resisted derivation and why.

## Prototype 4: one link, several complete outputs, and owned binding numbers (scratch: `proto-projection/`)

Test part A's projections and rule 6.

- Add a link result for the WGSL target that exposes records (id, name, code, direct deps) and can produce several complete outputs from one naming and numbering pass: `plan.output(entryRoots)` returns a self-contained module containing exactly the closure of those roots, with the same names and the same `@group/@binding` numbers in every output. The GL package already does a per-stage version of this (`packages/typegpu-gl/src/glsl/stages.ts`, `flattener.ts`); reuse its shape where sensible and say what a shared implementation would look like.
- Use it to fix the disco docs example (`apps/typegpu-docs/src/examples/rendering/disco/index.ts` around line 102 shares one namespace across six pipelines and gets incomplete modules; its test snapshot pins that) without a namespace, and to offer per-stage WGSL modules for a render pipeline as an experiment (do not change the default pipeline path).
- Define and implement binding numbering for outputs that are joined or that must agree: who owns group indices and automatic binding numbers, what happens to explicit `$idx` pins, the catch-all group, stage visibility, and what a caller gets back (`usedBindGroupLayouts`, `catchall`) for a projection. Then define the incremental case (rule 6): numbers pinned at first commit, a later conflicting pin fails before mutation. Show it fixes V23/V24 from `internals/REPORT.md` (the open problem "binding numbers across sequential resolves") in a prototype, even if only behind a new entry point.
- Also settle `enable` directives and literal names in templates for joined output (V26, V28).
- Measure: lines added by file, bundle bytes when the feature is unused (it must tree-shake or cost almost nothing on the default path) and when used, time for one link plus N projections against N separate resolves, tests.
