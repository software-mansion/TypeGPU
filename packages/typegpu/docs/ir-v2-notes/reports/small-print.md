# `ir-v2-small-print`: the kind table, the flattener and the WGSL printer

Branch `ir-v2-small-print`, from `ir-v2` at `ffe1a478d`. Head `9711def50`. Four commits, none pushed.
`ir-v2-main` has no new `GATE:` commit (`git log --grep='^GATE:' HEAD..ir-v2-main` is empty), so
everything below is measured on my own head.

**In short:** the group went from 21.9 kB to 19.9 kB Rolldown minified. The target was 11 kB.
The resolve entry lost 1,676 B minified and 408 B brotli with Rolldown, and 333 B brotli with
esbuild. Generated output is byte-identical. The suite and every other check pass, and no other
entry grew.

The 11 kB target can't be reached by redesigning these modules. The brief assumed that cutting
11 kB minified would save about 5 kB brotli. That holds for about 2:1 compression, but this code
compresses about 3.3:1. With all of it removed from the bundle, the resolve entry loses only
about 6.9 kB brotli (section 4). The table-driven printer the brief proposed was the first thing
I measured, and it saves 5 B brotli.

## 1. The design

**The kind table** (`wgsir/meta.ts`). One `LAYOUT` entry per kind still drives `forEachChild`,
`mapChildren` and the validator. It used to be an object literal with 109 entries, about 1.3 kB
minified. It is now built from twelve strings, one per run of consecutive kinds, each listing the
layouts of its kinds separated by commas, with a comment that names them:

```ts
// struct, array, atomic, ptr, externalName, intrinsicType, buffer
[ir.structKind]: '_M,tv,t,_t_,_,t,v',
```

A `/* @__PURE__ */` IIFE expands them into an array indexed by kind. The array isn't in
dictionary mode, so a lookup is as fast as before. The built table was checked entry by entry
against the old one. The completeness check moved from the object's type to the existing runtime
test in `wgsirMeta.test.ts` (every kind exported by `index.ts` has an entry).

**The printer** (`wgsir/flatten/wgsl.ts`) stays a hand-written switch. Two prototypes of a
printer driven by the same table did not pay (section 3). A switch case and a template entry cost
about the same once minified, and brotli compresses the switch better because its cases repeat
each other. The special cases have to stay as code: parentheses, the comparison that reads as a
template list, the end of a comment, raw holes, literals, structs and attributes. That leaves
little for a template to replace.

**The flattening pass** (`wgsir/flatten/shared.ts`, `state.ts`). The main thing a standalone
resolve paid for the linker was the layered, transactional state. That was 1,240 B minified in
the resolve entry, and is now 174 B:

- `FlattenState` is now five stores (`names`, `taken`, `fixed`, `counters`, `directives`, each with
  `get`, `has` and `set`), plus `getData`, `setData`, `begin` and `commit`. Before, it was fifteen
  methods. The flattener calls the stores directly.
- `createStandaloneState()` is a small class whose stores are plain `Map`s. `begin()` returns the
  state itself and `commit()` does nothing: a resolve owns its state and drops it when the
  flattening throws. `resolutionCtx.ts` (`SHARED:`) creates it through `createResolveState`.
- `LayeredFlattenState` is what the linker uses (`createFlattenState`). Each of its stores is a
  `Layer` that reads through to its parent and moves its own entries on commit. Before, the class
  repeated that logic five times. The transaction checks and their error messages are unchanged.
  `typegpu/~internal` exports `FlattenState` as both the class (tests construct it) and the
  interface (`@typegpu/gl` types its state with it).

Discovery, naming and ordering can't be one walk. Naming needs the whole order first:
`namePriority`, and the fixed identifiers of every declaration, since a generated name must avoid
whatever later raw text spells. Printing needs the names of all dependencies. Discovery is
already a single walk per declaration that collects edges, fixed identifiers and enables.

**Kinds and builders.** esbuild inlines every kind constant, so only the three `TAG_` constants
remain. Rolldown inlines kinds below 1000 but keeps the 29 kinds from 1017 up as top-level
`var`s, about 300 B of declarations. Each reference is then a two-letter name instead of four
digits, so the net cost is close to zero and I left it. Builders and predicates the default path
doesn't call are dropped by both bundlers. Of `wgsir/index.ts`, the resolve bundle keeps `nodeOf`,
`kindOf` and nine `is*` predicates. `isScalarType`, `isVectorType`, `isMatrixType`,
`getScalarBasis`, `isGlobalValueDecl` and `typeOf` are gone.

**GLSL and JavaScript printers.** My design leaves them as they are. A WGSL table with per-target
overrides makes sense only if the WGSL table pays, and it doesn't. I didn't touch them.

## 2. Steps

