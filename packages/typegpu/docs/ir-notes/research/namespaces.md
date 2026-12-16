# Namespaces: what they are for, and what should replace them

A study done after the port. Three surveys and four prototypes sit behind it, in [`namespaces/`](./namespaces). The prototypes are branches off `typegpu-ir-scaffold` at `23df8e109`. They were built separately, and then combined into one implementation on the branch `ir-linker`, see [The combined implementation](#the-combined-implementation).

## Recommendation

Replace `tgpu['~unstable'].namespace()` with a **linker**. A link result is a set of declaration records, not a string. A long-lived linker is an append-only catalogue of those records that the host queries as often as it likes. It does not track what was emitted. The host owns that.

```ts
import { unstable_link, unstable_linker } from 'typegpu';

interface DeclarationRecord {
  readonly id: object; // the declaration's IR node
  readonly name: string | undefined; // final spelling
  readonly code: string; // this declaration alone, in the target language
  readonly deps: readonly DeclarationRecord[]; // direct dependencies
}

// One shot. Always complete.
const linked = unstable_link([pipelineA, pipelineB]);
linked.output([pipelineA]).code; // a complete module for a subset, same names and bindings
linked.output([linked.entryPoints[0].record]).code; // one module per stage

// Over time. Replaces the namespace.
const linker = unstable_linker({ target });
const a = linker.describe([fnA]); // { entry, roots, fresh, tail, usedBindGroupLayouts, catchall }
a.entry.name; // the identifier, no second resolve
linker.describe([helper]).entry === a.entry.deps[0]; // first reached as a dependency
linker.describe([fnA]).entry === a.entry; // asking again changes nothing
linker.output([fnA]).code; // a complete module at any time, with the numbers given so far
```

`tgpu.resolve` without a namespace stays what it is: a fresh link, complete output.

## How namespaces are used today

Source: [`namespaces/usage.md`](./namespaces/usage.md).

Namespaces were proposed for Three.js (#1690, #1692) with three parts: later calls omit what earlier calls emitted, names never clash across calls, and `ns.on('name')` reports the identifier each resource got. The third part was removed as unused in #2363.

| Consumer | What it needs | How it gets it today |
| --- | --- | --- |
| `@typegpu/three` | Each declaration installed once in a shader Three assembles from many nodes | A namespace per builder, stage and pass. A cache hit prints nothing. |
| | No name clashes across those pieces | The namespace's shared set of taken names |
| | The final identifier of a function or bridge variable | Resolves a one-identifier template a second time and relies on the cache hit printing only the name |
| | The text of one function, even if it was first emitted as a dependency | Accumulates every `declarations` list and searches it by name, then re-parses the text for the return type |
| | Re-entrant use: a TSL node built during generation triggers another resolve | Works by accident of the claim rules |
| | An analysis pass with no output | A second, throwaway namespace |
| Pipelines | A naming strategy | A fresh namespace per resolve. Nothing is shared. |
| `@typegpu/gl` on main | Two complete stage outputs that agree on names | A side map of names next to the namespace. Sharing a namespace between stages throws (#3532). |
| Disco docs example | Compile six pipeline variants | Shares one namespace by mistake. Five of its seven modules fail Naga. The snapshot pins that. |

So one consumer needs sharing, and it uses the namespace mostly as a workaround for a missing question: "what is this called, and where is its declaration?"

Verified defects of the current mechanism:

- When two `toTSL` functions call a helper that reads a TSL value through a bridge variable, the second one never assigns the bridge. The helper is a cache hit, so its getters do not run.
- Inspecting one function and then building another leaves their shared helper out of the shader.
- Wrapping a function that the outer function already calls throws "function declaration wasn't found".
- Two resolves into one namespace both print `@group(0) @binding(0)`. On main and on the branch.
- `std.extensionEnabled` reads an option that is not part of the cache key. A plain resolve after an `f16` prepass prints the `f16` branch without `enable f16`.
- Resolving to GLSL after WGSL in one namespace omits what the WGSL resolve emitted.
- Names a template declares literally are not reserved. A generated `helper` collides with a template's `fn helper`.

## What the namespace conflates

Source: [`namespaces/internals.md`](./namespaces/internals.md).

Three facts are stored as one:

1. **Generation identity.** This specialization was generated. Here is its IR.
2. **Spelling.** This declaration is called `foo_1`.
3. **Installation.** This declaration's text is already in that output.

On main, generating an item also emitted it, so the first and third were the same thing. The IR separates generation from printing, so an item can be cached and never emitted (a `resolveToIR` prepass, a nested resolve, a failed flatten). Most of the port's fix machinery manages that gap: claims, the split between named and emitted, effect replay on cache hits, the rollback overlay, lowering aliases. That is about 800 lines, 1.8 to 2.0 kB brotli on the default path, and 22 of the 65 confirmed review findings.

A fourth kind of fact has no owner at all: what belongs to a whole module. Bind group and binding numbers, `enable` directives, log IDs, the immediate.

## The rules

These are the rules the prototypes tested, as amended by what they found.

| # | Rule | Result |
| --- | --- | --- |
| 1 | `describe(item)` is idempotent and never consumes. An item first reached as a dependency has a record. | Held. |
| 2 | A declaration is named when it is first committed and keeps that name for the linker's life. Dependencies first, roots in request order. | Held. |
| 3 | The linker has no emitted set. The host installs. For Three: one `TSL.code(record.code, record.deps.map(include))` node per record, and Three's includes give exactly-once and order. | Held in 14 scenarios on WGSL and on the WebGL path, checked against `builder.getCodes(stage)`. Five of the 14 fail on the current integration. |
| 4 | A failed describe commits nothing. | Held. A nested child that succeeded inside a failed parent stays installed in the host. Harmless. |
| 5 | Re-entrancy: a describe or resolve that starts while another is generating runs to completion and commits first. No ancestor claims. | Held. Fixes the "declaration wasn't found" throw, and a use before declaration in Three's GLSL output. |
| 5b | Never paste the text of a nested resolve into outer code. Ask for the name. The lookup emits nothing and records a dependency, so the outer link emits the declaration. | New. Eight existing test cases paste text and get declarations inside a function body or lose them. Only tests do this. In the combined linker the dependency is a `deps` edge on the caller's record, and anything memoized on the way has to replay it, lazies included. |
| 6 | The linker owns module-level facts. Explicit `$idx` pins go first, then the catch-all group, then other layouts in first-use order. Numbers are fixed at first commit. A late conflicting pin throws before anything is committed. One catch-all group index per linker, bindings appended. `enable`s are fixed when the linker is created and go in a header. Names a template declares are reserved before generated names. | Held, and amended by the example sweep. Unique group numbers for a whole link go past `maxBindGroups`, so a link can number per item. One catch-all layout for every output goes past per-stage limits, so an output gets the bindings it uses. A moved pin throws. Fixes the open problem "binding numbers across sequential resolves". |
| 6b | Checks that concern one module run per output: at most one immediate, and with per-item numbers no two layouts at one index. | New. Two pipelines with different immediates could not share a link. |
| 6c | The host's own names are reserved: what a template or a `tgpu.declare` spells out, and what the host declares elsewhere (`reservedNames`). | New, from the review and from the Three renderer test. |
| 7 | One target and one lowering policy per linker. | Held. |
| 8 | Generation reuse is scoped to a session with a fixed capture environment. The linker owns one. For Three that is one per builder and stage. | Changed. A global cache is observably wrong: five tests saw stale JavaScript captures, and Three's generation reads builder state. |
| 9 | What a cached item uses is derived from the declarations reachable in the final module, in the discovery pass that numbering and printing share. Explicit roots stay as recorded edges, because folding can remove the function that owned them. | Mostly held. "Used" changes meaning: a layout referenced only by folded code is no longer reported. Not taken on the default path, where it measured slower. The combined linker uses it for every output and for numbering. |
| 10 | Generation reads resolve options only through tracked slots. | The `extensionEnabled` hole is closed that way. Nothing enforces the rule yet. |

## Evidence

| Prototype | Branch | What it showed |
| --- | --- | --- |
| Catalogue and Three port ([notes](./namespaces/proto-catalogue.md)) | `three-tsl-catalogue-prototype` at `5bf3836ed` | `typegpu-node.ts` 611 to 540 lines. Gone: the second resolve of `template: 'impl'`, the `$var$` template, the search by name, four stage-data classes, the analyze namespace. Core: 120 lines for the linker, 30 in the flatteners. No existing test changed. 4,917 tests pass. |
| Nested rule ([notes](./namespaces/proto-nested.md)) | `nested-namespace-semantics` at `408d8b5ad` | The whole claims machinery and the lazy effect frames deleted: 271 lines. Default path on a throwaway flatten state. Resolve bundle 382 B brotli smaller with esbuild, 637 B with Rolldown. 4,178 tests pass after the listed expectation changes. |
| Effects from the IR ([notes](./namespaces/proto-effects.md)) | `derive-effects-from-ir` at `a9fde9593` | All six probes and their replay deleted. Net 170 fewer lines. As a separate walk it is slower cold (8.94 to 10.76 µs on a small pipeline) and 200 B brotli larger. Fold it into discovery. |
| Projections and binding ownership ([notes](./namespaces/proto-projection.md)) | `linker-projections` at `bfdfdd79a` | One link, several complete outputs. Disco: all seven modules pass Naga. A vertex function with six fragment variants: 0.135 ms as one link, 0.294 ms as six resolves. Unused cost 144 B brotli with esbuild, 201 B with Rolldown. 4,901 tests pass. |

The bundle and line numbers come from separate branches and do not add up.

## The combined implementation

Branch `ir-linker`, off `typegpu-ir-scaffold` at `bec6de965`. One linker with every rule above, in [`core/resolve/link.ts`](../../../src/core/resolve/link.ts) and [`core/resolve/bindingTable.ts`](../../../src/core/resolve/bindingTable.ts). `unstable_link` and `unstable_linker` are named exports of `typegpu`. `@typegpu/three` runs on it. `namespace()` is deprecated and still works.

What each prototype contributed:

| From | Taken | Left out |
| --- | --- | --- |
| Nested rule | The base. Names transaction (`SharedNames.begin()` gives an overlay, `commit()` publishes it), no claims, a throwaway flatten state on the default path. | Its removal of probe frames around lazies. A lazy can ask a linker for a name, and a reuse of the lazy needs that declaration too. |
| Projections | `link` and `output`, the binding table, pins and catch-all rules, per-output immediate check, template name reservation, one root per linker. | Its `records` array on the flatten state. Its two-pass flatten for dependencies. One catch-all group object for every output. |
| Catalogue | `describe`, records with `deps`, the Three port, the 14 installation scenarios, GLSL helper state per linker. | Its own linker class and its rejection of bindings. |
| Effects from the IR | Extension checks as tracked slots (rule 10). The session rule (rule 8). Reading what an output needs off its declarations (rule 9), for every output of a link. | Deleting the probes on the default path. Re-measured on a quiet machine: particles +10.7%, procedural +3.2%, fresh pipeline 6.9 to 7.5 µs against 7.7 to 9.5 µs. |

How it fits together:

- **One hook.** `FlattenState.record(decl, entry, deps, source?)` is called by the WGSL and the GLSL flattener for every declaration they print, and once more with no declaration for the module itself (template text, root dependencies). The flatteners collect `deps` while printing, so there is no second pass. Without the hook nothing is collected. `source` is the generated declaration when the target rewrote it (GLSL storage buffers).
- **One transaction per request.** `describe` generates first, with the linker's namespace as generation cache. Then it numbers bindings on the linker's table, opens a names transaction, reserves the literal names of the template and of new `tgpu.declare`s, flattens, and commits. Records, the table, per-item facts and directives are published after the commit. A throw anywhere before that leaves the linker as it was. Target state (GLSL helpers, rewritten storage buffers, texture and sampler pairs) is staged the same way.
- **Nested requests.** A `describe` that starts during generation runs the same sequence to its end. Its roots are then reported to the generating context as explicit roots, and stored with the declaration being generated (`includedWith`). The linker turns them into `deps` of that declaration's record. So code that pastes a name gets the declaration from any output, also when the code is a cache hit, and also when the output is rooted at a record.
- **Outputs.** `output(roots)` is a closure over records in commit order, plus the header. What it needs is read off its declarations: the `@group` and `@binding` attributes of its variables, the immediate behind a variable, the log behind a logging function. Items and records give the same answer.
- **Numbering.** Only variables that end up declared are numbered. The linker walks the request's module once before numbering and stops at committed declarations. Code that was folded away takes no group index.
- **Namespaces stay separate.** A namespace is used with several roots and must not retain resources, so it has no binding table. Its numbering collision is unchanged and pinned by a test. It is deprecated in favour of the linker and is no wrapper around it.

Decisions made while combining:

- `describe` takes an array. A vector instance is an array too, so an `item | item[]` overload cannot tell them apart.
- The request's item prints as `<root>` in error trees, like `tgpu.resolve`.
- Targets that lower raw code are rejected by the linker for now.
- Three's analysis pass has a linker of its own per builder and stage. Analysis must not name or number anything in the real one.
- An output's catch-all group holds the automatic bindings the output uses, at the link's binding numbers, with `null` entries for the numbers it skips. Outputs with the same bindings get the same group object. This came out of the example sweep below.
- `groupsPer: 'link' | 'item'`. With `'link'` (default) every layout has a group index of its own. With `'item'` only the layouts one item uses together do, and an output that brings two layouts with one index together throws. This also came out of the sweep.
- `reservedNames`: identifiers the host declares itself. Three's stage linkers reserve `main`, `output`, `object`, `fragColor` and the other fixed names Three declares.

### Review

An independent review (GPT 6.3 Astra, branch `ir-linker-review`) confirmed 18 defects in the first combined version with 23 failing tests. All 23 pass now. What they changed:

| Finding | Change |
| --- | --- |
| An output rooted at a record and one rooted at its item disagreed on layouts, logs and immediates. Facts reached only through a template were lost. | Requirements are read off declarations for every output. Per-item probe frames remain only to tell which explicit roots and layouts belong to which item. |
| A helper whose name was pasted was missing from an output rooted at the caller's record. | Explicit roots become `deps` of the record. |
| A cached lazy lost the declaration it had asked for. | Lazies collect and replay probes again. |
| A nested describe of the function being generated gave it two declarations. | After generating, the cache is checked again and the committed specialization wins. |
| A linker accepted resources of two roots when they were captured by code or committed by a nested request. | The root check runs after generation, over the bound resources. |
| A pin changed after numbering was ignored. Folded code reserved a group. An unrelated layout replaced the catch-all group object. | A moved pin throws. Numbering follows reachability. Catch-all groups are kept by their bindings. |
| A GLSL template's `float helper()` and a `declare('const answer = ...')` collided with generated names. | Literal names are read in the target language, from templates and from raw declarations. |
| Mutating the caller's `enableExtensions` or item array changed a link. Raw WGSL entry functions were missing from `entryPoints`. | Both are copied. The stage is read from the raw header. |
| GLSL: storage reads disappeared from item outputs, a failed request changed later array wrappers, a second sampler reused the first uniform. | The storage lowering, the helpers and the texture pairs are kept per linker and staged per request. |
| Three: `enable` from a `declare` was dropped, a failed analysis was never retried. | Enables are read from the linker's header. The flag is reset on failure. |

Not fixed, and not a linker defect: `tgpu.resolve` does not reserve the names a `declare` spells out either.

### Tested against real shaders

**Every docs example** (branch `ir-linker-example-sweep`, harness in `apps/typegpu-docs/tests/individual-example-tests/utils/linkerSweep.ts`, off unless `LINKER_SWEEP` is set). 86 of 100 example directories load under the test mocks, 76 create pipelines: 330 pipelines, 110 render, 135 compute, 85 guarded compute.

| Check | Result |
| --- | --- |
| One pipeline, one link, against the pipeline's own resolve | 330 of 330 byte-identical. Same layouts at the same indices, same catch-all entries, same immediate, same log resources. |
| Naga on all 740 distinct modules | 736 pass. The other 4 use `enable subgroups` or the `buffer` type, which Naga 30 does not know. The pipelines' own code fails the same way. |
| Chrome `createShaderModule` on all 740 | 740 pass. |
| All pipelines of an example in one link, one output each | First version: 267 of 330 fit WebGPU's default limits. 60 did not, and each of them fits alone. |
| The same after the two fixes, `groupsPer: 'link'` | 307 of 330. The remaining 20 have more than four group slots. |
| The same, `groupsPer: 'item'` | 327 of 330. The remaining 3 are the Naga gaps. All 220 compute pipelines build in Chrome with the layouts their output reports. |
| One module per stage | 411 of 414. The 3 are the Naga gaps. |
| Incremental: one `describe` per pipeline, then every output | Describing everything again changes nothing, in every example. With `'link'` the outputs match the one-shot link except for group numbers in 15 outputs. With `'item'`, 2 of 76 examples throw: a layout and the catch-all group both got index 0 from pipelines that used one of them, and a later pipeline uses both. |

The two limit problems, both found by this sweep:

- **Group numbers.** A link gave every layout an index of its own. An example with six layouts handed `@group(5)` to a pipeline that uses one layout. `maxBindGroups` is 4. Pins do not help, because two pins on one index were rejected link-wide. `groupsPer: 'item'` numbers a layout apart only from the layouts it is used with.
- **The catch-all group.** Every output got the link's whole catch-all layout. Fourteen guarded pipelines with one size uniform each gave every output 14 uniform buffers in the compute stage. The limit is 12. An output now gets the automatic bindings it uses.

What the incremental failure says: numbers fixed at first commit and numbers that depend on what is used together cannot both hold without knowing the future. A one-shot link knows all its items and never hits it. A linker that grows has to pin, or use `'link'`.

Time for the 52 examples with more than one pipeline, 306 pipelines, one run on a shared machine: 305 to 360 ms as separate resolves, 216 to 222 ms as one link with an output per pipeline.

Not covered: 14 examples do not load under the mocks. Render pipelines were compiled as modules and not built. No bind group was created and nothing was drawn.

**Three.js in a real renderer** (branch `ir-linker-three-render`). Three r181, headless Chrome 159, WebGPU and forced WebGL 2. 17 scenarios render to an 8×8 target and are compared with hand-computed colours, and every listed declaration must appear once per stage before its first use.

- All 17 pass on both backends except one, see below. The old integration fails 8 of them on each backend: a helper missing from the shader after an inspect, a bridge assigned only in an untaken branch, a helper declared after its use in GLSL, a void function never called.
- The nine docs examples render pixel-identical to the old integration on both backends at frame 90. Five compute examples do not work on WebGL in either version. That is Three's transform feedback, and unrelated.
- Real `Fn` sub-builds work (`positionNode`, `Fn().once()` under `subBuild`). The prototype had only simulated them.
- Found and fixed: a void `toTSL` function used as a statement was never called. Found and fixed with `reservedNames`: a TypeGPU function named `main` or a variable named `output` redeclared Three's. Still open: the names Three numbers (`nodeVar0`, `nodeUniform0`) cannot be listed.
- Cost, mocked builders, 32 nodes sharing three helpers: analysis 0.51 ms against 0.51 ms for the old integration. Generation 0.63 against 0.62 ms in WGSL, 0.74 against 0.82 ms in GLSL. One node: 0.136 against 0.108 ms in WGSL.

### The linker on main

Branch `linker-on-main-prototype`, off `main` at `c11cef31e`. The same API on the string generator, before any IR. [Notes](./namespaces/linker-on-main.md).

- The 26 contract tests of the first combined version pass with one line changed and no snapshot regenerated. The Three port is the reference file with one options line changed: 53 tests pass. Full suite 4,388 passed, 2 skipped. No existing expectation changed.
- Cost in the generator: 116 lines in `resolutionCtx.ts` and 67 lines of types. Each cache entry keeps the declarations it added and the entries it reached. A journal undoes cache inserts and name reservations of a failed request. Group and binding numbers are placeholders unique to the linker, substituted at commit.
- Three rules hold with a hack. Names are given while generating, so in a nested request the outer function gets the plain name and the nested one the suffix, the reverse of the IR version. Rollback is an undo log. A commit adopts uncommitted entries another request generated.
- Not handled: a nested describe of an item the outer request is still generating.
- About 180 generator lines and 300 lines of `link.ts` are thrown away when the generator moves to the IR. The public types, the tests and the Three port stay.
- It was built against the contract as it was before the review. Of the 23 review tests, 7 pass there. The changes the review and the sweep led to (requirements read off declarations, includes as dependencies, `groupsPer`, `reservedNames`, per-output catch-all groups) have not been built on main.

### Measurements

All on `ir-linker` at `40932feb9`, against `typegpu-ir-scaffold` at `bec6de965`.

| What | Scaffold | Linker branch |
| --- | --- | --- |
| Resolve, particles example, median of 6 interleaved process pairs | 0.1671 ms | 0.1669 ms |
| Resolve, 255 generated functions | 6.773 ms | 6.700 ms |
| Fresh small pipeline, 3 runs | 6.61 to 6.75 µs | 6.42 to 6.66 µs |
| Resolve again in a shared namespace | 2.26 to 2.31 µs | 2.22 to 2.28 µs |
| Prepass and resolve in a shared namespace | 3.38 to 3.58 µs | 3.62 to 3.99 µs |
| Resolve bundle, esbuild, minified / brotli | 329,387 / 82,530 | 329,174 / 82,469 |
| Resolve bundle, Rolldown | 199,048 / 52,109 | 198,059 / 51,845 |
| Link bundle (`unstable_link(...).output(...)`), esbuild | n/a | 338,614 / 85,489 |
| Link bundle, Rolldown | n/a | 205,776 / 54,126 |
| All exports, esbuild | 360,765 / 89,190 | 370,023 / 92,145 |
| All exports, Rolldown | 355,848 / 85,931 | 364,987 / 88,524 |

The default path is level with the scaffold. The linker costs 3.0 kB brotli with esbuild and 2.3 kB with Rolldown when it is used, and nothing when it is not. The prepass row is the deprecated namespace path, which now stages target state per transaction.

Source against the scaffold: core +1,401 and −407 lines, of which 988 are `link.ts` (798) and `bindingTable.ts` (190). Three and GL +255 and −232.

Tests at `40932feb9`: 4,896 pass and 2 are skipped in the fast suite (301 files). The docs example suite passes (76 tests). Against the built packages, with the example tests: 4,166 pass and 42 are skipped (317 files). `@typegpu/three`: 59 pass. `@typegpu/gl`: 277 pass, 2 skipped.

## What it lets us delete

- Claims, `deps` on cache entries, the named and emitted split, reserved-but-unemitted names.
- Effect replay for a linker's outputs. The default path keeps its probes, because deriving them from the IR measured slower there.
- The commit and rollback overlay on the default path. A fresh link that fails is dropped.
- "Only newly emitted" `declarations`. A record list is the whole answer. A delta is a view on top.
- In Three: every template trick, the declaration search, the analyze namespace.

What stays: the recursion guard per specialization, struct name hint handling, per-root log generators, and a cache keyed by every input generation can read.

## What it adds

- A name lookup, and a declaration lookup with its dependency graph.
- Complete per-stage or per-variant modules from one naming and numbering pass.
- Incremental output with defined binding numbers.
- Host-side installation per declaration, which is what Three's include mechanism wants.

## Costs and open questions

- **Per-item group numbers and numbers fixed at first commit conflict in a linker that grows.** Two of 76 examples hit it when their pipelines are described one at a time. A one-shot link never does. The default of `groupsPer` is `'link'` for both entry points and is not settled.
- **Log IDs and buffers are still baked into generated code.** A link numbers logs across its items: alone a pipeline has `log1`, in a link of fourteen it has `log2_1`. Make log sites symbolic until a module owner allocates them.
- **Names in a link are the link's.** A declaration can get a suffix it would not get alone. Outputs list declarations in commit order, so 147 of 330 example outputs differ from the pipeline's own text in order only.
- **Three's numbered names** (`nodeVar0`, `nodeUniform0`, `NodeBuffer_1`) cannot be reserved from a list. A predicate, or a name prefix for the linker, would cover them.
- **The linker on main predates the review and the sweep.** Requirements read off declarations, includes as dependencies, `groupsPer`, `reservedNames` and per-output catch-all groups are not built there.
- **`tgpu.resolve` does not reserve literal names** of a `tgpu.declare` either. Only the linker does.
- **GLSL storage lowering is copied per request** in a linker, so that a failed request leaves nothing behind. That is linear in everything the linker has rewritten.
- **Targets that lower raw code are rejected** by the linker.
- **Not verified:** render pipeline creation and drawing for the example sweep, other browsers and GPUs, Three versions other than r181.

## Migration

This is step 1 of the implementation plan in the report.

1. Ship `unstable_link` and `unstable_linker` on main, on the string generator. Start from `linker-on-main-prototype` and add what the review and the sweep changed. The contract is `tests/link.test.ts` and the three `link.review.test.ts` files.
2. Move `@typegpu/three` to the linker. It gets five bug fixes with it: a helper missing after an inspect, a bridge assigned only in an untaken branch, a helper declared after its use in GLSL, a void function never called, and names that redeclare Three's.
3. Move the disco example to `link(...).output(...)`.
4. Deprecate `names: namespace` and `tgpu['~unstable'].namespace()`. They keep working. Remove them one release later. `names: 'strict' | 'random'` stays as a per-call option.
5. Port the generator to the IR against the same tests. The undo log becomes the names transaction, placeholders become the binding table, and per-entry capture becomes the flattener's record hook.

## Alternatives considered

Twelve designs are compared in [`namespaces/prior-art.md`](./namespaces/prior-art.md), against how object linkers, LLVM, SPIR-V, Naga, naga_oil, WESL, Slang, Three's own builder, Babylon, Use.GPU and Rollup handle the same problem. The ones that lost, and why:

- **An emitter whose `add` returns a delta** (the namespace, made explicit). An early type query in Three commits a declaration that may never be built. Kept only as the compatibility view.
- **Stateless deterministic names** from paths or content hashes. No hash tells an independent producer whether someone else installed a definition. Anonymous closures have no stable path.
- **User-owned prefixes.** Shared declarations need a manually assigned owner.
- **A host-provided naming callback.** Callback order and rollback become the host's problem.
- **A global generation cache with a full relink per request.** Wrong for JavaScript captures, and quadratic if relinked after every arrival.
- **Extern manifests** passed into each resolve. Good across compilation boundaries, heavy for one process.
- **Three owning the graph until final assembly.** Needs a builder hook that stock Three may not have.
- **Collection transactions with deferred names.** A synchronous Three callback cannot wait for a name.
