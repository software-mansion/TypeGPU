# Size and speed of the IR generator

Branch `ir-v2-size-speed`. Two trims committed (`f57de5ead`, `b8580612d`), then `ir-v2` merged (`2c166bfee`). `ir-v2-gen-expr` is **not** merged: it conflicts with fix A2 (now on `ir-v2`) in three files that the expressions package owns (`tgsl/gen/calls.ts`, `tgsl/gen/expressions.ts`, `tests/internal/generationHelpers.test.ts`). I aborted that merge so the expressions agent resolves its own files.

`S` is the run's scratch folder. Everything below is in `S/size-speed/`: scripts in `bench/`, raw results in `bench/results/`, the bundles in `bundles/<label>/`, test lists in `tests/`, tree-shake results in `treeshake/`.

## The answer in numbers

Default resolve path (`tgpu.resolve` of one shader function), minified / brotli bytes:

| Build | esbuild | Rolldown |
| --- | ---: | ---: |
| String generator at the start of the run (`5e8bcafb6`) | 309,208 / 74,062 | 178,526 / 44,018 |
| Last string generator (`f68ea99c7`, my baseline) | 304,406 / 75,917 | 180,811 / 46,173 |
| v1 (`ir-linker`, measured here with the same script) | 329,222 / 82,513 | 198,113 / 51,803 |
| IR at the start of this task (std-ops head, `0b273fce3`) | 328,005 / 87,282 | 200,654 / 56,241 |
| IR after my two trims (`b8580612d`) | 319,213 / 85,680 | 199,246 / 55,757 |
| IR after merging `ir-v2` (`2c166bfee`) | 319,408 / 85,772 | 199,438 / 55,965 |

- **Cost against the string generator (`f68ea99c7`):** +9.9 kB brotli on esbuild, +9.8 kB on Rolldown, after the trims (it was +11.4 and +10.1 kB). Against the start of the run it is +11.7 and +11.9 kB.
- **Cost against v1:** v2 is 3.3 kB (esbuild) and 4.2 kB (Rolldown) brotli bigger than v1 in absolute terms. v1's own growth over its base was +8.0 / +8.5 kB. v2's is +11.7 / +11.9 kB.
- **Saving against the string generator:** a resolve takes 43 to 49% less time on Node and 48 to 56% less on Bun for the 255-function module, 26 to 35% (Node) and 43 to 48% (Bun) less for the particles example. Allocation per procedural resolve drops from 26.3 MB to 15.8 MB.
- **Saving against v1:** none. v1 and v2 are within the noise of each other on the large module (v2 a little faster on Node, v1 a little faster on Bun). v1 is faster on the small particles module by 5 to 10 points. v1 allocates slightly less.
- **Moving types from schemas to IR nodes:** saves about 2.9 ms of 17.1 ms saved per procedural resolve under the profiler (17% of the saving, about 8% of the old resolve). The typed-call micro-benchmark's 2.4 to 4.6 times per call becomes 2.6 times on the whole share of typing and conversion. Most of the speed comes from elsewhere: no snippet source mapping, no name search in the context, no string assembly during generation.

The data-only entry shrank: 60,785 / 16,068 → 56,791 / 15,458 (esbuild), 58,390 / 15,048 → 54,487 / 14,437 (Rolldown).

## Part 1: where the bytes are

### Method