The brief's units are Rolldown minified bytes. "Group" is the sum of the brief's three groups
(`groups.mjs … resolve --modules`). Brotli is Node's default quality 11. The four brotli
columns are resolve (esbuild / Rolldown), data-only (esbuild / Rolldown) and all-exports
(esbuild / Rolldown).

| Commit | What | Rolldown resolve, minified | Group | Resolve br es / rd | Data br es / rd | All br es / rd | Time |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `ffe1a478d` | base | 214,689 | 21,866 | 90,589 / 60,246 | 11,271 / 10,590 | 101,810 / 97,837 | |
| `085266a03` | SHARED: a standalone resolve flattens into a state without layers | 213,690 | 21,018 | 90,446 / 59,999 | 11,271 / 10,590 | 101,985 / 97,905 | not measured separately |
| `6fbc29007` | the kind table is written as runs of consecutive kinds | 213,169 | 20,139 | 90,339 / 59,863 | 11,271 / 10,590 | 101,899 / 97,793 | not measured separately |
| `a0df740ec` | SHARED: fix: `FlattenState` is the interface targets take, again (types only, fixes `tsc -p packages/typegpu-gl`) | 213,169 | 20,139 | 90,339 / 59,863 | 11,271 / 10,590 | 101,899 / 97,793 | no repeatable change, see section 5 |
| `9711def50` | SHARED: a flatten state is five stores, all-exports shrinks again | **213,013** | **19,942** | **90,256 / 59,838** | 11,271 / 10,590 | **101,802 / 97,722** | particles faster, procedural noisy, see section 5 |

Total: Rolldown resolve −1,676 B minified and −408 B brotli. esbuild resolve −1,744 B minified
and −333 B brotli. Data-only is unchanged. All-exports is −8 B brotli with esbuild and −115 B with
Rolldown, and smaller minified with both (381,382 → 381,216 and 375,793 → 375,603).

Per module, base → head (Rolldown minified, the brief's table):

| Module | Base | Head |
| --- | ---: | ---: |
| `wgsir/flatten/wgsl.js` | 9,743 | 9,756 |
| `wgsir/flatten/shared.js` | 5,510 | 5,553 |
| `wgsir/meta.js` | 2,735 | 1,893 |
| `wgsir/index.js` | 1,685 | 1,612 |
| `wgsir/flatten/state.js` | 1,240 | 174 |
| `data/wgsirNode.js` | 874 | 875 |
| **Sum** | **21,787** | **19,863** |

Step 1 made esbuild's all-exports bundle 175 B brotli larger: it carried both states, and they
shared no code. Step 4 removed that growth by turning the state into stores. Two other fixes were
measured first and rejected:

| Variant | Resolve br es / rd | All br es / rd |
| --- | ---: | ---: |
| stores, standalone state as a closure | 90,167 / 59,856 | 101,905 / 97,751 |
| stores, resolve uses `LayeredFlattenState` | 90,504 / 60,062 | 101,798 / 97,657 |
| stores, standalone state as a class (taken) | 90,256 / 59,838 | 101,802 / 97,722 |

## 3. What was tried and didn't pay

Unless stated, these are prototypes made by editing the built bundle, measured on the Rolldown
resolve bundle as minified / brotli deltas.

| Idea | Minified | Brotli | Why it was dropped |
| --- | ---: | ---: | --- |
| Table-driven statement printer (templates with slot references, a small interpreter) | −27 | −5 | the special cases stay as code, and brotli already compresses the switch's repeated cases well |
| Kind table without entries for bare kinds | −193 | −61 | the runs form took this and more |
| Kind table as block arrays | −311 | +43 | brotli worse |
| Kind table as one compact string | −549 | −142 | unreadable; the runs form gives −521 / −136 |
| Linker-only parts out of `flattenWith` (`inferredTypes`, owners, deps) | −300 | −35 | under 100 B brotli, and splits one pass into two entry points |
| Parser-only kinds out of the resolve printer | −362 | −30 | under 100 B brotli; a linked WGSL module needs them |
| Discovery and local naming as closures instead of classes (real build) | −279 | +54 | brotli worse; with the store-based state it measured −90 on Rolldown and −9 on esbuild, still under 100 B, so it wasn't taken |
| Standalone state as a class with fifteen methods (real build) | +114 | +27 | larger than the closure it replaced |
| Removing the `isPlainIdentifier` fast path | −242 | +16 | brotli worse |
| `attributeNodeOf` as a table | ≈0 | ≈−10 | noise |

## 4. What more is available

The group's brotli floor: I cut each module out of the Rolldown resolve bundle and recompressed.
The printer accounts for about 3.3 kB brotli, `shared.js` about 1.9 kB, `meta.js` about 0.67 kB,
the state about 0.5 kB before this work, and `index.js` with `wgsirNode.js` about 0.5 kB: about
6.9 kB in all. Taking 5 kB brotli off this group would mean deleting 72% of it.

What is left, largest first:

- **Merge `typeName` (in `tgsl/gen`) into the printer.** Both spell WGSL types. Upper bound
  −968 B minified and −115 B brotli. That module belongs to the task that merges the generators,
  so I left it.
- **A printer without parser-only kinds on the resolve path:** −362 / −30. This needs a second
  printer entry for linked WGSL.
- **Linker-only bookkeeping behind the linker's entry:** −300 / −35.
- Beyond that, the size is the WGSL grammar itself: one case per kind, plus the lexical rules
  that keep the output byte-identical.

## 5. Checks

All on head `9711def50` unless stated.

| Check | Result |
| --- | --- |
| Output byte-identical | Corpus with a seeded `Math.random` (see section 6), 272 files, 3,981 shaders, 3,066 of them WGSL: `diff -r` against the base capture is empty. Identical after every step. |
| Suite, `vitest run --project='!browser'` | 405 files, 5,250 pass, 0 failures, 1 expected fail, 2 skipped, 1 todo |
| `tsc --noEmit -p packages/typegpu` and `-p packages/typegpu-gl` | clean |
| `pnpm run test:style` | clean for tracked files. It reports only the two untracked corpus helper files, which are deleted now |
| `pnpm run test:circular-deps` | no cycles |
| Tree-shake, 358 cases, base vs head | 0 grew, 12 shrank (−528 to −1,684 each, −13,244 in total), 346 the same |
| Data-only and all-exports | data-only unchanged; all-exports smaller minified with both bundlers, and smaller in brotli with both (101,810 → 101,802 and 97,837 → 97,722) |
| Resolve time | see below |

Resolve time uses the bench's `particles` and `procedural` workloads (`buildwl.mjs … --build`, then
`inter3.mjs`). The numbers are median changes against the `final` workload, or head to head
against the previous head. The machine ran other tasks the whole time (load average 4–16).

