# Namespaces: what they are for, and what should replace them

A study done after the port. Three surveys and four prototypes sit behind it, in [`namespaces/`](./namespaces). The prototypes are local branches off `typegpu-ir-scaffold` at `23df8e109`. They were built separately and have not been combined.

## Recommendation

Replace `tgpu['~unstable'].namespace()` with a **linker**. A link result is a set of declaration records, not a string. A long-lived linker is an append-only catalogue of those records that the host queries as often as it likes. It does not track what was emitted. The host owns that.

```ts
interface DeclarationRecord {
  readonly id: object; // the declaration's IR node
  readonly name: string | undefined; // final spelling
  readonly code: string; // this declaration alone, in the target language
  readonly deps: readonly DeclarationRecord[]; // direct dependencies
}

// One shot. Always complete.
const linked = link([vertex, fragA, fragB], { target });
linked.code; // one module
linked.output([vertex, fragA]).code; // a complete module for a subset, same names and bindings
linked.output([vertex, fragB]).code;

// Over time. Replaces the namespace.
const linker = createLinker({ target, names: 'strict' });
const a = linker.describe(fnA); // { entry, roots, enables, usedBindGroupLayouts, catchall }
a.entry.name; // the identifier, no second resolve
linker.describe(helper).entry === a.entry.deps[0]; // first reached as a dependency
linker.describe(fnA).entry === a.entry; // asking again changes nothing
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
| 5b | Never paste the text of a nested resolve into outer code. Ask for the name. The lookup emits nothing and records a dependency, so the outer link emits the declaration. | New. Eight existing test cases paste text and get declarations inside a function body or lose them. Only tests do this. |
| 6 | The linker owns module-level facts. Explicit `$idx` pins go first, then the catch-all group, then other layouts in first-use order. Numbers are fixed at first commit. A late conflicting pin throws before anything is committed. One catch-all group per linker, bindings appended. `enable`s are fixed when the linker is created and go in a header. Names a template declares are reserved before generated names. | Held. Fixes the open problem "binding numbers across sequential resolves". |
| 6b | The one-immediate check is per output, not per link. | New. Two pipelines with different immediates could not share a link. |
| 7 | One target and one lowering policy per linker. | Held. |
| 8 | Generation reuse is scoped to a session with a fixed capture environment. The linker owns one. For Three that is one per builder and stage. | Changed. A global cache is observably wrong: five tests saw stale JavaScript captures, and Three's generation reads builder state. |
| 9 | What a cached item uses is derived from the declarations reachable in the final module, in the discovery pass that numbering and printing share. Explicit roots stay as recorded edges, because folding can remove the function that owned them. | Mostly held. "Used" changes meaning: a layout referenced only by folded code is no longer reported. |
| 10 | Generation reads resolve options only through tracked slots. | The `extensionEnabled` hole is closed that way. Nothing enforces the rule yet. |

## Evidence

| Prototype | Branch | What it showed |
| --- | --- | --- |
| Catalogue and Three port ([notes](./namespaces/proto-catalogue.md)) | `three-tsl-catalogue-prototype` at `5bf3836ed` | `typegpu-node.ts` 611 to 540 lines. Gone: the second resolve of `template: 'impl'`, the `$var$` template, the search by name, four stage-data classes, the analyze namespace. Core: 120 lines for the linker, 30 in the flatteners. No existing test changed. 4,917 tests pass. |
| Nested rule ([notes](./namespaces/proto-nested.md)) | `nested-namespace-semantics` at `408d8b5ad` | The whole claims machinery and the lazy effect frames deleted: 271 lines. Default path on a throwaway flatten state. Resolve bundle 382 B brotli smaller with esbuild, 637 B with Rolldown. 4,178 tests pass after the listed expectation changes. |
| Effects from the IR ([notes](./namespaces/proto-effects.md)) | `derive-effects-from-ir` at `a9fde9593` | All six probes and their replay deleted. Net 170 fewer lines. As a separate walk it is slower cold (8.94 to 10.76 µs on a small pipeline) and 200 B brotli larger. Fold it into discovery. |
| Projections and binding ownership ([notes](./namespaces/proto-projection.md)) | `linker-projections` at `bfdfdd79a` | One link, several complete outputs. Disco: all seven modules pass Naga. A vertex function with six fragment variants: 0.135 ms as one link, 0.294 ms as six resolves. Unused cost 144 B brotli with esbuild, 201 B with Rolldown. 4,901 tests pass. |

The bundle and line numbers come from separate branches and do not add up.

## What it lets us delete

- Claims, `deps` on cache entries, the named and emitted split, reserved-but-unemitted names.
- Effect recording and replay, if the discovery pass collects requirements.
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

- **Not yet combined.** The catalogue prototype rejects bindings. The projection prototype does not handle nested describes. The nested prototype keeps the old namespace API. The next step is one implementation with all four.
- **Not verified in a real renderer.** The Three scenarios check the builder's code slots. No shader was assembled, compiled or rendered. The rule that include nodes are never part of a Three `Fn` sub-build was only simulated.
- **Analysis in Three is slower with many nodes** that share helpers: 0.45 to 0.77 ms at 32 nodes, because it no longer caches across nodes.
- **A shared catch-all group can exceed per-stage limits** that separate resolves would not hit.
- **Names in a projection are the link's.** A declaration can get a suffix it would not get alone.
- **Log IDs and buffers are still baked into generated code.** A link cannot renumber them. Make log sites symbolic until a module owner allocates them.
- **Where the API lives.** esbuild keeps everything under `tgpu['~unstable']`: 547 B to 2.1 kB brotli on every bundle. Use named exports or an entry point.
- **The GL flattener rebuilds read-only storage nodes on every flatten**, so record identity is not stable there once the linker accepts bindings.

## Migration

- `names: 'strict' | 'random'` stays as a per-call option. Pipelines pass the strategy and no namespace object.
- `names: namespace` becomes a deprecated wrapper: a linker plus a delta view that returns the records not handed out before. Its nested behaviour changes to rule 5.
- The disco example uses `link(...).output(...)`.
- `@typegpu/three` moves to the linker and gets three bug fixes with it.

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