- `bench/attr.mjs <repo> --label <name>` builds `tinyest` and `typegpu` the way the bench does (tsc emit, version inlined), then bundles the bench's resolve and data entries with esbuild (metafile, per-module `bytesInOutput`) and Rolldown (per-module rendered code, each minified alone). Rolldown's per-module sizes are before name mangling (their sum is 1.7 times the bundle), so I scale them to the bundle's real size. It also writes the bundles and their Rolldown plain output.
- `bench/groups.mjs` maps modules to the groups the task named. The map is in that file.
- `bench/textcut.mjs` gives the brotli cost of each group's text: it bundles with esbuild (mangled, syntax-minified, module comments kept), whitespace-minifies each module's text, and compresses the bundle with one group's text cut out. The cuts add up to 94 to 96% of the bundle's brotli, so they are close to additive.
- `bench/stub.mjs` replaces a group's modules with stubs that keep the export names, so everything reachable only through that group also drops out (the gen-raw report's method). This is the "what would this group cost alone" number. It overlaps between groups and is not additive. It also blanks all error message text, for the error-text row.
- Base is a worktree of `f68ea99c7` at `S/size-speed/base`, v1 a worktree of `ir-linker` at `S/size-speed/v1` (both removed at the end).

### Resolve path, minified bytes per group

esbuild metafile; Rolldown scaled. "old" is `f68ea99c7`, "new" the merged head.

| Group | esbuild old | esbuild new | Δ | Rolldown old | Rolldown new | Δ |
|---|---:|---:|---:|---:|---:|---:|
| IR spec and kind table | 808 | 4,260 | +3,452 | 1,247 | 5,242 | +3,995 |
| Typing rules and conversion | 5,917 | 15,461 | +9,544 | 6,316 | 14,433 | +8,117 |
| Flattener shared pass | 0 | 7,293 | +7,293 | 0 | 6,538 | +6,538 |
| WGSL printer | 0 | 11,042 | +11,042 | 0 | 9,713 | +9,713 |
| Tokenizer and raw front end | 9,097 | 13,799 | +4,702 | 7,865 | 11,768 | +3,903 |
| Generator walk | 49,723 | 55,817 | +6,094 | 44,750 | 49,720 | +4,970 |
| Std descriptors and signatures | 25,460 | 17,017 | −8,443 | 11,582 | 12,563 | +981 |
| console.log support | 10,000 | 6,973 | −3,027 | 6,321 | 4,468 | −1,853 |
| Resources | 43,854 | 43,754 | −100 | 26,241 | 25,572 | −669 |
| Resolution context and memo | 27,281 | 16,181 | −11,100 | 21,850 | 12,753 | −9,097 |
| Linker | 0 | 0 | 0 | 0 | 0 | 0 |
| Validator | 0 | 0 | 0 | 0 | 0 | 0 |
| Parser and lowerRaw | 0 | 0 | 0 | 0 | 0 | 0 |
| Old-generator leftovers | 2,839 | 276 | −2,563 | 2,788 | 329 | −2,459 |
| Errors module | 2,977 | 2,778 | −199 | 1,986 | 1,663 | −323 |
| Pipelines, root, encoders | 42,156 | 42,378 | +222 | 437 | 394 | −43 |
| Data schemas and IO | 68,549 | 66,572 | −1,977 | 37,508 | 32,710 | −4,798 |
| Everything else | 14,426 | 14,488 | +62 | 10,924 | 10,607 | −317 |
| Total (modules) | 303,087 | 318,089 | +15,002 | 179,815 | 198,473 | +18,658 |

The old generator had no separate printer, flattener or kind table: its printing, naming and declaration list were inside `tgsl/wgslGenerator.js` (31.9 kB) and `resolutionCtx.js` (16.5 kB). So compare the generator as a whole: walk + context + typing + IR spec + flattener + printer + leftovers is 87.9 kB old against 110.5 kB new on esbuild (+22.6 kB minified).

### Resolve path, brotli per group (esbuild, text cut out alone)