| Comparison | Node particles | Node procedural | Bun particles | Bun procedural |
| --- | --- | --- | --- | --- |
| `a0df740ec` vs `final` (5 Node runs, 1 Bun run) | −2, +2, −3, +5, −1.4% | +1.7, +3.8, −1, +8.3, −3.6% | −4% | −10% |
| head `9711def50` vs `final` (3 runs each) | −19, −15, −11% | +8.3, −4.0, +2.5% | −2.9, −0.5, −2.2% | +7.8, +0.5, +3.6% |
| head vs `a0df740ec`, head to head (2 runs each, paired median) | −0.7, +9.7% | −10.5, +3.2% | +2.5, +2.8% | −0.3, +6.9% |

The head allocates less on Node (particles 0.53 MB against 0.57–0.58 MB for `final`, procedural
15.45–15.88 MB against 15.69–15.93 MB). Most differences change sign from run to run, and the
paired ranges include zero. The one number that leans one way is Bun procedural: four of five runs
were slower, by +0.5% to +7.8%, and one was −0.3%. I can't call that repeatable under this load,
and I found no mechanism for it: the head calls `Map.get` on a field where `a0df740ec` called a
method that called `Map.get`. It is the first thing to re-measure on a quiet machine.
| Other consumers | the linker, parser, GLSL target, JS target and validator tests are part of the suite and pass; `@typegpu/gl` type-checks |

## 6. Hurdles, and where the brief was wrong

- **The ratio.** The brief sets an 11 kB minified target as "about 5 kB brotli off the resolve
  entry", which assumes about 2:1 compression. This code compresses about 3.3:1: the whole group
  is about 6.9 kB brotli, so 5 kB brotli can't come from it. For the same reason, compact
  encodings (strings, tables) save minified bytes but little brotli. Only removing logic that
  appears nowhere else moves brotli.
- **The table-driven printer.** It was the brief's main idea, and it measured −27 B minified and
  −5 B brotli. Walkers did gain from the table, because a walker only needs to know where the
  children are. A printer needs every slot by name, plus the lexical rules.
- **"Discovery, naming and ordering as one walk"** is not possible while names must avoid every
  identifier that raw text spells anywhere in the output (section 1).
- **The corpus wasn't deterministic.** `rawFn` and `targetOptions` tests use random names, so two
  captures of the same commit differed. I seeded `Math.random` per test (an LCG, seed 117440512)
  through a separate vitest config, then checked that two base captures were identical. The
  helper files were untracked and are deleted, not committed.
- **Two state implementations made all-exports grow.** The first step broke the "no other entry
  grows" rule for esbuild all-exports (+175 B brotli), and `tsc -p packages/typegpu-gl` failed
  until `a0df740ec`, because `@typegpu/gl` types its state with the class. Both are fixed on the
  head.
- **Machine load.** Other tasks kept the load average at 8–19. Timing differences of a few percent
  changed sign between runs, and one example test (`probability.test.ts`) and one timing test
  ("names 5,000 locals in linear time", ratio 12 against a limit of 8) each failed once under
  load. Both pass alone (the second 5 of 5), and the final full suite passed with 0 failures.