| Group | string gen. | v1 | IR before trims | IR now |
|---|---:|---:|---:|---:|
| IR spec and kind table | 78 | 585 | 1,275 | 1,189 |
| Typing rules and conversion | 1,512 | 1,716 | 4,387 | 4,382 |
| Flattener shared pass | – | (in printer) | 2,319 | 2,165 |
| WGSL printer | – | 5,131 | 3,359 | 3,349 |
| Tokenizer and raw front end | 3,331 | 2,684 | 4,722 | 4,751 |
| Generator walk | 12,817 | 12,550 | 15,542 | 15,582 |
| Std descriptors and signatures | 5,517 | 6,030 | 6,006 | 4,179 |
| console.log support | 2,197 | 2,650 | 2,147 | 2,219 |
| Resources | 9,800 | 9,753 | 10,392 | 10,329 |
| Resolution context and memo | 6,992 | 7,126 | 4,634 | 4,659 |
| Old-generator leftovers | 484 | 859 | 112 | 64 |
| Errors module | 501 | 509 | 639 | 441 |
| Pipelines, root, encoders | 9,523 | 9,696 | 9,861 | 9,767 |
| Data schemas and IO | 14,804 | 15,065 | 14,335 | 14,222 |
| Everything else | 3,992 | 4,182 | 4,101 | 4,022 |
| Sum of cuts (bundle) | 71,548 (76,169) | 78,536 (83,022) | 83,831 (87,785) | 81,320 (85,856) |

The generator core (IR spec, typing, flattener, printer, walk, context, leftovers) is 21.9 kB brotli in the string generator, 28.0 kB in v1 and 31.4 kB now: **+9.5 kB against the string generator, +3.4 kB against v1.** Against v1 the extra is typing (+2.7 kB; v1 still typed with the old schema conversion), the walk (+3.0 kB), the IR spec (+0.6 kB) and flattener plus printer (+0.4 kB), minus a smaller context (−2.5 kB) and fewer leftovers (−0.8 kB). The raw front end is another +2.1 kB over v1 and +1.4 kB over the string generator.

### Reachability (stub one group, brotli, esbuild / Rolldown, before trims)

| Group stubbed | string generator | IR |
|---|---:|---:|
| IR spec and kind table | 329 / 236 | 1,075 / 992 |
| Typing rules and conversion | 2,119 / 2,334 | 4,592 / 4,535 |
| Flattener shared pass | – | 2,263 / 2,317 |
| WGSL printer | – | 5,553 / 5,420 |
| Tokenizer and raw front end | 3,770 / 3,408 | 5,003 / 4,816 |
| Generator walk (and all it alone reaches) | 14,368 / 14,706 | 20,727 / 21,061 |
| Std descriptors | 7,077 / 4,186 | 7,364 / 5,028 |
| Error message text blanked | 7,881 / 5,455 | 8,348 / 6,140 |

### What is absent, as it should be

- **Linker** (`link.ts`), **validator** (`assertValidModule` and friends in `meta.ts`), **parser** (`wgsir/parse*`), **`lowerRaw`**, the GL passes merged today (`wgsir/passes/`): 0 bytes in both resolve bundles. The passes and `lowerRaw` are exported only from `typegpu/~internal`.
- **Old generator code**: `data/snippet.js`, `stringifySnippet.js`, `conversion.js`, `infixDispatch.js`, `swizzle.js`, `stitch.js`, `resolvableString.js`, `accessStructProp.js`, `entryInputRouter.js` are all gone from both bundles. What remains is 276 B of `generationHelpers.js` (`numberLiteral`). The sources still exist: `data/snippet.ts` (219 lines, imported for types by `types.ts` and `facts.ts`, and re-exported from `~internal`), `stringifySnippet.ts` (30 lines, no importer but `~internal`).
- **The kind table in the data-only bundle**: only 101 B of `wgsir/index.js` constants. The table (`meta.ts`) is not there.

### Data-only entry

| Group | esbuild old | esbuild new | Δ | Rolldown old | Rolldown new | Δ |
|---|---:|---:|---:|---:|---:|---:|
| Typing rules and conversion | 5,558 | 10,762 | +5,204 | 6,530 | 11,544 | +5,014 |
| Generator walk (construct, facts, typeName, value) | 1,065 | 4,431 | +3,366 | 1,094 | 4,331 | +3,237 |
| Data schemas and IO | 32,357 | 27,555 | −4,802 | 30,465 | 25,691 | −4,774 |
| Everything else (tseynit, tinyest) | 8,729 | 4,120 | −4,609 | 8,105 | 3,640 | −4,465 |
| Old-generator leftovers | 2,286 | 210 | −2,076 | 2,369 | 296 | −2,073 |
| Total | 60,571 | 56,670 | −3,901 | 58,216 | 54,410 | −3,806 |

A struct of vectors carries the whole typed-call path: callable schemas (`d.vec3f(...)` in a shader) and vector operators (`v.add`) close over `callTyped`, which reaches the typing rules, constructors and the facts module. Stubbing that path removes 27,360 / 7,514 B (esbuild) and 26,495 / 7,112 B (Rolldown), **half the data-only bundle**. The string generator's data bundle had the same problem at the same size (30,187 / 8,001 and 29,108 / 7,493). Std as data made std functions descriptors, but each descriptor is still wrapped in a closure that calls the generator.

### esbuild against Rolldown

esbuild keeps 120 kB more of the same library. Two causes, both old (same in the string generator):

1. **`export * as default from './tgpu.ts'` in `src/index.js`.** A namespace re-exported as a value makes esbuild build the namespace object with every member, so `tgpu.resolve` pulls `init`, the root, every pipeline, render passes, query sets, `dataIO`, `typed-binary`. Importing the namespace of `tgpu.js` directly instead (measured by aliasing a subpath) gives esbuild 228,503 / 64,567 instead of 328,005 / 87,282: **−99.5 kB minified, −22.7 kB brotli** (string generator: −94.0 kB / −21.3 kB). `export { tgpu as default }` after `import * as tgpu` does not help; esbuild materializes the object whenever the namespace is used as a value. Rolldown shakes it already. The tree-shake app has esbuild switched off with a pointer to issue #2026, which is probably this.
2. **Pure annotations across files.** esbuild 0.25 honours `/*#__NO_SIDE_EFFECTS__*/` only for calls in the file that declares the function (checked with a three-file case in `bench/`). Every `export const abs = builtin(...)` in std called a function from another file, so esbuild kept all of them. Call-site `/* @__PURE__ */` fixes it (trims 1 and 2 below). With that and the namespace fix esbuild reaches 222,309 / 63,280.

The rest of the gap (about 22 kB minified, 7 kB brotli) is spread thin; Rolldown's per-module numbers are estimates, so I did not chase it.

A Rolldown quirk found on the way: Rolldown 1.0.0-beta.45 keeps a pure call whose arguments read a namespace member (`ir.u32` after `import * as ir`), and drops the same call with a named import (checked with a minimal case). That is why `cross`, `dot4U8Packed`, `dot4I8Packed`, `quantizeToF16` and `sign` stay in the Rolldown resolve bundle unused.

### Tree-shake app (358 entries, named imports, tsdown, raw minified bytes)

Head with trim 1 against `f68ea99c7`: 247 smaller, 29 the same, 82 larger. Median −7,235 B (−20.0%), p10 −46.5%, p90 +15.3%. Results in `S/size-speed/treeshake/`.

| Entry | old | new | Δ | Why |
| --- | ---: | ---: | ---: | --- |
| `std.typeOf` | 23,836 | 49,724 | +25,888 | `publicSchema` rebuilds a schema from a type node (decision 4: no reverse map), so it imports every vector and matrix schema, `arrayOf`, pointers and the kind table; those schemas carry the typed-call path |
| `tgpu` (static), `init`, `allImports` | | | +22.9 to +24.7 k | the generator core itself |
| `computeFn`, `vertexFn`, `fragmentFn` | 57.4 k | 73.4 k | +16.0 k | a shell's resolve method statically reaches `gen/functions`, `gen/raw`, typing and the kind table (the old shell reached `conversion.js` the same way) |
| `resolve` | 178,559 | 192,995 | +14,436 | generator core |
| `lazy` | 67,455 | 1,334 | −66,121 | no longer reaches the generator |
| `bufferLength`, `comptime`, `range`, `getTargetShaderLanguage`, `isBeingTranspiled` | ~24 to 45 k | 3.5 to 12.9 k | −19.6 to −32.1 k | std as data |

## Part 2: time

### Method

`bench/buildwl.mjs` bundles the bench's two workloads (particles; the 255-function procedural module) from each checkout, unminified production ESM. `bench/inter3.mjs` loads base, IR and v1 into one process and runs 4 warm-up and 12 measured rounds, each round a batch per variant (300 particles, 25 procedural resolves), rotating the order and reversing it every other round. Per round it takes the median; "paired" is the round-by-round change against base. Three fresh processes per runtime. Node 26.15.1, Bun 1.4.5, Apple M5 Pro, shared with other agents: absolute medians moved up to 60% between processes, paired changes did not. Raw data: `bench/results/inter-run{1,2,3}-{node,bun}.json`, log `inter-head0.log`.

The IR output is shorter (69,532 against 118,928 bytes for procedural, 3,847 against 4,061 for particles): it prints no `// unrolled iteration` comments and fewer parentheses. Same 255 and 13 functions. v1 prints the old output byte for byte.

### Resolve time, paired change against the string generator (median of 12 rounds, three processes)

| Workload | Runtime | IR (v2) | v1 |
| --- | --- | --- | --- |
| Procedural, 255 functions | Node | −43.1, −49.0, −43.4 % | −38.8, −43.0, −45.0 % |
| Procedural, 255 functions | Bun | −47.7, −48.3, −56.3 % | −52.6, −52.3, −58.5 % |
| Particles | Node | −25.9, −34.5, −31.1 % | −37.1, −40.3, −29.5 % |
| Particles | Bun | −47.8, −43.4, −46.0 % | −55.7, −53.4, −55.3 % |

Absolute medians in the quietest process (string generator / IR / v1): procedural 12.25 / 6.81 / 7.64 ms on Node, 17.59 / 9.28 / 8.44 ms on Bun; particles 0.292 / 0.213 / 0.186 ms on Node, 0.390 / 0.211 / 0.179 ms on Bun. v1's report measured −39% (Node) and −63% (Bun) on procedural against `main`; here v1 against `f68ea99c7` is −39 to −45% (Node) and −52 to −59% (Bun). The base differs (the linker and std as data landed between `main` and `f68ea99c7`), so the two are not the same comparison.

### Where an IR resolve spends its time

`bench/phases.mjs` injects timers into a copy of the IR workload bundle. Median of 10 rounds, two processes each.

| Phase | Particles, Node | Procedural, Node | Particles, Bun | Procedural, Bun |
| --- | ---: | ---: | ---: | ---: |
| Generation (`generate`, all items) | 71–72% | 74–77% | 73–77% | 75–78% |
| Module assembly (effects to roots, directives, bindings) | 1% | <1% | 1% | <1% |
| Discovery (`Discovery.run`) | 9–10% | 9% | 6–7% | 7–8% |
| Naming | 2% | 1% | 1–2% | 1% |
| Printing | 11% | 9–10% | 10–11% | 10–11% |
| Rest (result object, trimming) | 4–6% | 4–6% | 3–6% | 3–5% |

v1 reported generation at 88 to 90%. v2 spends twice as much in flattening (21 to 25%), because it discovers and names in a separate pass instead of during generation.

### CPU profile: share of typing and conversion

`node --cpu-prof` (100 µs), 150 procedural resolves per variant, self time grouped by source module (`bench/prof.mjs`, results `bench/results/prof-*-procedural.txt`). The profiler slows everything about 2.5 times; shares are what matters.

| Self time per resolve (profiled) | string generator | IR | v1 |
| --- | ---: | ---: | ---: |
| Whole resolve | 33.6 ms | 16.5 ms | 18.4 ms |
| Typing and conversion (`conversion`, `wgsir/typing`, `callArguments`, `dualImpl`, schema type guards in `wgslTypes`/`dataTypes`, `generationHelpers`, signatures) | 4.74 ms (14.1%) | 1.85 ms (11.2%) | 2.39 ms (13.0%) |
| `stringifySnippet.setSourceNode` | 2.9 ms (8.7%) | – | – |
| `resolutionCtx` (name search, dedent, snippet ids) | 5.8 ms (17.4%) | 1.1 ms (6.6%) | |
| Walk | 6.2 ms (`wgslGenerator` 18.5%) | 4.1 ms (24.8%) | |
| Flattener + printer | (inline) | 2.6 ms (15.6%) | |
| GC | 3.0 ms (8.8%) | 1.4 ms (8.3%) | |

So typing got 2.6 times faster as a whole, close to the micro-benchmark's 2.4 to 4.6 times, and that is 2.9 of the 17.1 ms saved (17%). The rest of the saving is the old generator's bookkeeping: snippet source mapping, identifier search, string assembly and the garbage those made. The IR's top functions are the procedural app's own code (4.5%), `makeDereferenceable.get` (3.4%), `normalizeExternalsV2` (3.2%), `callTyped` (2.6%), `forEachChild` (2.4%), `tinyest` `strip` (2.2%). Several of these are per-resolve costs of the app building functions, the same in all three builds. I found no single cheap speed fix; `forEachChild` and `uniqueTypes` are already tight.

### Allocation

| Per resolve | string generator | IR | v1 |
| --- | ---: | ---: | ---: |
| Bytes allocated, procedural (V8 `total_allocated_bytes`, batch of 25, median) | 26.2–26.3 MB | 15.8–15.9 MB | 15.3–15.5 MB |
| Bytes allocated, particles | 0.82 MB | 0.58 MB | 0.49 MB |
| Objects: snippets created (old) / distinct arrays in the module (IR), procedural | 45,520 | 11,017 | – |
| Same, particles | 1,440 | 527 | – |

Snippets were counted by patching the constructor in a copy of the bundle (`bench/snips.mjs`), IR arrays by walking the module's roots (`bench/nodes.mjs`). The IR count is what the module holds at the end, not every array built on the way.

## Part 3: trims

Every trim: unit suite run before and after with a JSON reporter, failing tests compared as a sorted list (`tests/base-failed.txt` against `tests/t1-failed.txt` and `tests/t2-failed.txt`): identical, 540 failing tests plus 18 files that fail to load, 4,148 passing. `tsc --noEmit -p packages/typegpu`: 3 errors before and after, none in touched files. Bundles imported as strict ESM in Node and the resolve WGSL compared with the untrimmed bundle (`bench/check.mjs`): identical.

| Commit | What | esbuild resolve | Rolldown resolve |
| --- | --- | --- | --- |
| `f57de5ead` | `/* @__PURE__ */` on 212 top-level std and schema factory calls in `std/*`, `data/vector.ts`, `data/matrix.ts`, `data/numeric.ts` | 328,005 / 87,282 → 323,964 / 86,439 (−4,041 / −843) | unchanged |
| `b8580612d` | the same on calls nested in descriptor arguments (`vecOf`, `intrinsicResult`, `unifyRestrictedSignature`, `variadicReduce`, `infix`) and on declarations the first pattern missed | → 319,213 / 85,680 (−4,751 / −759) | 200,654 / 56,241 → 199,246 / 55,757 (−1,408 / −484) |

Together −1.6 kB brotli on esbuild, −0.5 kB on Rolldown. The data-only entry did not change. After the merge of `ir-v2` (review C2, GL passes) the suite has 585 failing tests; all 56 new ones are in the `review-c1.*` and `review-c2.*` files, which were committed failing on purpose, and 29 earlier failures are fixed by the merged commits.

### Described, not done, with the expected gain

| Fix | Gain (brotli) | Why not done |
| --- | --- | --- |
| **esbuild namespace.** Stop esbuild users from importing the `tgpu` namespace object: let `unplugin-typegpu` (which every user runs) rewrite `tgpu.X` reads on the default import into named imports from a subpath that re-exports `tgpu.ts` member by member, or document named imports. | −22.7 kB on esbuild resolve (−99.5 kB minified); Rolldown 0 | a change to the plugin's rewriting of user code; not an IR issue; needs its own tests |
| **Schemas without the generator.** Make `$gpuCallable` on `dualImpl` and callable schemas a descriptor (name, arity, signature family by key, lowering, CPU implementation) instead of a closure over `callTyped`, and let the generator's call site run `callTyped`. Signatures that are closures over typing (`binarySignature`, `constructorSignature`) become family keys resolved on the generator side. | −7.5 kB (esbuild) and −7.1 kB (Rolldown) on the data-only entry, about half of it; resolve unchanged | touches `tgsl/gen/calls.ts` and `data/schemaCallWrapper.ts` (expressions package) |
| **Error text in production.** Message text is 8.3 kB brotli on esbuild and 6.1 kB on Rolldown (+0.5 / +0.7 kB over the string generator). DEV-only messages with short codes in production would remove most of it. | up to −8 kB on both | product decision; changes what users see |
| **Named imports in std for Rolldown.** Replace `import * as ir` with named imports in the std files so Rolldown drops `cross`, `dot4U8Packed`, `dot4I8Packed`, `quantizeToF16` and others when unused. | a few hundred bytes on Rolldown | Rolldown bug more than ours; low value |
| **`layout.ts` off every resolve.** `Generator.bufferViewAccepts` exists for one check (a pointer passed as a `ptr<…, buffer>` argument) and pulls the byte-layout module into every resolve. Buffer types come from `d.buffer` and from the raw signature reader, which is on every path, so the check would need to register from both producers without a static import from raw. | about −0.4 kB (1.6 kB minified) | no clean place yet |
| **One diagnostic type namer.** `tgsl/gen/typeName.ts` spells types for messages; `gen/describe.ts` already spells them through the printer. Use one. | about −0.2 kB (0.9 kB minified) | changes message text (`abstractInt`), so snapshots change |
| **Type-name tables.** Scalar and texture names exist in the printer, `wgsir/typeNames.ts` (raw signature reader and parser), `typeName.ts` and the parser's tokens. Derive the reader's map from the printer's lists. | about −0.1 to −0.2 kB | small; files shared with the GL work |
| **`std.typeOf` without all vector and matrix schemas.** Look up the schema among the schemas the item read (`schemaReadProbe`) first, and keep the per-kind lists in the generator. | most of +25.9 kB minified on a typeOf-only bundle; 0 on resolve | decision 4 territory |

## What I would do next

1. The esbuild namespace fix. It is worth more than every IR trim together, for esbuild users. Cost: a plugin change and tests.
2. Schemas as descriptors (the second row above). It finishes "std as data" and halves the data-only entry.
3. Then the generator core itself, which is the real +9.5 kB. The printer (3.3 kB) and flattener (2.2 kB) replaced inline printing that cost maybe 2 kB; the typing rules (4.4 kB) cover the whole WGSL type system where the old conversion covered what was used. I don't see a trim there that is not a redesign: dropping the separate discovery pass (v1 named during generation and its flattener plus printer was 0.4 kB smaller), or generating the kind table and typing tables from one compact description. Expect 1 to 2 kB from each, not 9.

## Checks

| Check | Result |
| --- | --- |
| `bundle-size.mjs` (the run's script) on the merged head, three repeats | identical sizes; bundles link and import as strict ESM; both bundlers print the same WGSL |
| Resolve WGSL of every trimmed bundle against the untrimmed one | identical (esbuild and Rolldown) |
| Unit suite before and after each trim | same sorted list of failing tests |
| `tsc --noEmit -p packages/typegpu` | 3 errors before and after (test reads of a removed `origin`) |
| Tree-shake app, 358 entries, named, tsdown, base and head | all bundled |
| Timing: three-way interleaved, Node and Bun, 3 processes × 12 rounds | done; WGSL checked deterministic per variant |

Not checked: Naga (no generated output changed), the corpus, webpack and namespace variants of the tree-shake app, Bun allocation, `@typegpu/gl`, the full `pnpm test`. Timings after the trims were not re-run: the trims change only annotations, no code that runs during a resolve.

## Hurdles

- `ir-v2` moved three times during the task. `ir-v2-gen-expr` conflicts with fix A2 in files neither of us owns from my side; I left that merge to its owner.
- Brotli is not additive, and the two honest ways to split it disagree for small modules (single-module cuts of unchanged modules shift by 100 to 250 B because names and context change). I report groups, not modules, for brotli.
- Rolldown does not report minified bytes per module. I minified each rendered module alone and scaled; good for groups, rough for single modules.
- My first check of "which std functions esbuild keeps" grepped for names and hit the reserved-word list in `nameUtils.js`. The real cause (cross-file `__NO_SIDE_EFFECTS__`) took a minimal reproduction to see.
- Stubbing `tgpu.js` removes the whole library, so the "pipelines" group can't be measured by stubbing; the text cut covers it.
- The run's `interleave.mjs` throws when two variants print different WGSL; the IR's output is shorter by design, so I wrote `inter3.mjs`, which checks determinism per variant instead.
- The machine was shared: absolute medians moved by up to 60% between processes. Only paired, interleaved numbers are worth quoting.
- The profiles are single runs per variant.

## Where the plan or the decisions were wrong

- **"New capabilities behind their own entry points" held, and it was the wrong thing to watch.** Everything the plan named is off the default path: linker, validator, parser, `lowerRaw`, GL passes (0 bytes). The +9.9 kB is the default path's own machinery: a separate flattener and printer (5.5 kB) that replace inline printing, typing rules on nodes for all of WGSL (+2.9 kB), the kind table and IR constants (+1.1 kB), a bigger raw front end (+1.4 kB; it is on the default path because `tgpu.fn` takes WGSL strings, as before), a bigger walk (+2.8 kB), partly paid back by a smaller context (−2.3 kB). The rule covered capabilities, not the cost of the design. A byte budget per package with one owner of the total would have caught it; the journal says the same.
- **Decision 12 measured the wrong esbuild number.** The esbuild resolve bundle is a third library code that esbuild cannot shake (the namespace re-export, ~100 kB minified), the same in every build. Tracking that total hid a 22.7 kB brotli fix available all along, and made esbuild-vs-Rolldown look like a property of the IR.
- **"Std is data" is half done.** Std functions are descriptors, but each one, and each callable schema, is wrapped in a closure that calls the generator. So a data-only import still carries the typed-call path (half the data bundle), and esbuild needed 278 call-site pure annotations to drop unused ones. Data would have needed neither.
- **Decision 4 (no reverse map from node to schema) has a size price** the decisions didn't name: `std.typeOf` alone grew from 23.8 kB to 49.7 kB minified, because reflection rebuilds schemas from nodes and so imports all of them.
- **The second order did not buy speed over v1.** v2 is as fast as v1 on the large module and a little slower on the small one, with 3 to 4 kB more code. The speed came from leaving the string generator, which both did. The research question "how much does moving type juggling to IR nodes save" has a modest answer: 17% of the saving, about 8% of the old resolve time.
- **The bench brief assumed identical WGSL** across builds (hash checks in `interleave.mjs`, `perf.mjs`). With "output may change once" that assumption breaks for every comparison against the string generator.
