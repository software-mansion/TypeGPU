# Journal of the second IR run (v2)

Running log of the orchestrator: decisions, hurdles, mistakes. Raw, written while the work happens.

The first run (v1) lives on `typegpu-ir-scaffold` and `ir-linker`. Its report gives a plan in the order we would build it a second time. This run follows that plan on `ir-v2`, which starts from `feat/ir-scaffold` (`7036dcd12`): main's string generator plus the IR type and attribute nodes.

## Setup

- `ir-v2` created and pushed. Two read-only checkouts for the agents: v1 (`ir-linker`) and the linker built on main's string generator (`linker-on-main-prototype`).
- Decision: the report says "deprecate namespaces". The request for this run is to remove them. Step 1 therefore deletes `tgpu['~unstable'].namespace()` and its internals, and `tgpu.resolve` becomes a fresh link.
- Decision: step 2 ("output may change once") removes byte-identical snapshots as the acceptance test. Something has to replace it before the generator is touched. Two things are built first, on the old generator: a corpus of every shader the test suites produce, and a checker that compares two WGSL modules apart from names, declaration order, parentheses and blank lines. The checker has its own parser and imports nothing from the product, so it cannot share a bug with it.
- Decision: the IR spec is its own short task and everything else that needs nodes waits for it. In v1 the node set grew out of what the generator emitted and the parser had to retrofit seven kinds.
- Decision: the two research questions of this run (typing on nodes instead of schemas; visitors, rewriters and builders) start now, in parallel with step 1, on code that exists today. Their results have to be in before the generator is written, because they decide what an expression's type is and how nodes are built.
- Hurdle: `feat/ir-scaffold` is 53 commits behind `main`, and the linker prototype on the string generator was built on the newer `main`. The step 1 agent ports it backwards.

## Wave 1 (seven agents)

| Task | Model | Branch |
| --- | --- | --- |
| Step 1: linker on the string generator, namespaces removed, Three ported | Opus | `ir-v2-linker` |
| Step 3a: IR spec from the WGSL grammar, kind table, validator | Opus | `ir-v2-spec` |
| Research: typing module over type nodes, measured against schema typing | Opus | `ir-v2-typing` |
| Research: inventory of schema juggling in generation, profile and bytes | GPT | none |
| Research: visitors and rewriters for IR consumers | Opus | `ir-v2-visitors` |
| Research: construction of nodes in the generator | GPT | `ir-v2-builders` |
| Corpus of old output and the WGSL equivalence checker | GPT | `ir-v2-corpus` |

## Wave 1 results so far

Reports are copied into `reports/` as delivered, with local paths replaced.

- **Corpus and `wgsl-equiv`** (`reports/corpus.md`), merged. 2,300 captured shaders from the old generator (1,882 WGSL, 418 GLSL), two runs identical. The checker has its own parser, caught 9,320 of 9,320 seeded mutations and accepts every entry against a renamed and reordered copy. Naga rejects 279 old outputs: partial snippets, unsupported extensions and 141 not yet triaged.
  - Finding against the brief: structural hashes alone lose sharing (two identical private globals, written twice against once each, hash the same). The checker also verifies a one-to-one mapping of references.
  - Hurdle to remember: a failing snapshot assertion stops a test before its later resolves are captured. Missing keys on the new generator need a look before any conclusion.
- **Inventory of schema juggling** (`reports/typing-inventory.md`). 1,341 to 2,843 lines can move to nodes on the string generator, out of 4,628 surveyed. Typing code is 11 to 14% of sampled resolve CPU, but the estimate for the representation change alone is 0 to 3%, and a working partial rewrite made the bundle slightly larger. The measurable win was skipping conversions that do nothing (4.9 to 9.4% less allocation), which works with schemas too.
  - Decision: move type decisions to nodes for one source of truth, not for speed. Replace the schema code in place. Do not ship a second node typing library beside it.
  - What stays on JavaScript objects: value construction, nominal struct identity, holder attributes, loose types, auto-structs, the implicit-pointer flag.
- **Construction of nodes** (`reports/builders.md`). Per-kind builders cost 101 to 153 brotli bytes and caught nothing extra. A module validator in tests caught 8 of 10 injected faults, including one that survived all 4,896 tests with identical WGSL. Shared signature families for std saved 161 lines and 86 brotli bytes on 29 builtins. A global builtin table and build-time code generation did not pay. No speed difference between ten designs.
  - Finding against the brief: none of v1's 65 review findings was a malformed tuple from a producer. The producer-side findings were stale nodes reused in the wrong context. Builders do not help there.
  - Decision: plain tuples, one choke point for overload, conversion and result type, validation of finished modules in tests.
- **IR spec** (`reports/spec.md`), merged. 106 kinds. No formatting flags. Value declarations sit at the end of the expression range, so `isExpr` and `isStmt` are one range compare each. The kind table is one string per kind and cannot be left incomplete (type error). Table plus walkers cost 0.9 kB brotli, the validator 2.7 kB and stays out of production. Tree-shake report: 358 bundles, 0 changed.
  - Findings against the plan: evaluation order for struct construction needs no slot (tuple order is evaluation order, the generator hoists); entry-point inputs and outputs need no new nodes (a cached derived view); phony assignment and expression statements are one node.

## Wave 2

Started when the spec landed. The parser waits for the tokenizer, the typing module and the printer, so that it does not grow private copies of them.

| Task | Model | Branch |
| --- | --- | --- |
| Step 4: shared flattening pass and WGSL printer, proven on random IR with Naga | Opus | `ir-v2-flatten` |
| Step 7: one tokenizer and front end for user WGSL, wired into the string generator, with a differential generator | GPT | `ir-v2-raw` |
| Step 6: std as data on the string generator | GPT | `ir-v2-std` |
| v1's tests and 65 review findings as an acceptance pack, before the generator exists | GPT | `ir-v2-tests` |

- Decision: steps 6 and 7 start on the string generator. Their output (descriptors, the tokenizer and front end) survives the generator switch, and byte-identical output on the old generator is a free test for them.
- Decision: v1's regression tests are ported first. v1 wrote each of them after a reviewer found the bug.

## Step 1 merged, more results

- **Step 1, linker on the string generator** (`reports/linker.md`), merged. Namespaces are gone from the API, types, options, internals, docs and examples. `tgpu.resolve` and pipelines do not go through the linker and print the same bytes as before. The three gaps of the earlier prototype are closed: names are tokens fixed at commit (so a nested request gets the plain name, as on the IR), a failed request drops its cache layer (no undo log), a nested describe of an item in progress is handled one level deep and throws beyond. Default path +104 to +159 B brotli. Two GLSL bugs found while porting Three.
  - Finding against the brief: GLSL cannot stay internal. It needs a generator per request and state per linker, passed through `unstable_shaderGenerator` and `glLinkOptions()`.
  - Mistake of mine: the brief said `vitest -u <file>`. In vitest 4 that takes the path as the flag's value and updates the whole suite. It happened once. The brief now says file first, flag last, and `git status` after.
- **Corpus check of step 1.** I re-captured the corpus on the merged branch: 1,787 WGSL entries equivalent, 408 GLSL identical. Every difference is in a test that moved from namespaces to the linker. Two gaps: linker output is not captured (Three went from 78 entries to 9), and the hooks patch generator internals that the next step rewrites. A task is fixing both and re-baselining.
  - Mistake of mine: I merged another branch into my checkout while the capture was running there. The result still stands because both states print the same, but it will be rerun.
- **v1's tests as the acceptance pack** (`reports/tests.md`, `reports/tests-checklist.md`), merged. 100 cases: 48 pass on the string generator, 52 are expected failures with a reason each. All 65 review findings are in a checklist. 560 more v1 cases wait for an API (IR, parser, CPU targets, GLSL on the IR).
  - Finding: two v1 snapshots expect two bindings on one `@group`/`@binding` after joining outputs. Not reproduced.
  - Hurdle: the pack and step 1 ran in parallel. 19 ported cases use `namespace()`, which step 1 deleted. 15 of them are expected failures that now fail for the wrong reason. A task is moving them onto the linker.
- **Step 6, std as data** (`reports/std.md`), merged. 138 of 194 functions are data, 46 keep a callback, 631 fewer runtime lines. No snapshot changed. 706 per-export bundles: none larger. Resolve bundle 641 B brotli smaller on esbuild, flat on Rolldown.
- **Typing module on nodes** (`reports/typing.md`). All type rules run on nodes in about 720 lines with no schema import. Replaying the recorded calls of five workloads, node rules are 3.0 to 4.7 times faster than schema rules, and typing is 10 to 24% of a resolve. No size saving: +0.2 to +0.6 kB brotli in the end-to-end slice.
  - The two studies disagree on speed. The inventory estimates 0 to 3% of a resolve from the representation alone. The module's author estimates about 10% from a tight-loop replay and could not confirm it end to end on a loaded machine. The honest number comes from the finished generator.
  - Finding against the plan: "make conversion a lookup" is wrong on nodes. A table, interning and pair caches were no faster than the plain rules.
  - Finding about the old code: arrays, pointers, atomics and textures convert into each other by type tag. A snapshot locks in a pointer address-space mismatch that Naga rejects. v2 follows WGSL and keeps a named compatibility predicate for the three sites that rely on it.
  - Mistake of mine: I merged the module before type-checking it against the finished spec and std. It did not compile. I undid the merge and gave the reconciliation its own task.

## Wave 3 (in progress)

| Task | Model | Branch |
| --- | --- | --- |
| Move the 19 namespace-based ported tests onto the linker | GPT | `ir-v2-tests-linker` |
| Typing module onto the final spec, canonical vector and matrix nodes, WGSL rules | Opus | `ir-v2-typing-final` |
| Corpus capture for linker output, hooks at public boundaries, new baseline | GPT | `ir-v2-corpus-2` |

## Visitors, the raw front end, and the cost of working in parallel

- **Visitors and rewriters** (`reports/visitors.md`). Ten designs on v1's real walks. The per-kind child-slot table with generic `forEachChild` and copy-on-write `mapChildren` is the recommendation, which is what the v2 spec already has. It saves no bytes (7,263 against 7,364 brotli for three consumers, +355 B once in the resolve bundle) and no time. It buys one thing: a child left out of a hand-written walk passed `tsc` and all 221 captured modules, and the same mistake in the table is a type error. 28 of 85 kinds never occur in the docs examples, so tests cannot carry that guarantee. Printers stay hand-written switches with a `never` check.
  - Baseline from v1: 11 of 69 review findings came from a walk or a rewrite, 3 more from dependencies that are not edges in the IR. A better walker addresses one finding in six.
  - Not worth doing: layout bits in the kind number (+5 B, renumbers everything), generated code (+219 B), templates (+153 B, a missing one fails at runtime), fold (+448 B, 2 to 3 times slower), classes (a missing child still goes unnoticed). A uniform layout is the only real saving (535 B) and loses per-kind types.
- **Step 7, raw WGSL front end** (`reports/raw.md`), merged. One tokenizer (0.4 kB brotli) and one lexical pass with scopes. 12,000 adversarial cases against the old scanners: the old code threw on 2,459 and printed WGSL that Naga rejects on 5,987. Existing snapshots unchanged. **Cost: 1.5 to 1.9 kB brotli on the default resolve path**, the largest increase of this run so far.
- **Namespace tests moved to the linker** (`reports/tests-linker.md`), merged. Five defects of the string generator show through the linker and are pinned as expected failures: vertex cache ignores varying locations, a helper described without a root loses logging, a compact raw header is compared with a name token, a cached specialization hides recursion, a live linker retains a shell-less closure. v1 fixed the first, second and fourth through cache keys and recorded effects. They are targets for the generator port.
- **Hurdle: three tasks in parallel on one area.** The ported tests, the linker and the raw front end were written at the same time and each was green on its own. Merged, about 20 raw-WGSL tests disagree: some were expected failures that now pass, some pin quirks of the old scanners that the front end changes on purpose, and the linker still scans text itself. A fourth task reconciles them. Tests that pin behaviour should not be ported in parallel with the task that changes that behaviour.
- The decisions for the generator are written down before it starts: `generator-decisions.md`. Each one names the measurement or finding it comes from.

## End of the string-generator phase

Steps 1, 6 and 7 are done on the old generator, and steps 3 and 4 exist beside it, unused. The suite on `ir-v2` at `f68ea99c7`: 4,654 passed, 15 expected failures, 2 skipped, 1 todo.

- **Raw front end reconciled** (`reports/raw-reconcile.md`), merged. All 20 disagreeing tests settled, 10 more of v1's regressions pass outright, expected failures 40 to 15. The linker's own text scanner and directive detector are deleted. The compact-header defect found through the linker is fixed. It was asked to trim the front end and added about 250 B brotli instead.
- **Corpus for the port** (`reports/corpus-2.md`), merged. Linker records and outputs are captured, hooks sit on public entry points, the mocked device and the WebGL upload, and a mode continues past failed shader assertions. The baseline for the generator port is captured on `f68ea99c7`: 3,298 entries (2,727 WGSL, 571 GLSL; 819 linker records, 116 linker outputs). Naga rejects 563 WGSL entries of the old generator: 387 partial, 22 unsupported, 154 other.
- **Typing module on the final spec** (`reports/typing-final.md`), merged. Three modules: rules, shared vector and matrix nodes, layout off the resolve path. Follows WGSL; the old loose rule is one named predicate. Two more defects of the old rules: matrix products with mismatched dimensions accepted (84 cases), arrays of different structs converting into each other. The rules are 3.3 kB brotli; about 5.2 kB minified of schema rules should leave when the generator switches.
- **Step 4, flattener** (`reports/flatten.md`), merged. 20,000 random modules through Naga. Shared pass 3.1 kB brotli, WGSL printer 5.6 kB. One printer rule that neither the plan nor the spec had: `f(a < b, c > d)` reads as a template list. Four Naga bugs found and avoided.
  - Hurdle: the random-module generator is 1,584 lines, larger than the printer, because WGSL's constant-expression rules make "well typed" hard to generate.
  - Hurdle: a lint autofix changed a random comparator's `sort` to `toSorted` and 1,250 of 2,000 seeds printed something else.
- **Size checkpoint** (`size-checkpoints.md`). Default resolve against the start of the run: +1,548 B brotli on esbuild, +2,013 on Rolldown. Nearly all of it is the raw front end; std as data gave back about 0.6 kB on esbuild. All exports +6.2 to +6.6 kB, the linker.

What this phase shows against v1, before any generator work:

- v1 wrote the linker last, after five review rounds on shared namespaces. Here the linker contract, with every rule v1 learned from review, passed on the old generator on the first day, and namespaces are deleted.
- v1's raw WGSL handling was rewritten in every review round. Here it was replaced once, on the old generator, with a differential generator of 12,000 cases written at the same time.
- v1 found 65 defects by review after the port. Here 100 of its regression tests and a 65-row checklist existed before the generator was touched, and 85 of the 100 already pass.
- v1 used byte-identical snapshots as its acceptance test and paid with formatting flags. Here the acceptance test is a corpus of 3,298 captured shaders and an independent equivalence checker, both proven on the old generator.

## Wave 4

| Task | Model | Branch |
| --- | --- | --- |
| Step 5a: generator contract on the IR, one vertical slice, work packages | Opus | `ir-v2-contract` |
| Step 3b: WGSL parser, `lowerRaw`, round trip over the corpus, fuzzing | GPT | `ir-v2-parser` |
| Review A: the IR foundation (spec, validator, typing, flattener), findings as failing tests | GPT | `ir-v2-review-a` |
| Review B: the string-generator phase (linker, raw WGSL, std as data) | Opus | `ir-v2-review-b` |
| Fixes A1: flattener, naming transaction, linker records | Opus | `ir-v2-fix-a1` |
| Fixes A2: typing rules and the validator | Opus | `ir-v2-fix-a2` |

Reviews run across models: GPT reviews what Opus wrote and the other way round. Both reviews happen before anything is built on the reviewed code, which v1 did not do.

## Review A and the contract

- **Review A** (`reports/review-a.md`): 81 failing cases against the foundation, in five test files. 9 printer and names, 7 state and records, 5 integration, 30 typing, 30 validator. Several share a cause.
  - The most dangerous one (P09): two functions share the tuple `let value = rate`, the second function has a local `rate`. Discovery reserves the global only for the first user of the shared tuple, so the second binds to its local. With equal types Naga accepts the output and the value is wrong. Sharing subtrees between functions is normal in this IR, so this would have reached users.
  - The flattener had its own scanner for raw text and repeated three mistakes the tokenizer had already fixed (carriage returns, Unicode identifiers, hex literals). One tokenizer was the plan, and a second scanner still appeared within a week.
  - 20,000 random modules through Naga did not find any of this. The random generator never shares a subtree between functions and never writes raw text with comments. A reviewer who tries to break the code finds a different class of defect than a fuzzer that tries to cover the grammar.
- **Step 5a, the generator contract** (`reports/contract.md`, work packages in `reports/contract-workpackages.md`), merged as `c7238c12d`. One vertical slice through the public API: a function with a struct parameter, a std call, an implicit conversion, a local, an `if`, two returns and a uniform of a bind group layout. Naga accepts it, `assertValidModule` passes, `wgsl-equiv` says equivalent to the old output.
  - The old generator class (2,428 lines) and its base are deleted. `resolutionCtx.ts` went from 1,481 to about 530 lines.
  - The branch is red on purpose: 501 type errors, 2,689 of 4,109 tests pass. Every unported path throws an error tagged with its work package.
  - Hurdle: Vitest turns a missing named import into `undefined`, so the slice passed while the package did not link as ESM. The size bench caught it. "Links as strict ESM" is now a rule for every commit of the port.
  - Hurdle: the type checker undercounts. About 13,800 lines in 50 files still use the snippet type and compile. Done is "no import of `data/snippet.ts`", not "no type error".
  - Hurdle: the bench could not run on a commit that is incomplete on purpose and was copied with two checks removed.
  - A decision changed: `let` never has to become `var` after the fact for a JavaScript `let`. And the side-effect walk had to move out of the typed-call module, or every callable schema would pull the kind table into the data-only bundle.

## Wave 5: the generator port

Ten work packages, none above about 14% of the work. Six started at once on `c7238c12d`, the other four start as slots free up.

| Package | Model | Branch |
| --- | --- | --- |
| `gen-fn`: functions, shell-less functions, entry points (the gate: 435 of 1,420 failing tests stop here) | Opus | `ir-v2-gen-fn` |
| `gen-expr`: expressions, access, calls, values known at generation time | Opus | `ir-v2-gen-expr` |
| `std-ops`: signatures on type nodes, operators, numeric, matrix, callable schemas | GPT | `ir-v2-gen-std-ops` |
| `std-rest`: textures, atomics, lowerings, `console.log` | GPT | `ir-v2-gen-std-rest` |
| `resources`: buffers, textures, layouts, slots, accessors, lazies | GPT | `ir-v2-gen-resources` |
| `resolution`: context, pipelines, the linker on flattener records | GPT | `ir-v2-gen-resolution` |
| `gen-stmt`, `gen-raw`, `gl`, `packages` | later | |

What is different from v1's port (`reports/port-rules.md`):

- All worktrees share one git repository, so an agent merges another package's branch when it needs that work. Milestones others wait for are commits whose message starts with `GATE:`. In v1 each package saw the others only after the orchestrator merged, and the gate packages blocked everyone for hours.
- Snapshots are not the acceptance test. A test file is accepted when its captured shaders are equivalent to the baseline corpus and Naga accepts what it accepted before. Only then are its snapshots updated.
- A list of what must not come back (wrapper objects, strings during generation, formatting flags, typing on schemas, state outside the context, hand-written walks) is in every brief. In v1 each of these arrived through a package that had no reason not to.

## Step 3b, the parser

Merged as `795811fdb` (`reports/parser.md`). `gen-raw` started on the freed slot.

- All 2,164 corpus shaders that Naga accepts parse, validate, print, pass Naga again and reparse to an equal graph. 15,000 random programs do the same, also through `lowerRaw`.
- It costs the default resolve path 0 bytes, and all 358 tree-shake cases are unchanged. The parser alone is 10.4 to 10.6 kB brotli. Parsing 255 functions takes about 3.1 ms.
- The parser found things the spec had missed, before the generator depends on them: attributes on blocks and switch bodies, symbolic buffer sizes, a `subgroup_size` attribute, a type for unresolved external names, float literals that round twice when they go through a JavaScript number.
- Hurdle: the strict equivalence checker passes only 78.9% of round trips. All 457 differences are places where the IR has one representation for two spellings (explicit or inferred annotation, `@workgroup_size(8)` or `(8, 1, 1)`, numeric spelling). The checker treats syntax as significant. The plan said "equivalence check" as if one tool settles it. It takes the strict result plus a classification of every difference plus the compiler.
- v1 wrote the parser last and found eight IR gaps with it after every producer existed. Here the same kind of gaps cost a few optional tuple slots.

## Fixes A1 and review B

- **Fixes A1** (`reports/fix-a1.md`), merged as `ba13d438f`. 20 of its 21 review cases pass. Discovery walks each declaration on its own, so a shared subtree counts for every function that holds it. The flattener's private scanner is deleted and raw text goes through the tokenizer. Record dependencies come from discovery's edges, not from the names the printer asked for. Rules for template lists and comment boundaries are one section of `docs/ir.md`.
  - The random modules now share `let`s and parameters between functions and put a capturing local in front of them. With the old bug put back, Naga rejects 6 of 200 modules. The fuzzer was extended by the review, which is the right order of blame.
  - Cost: shared pass +0.3 kB brotli, printer +0.6 kB. Flatten time unchanged.
  - Hurdle: the fix tasks were split by file, the review by section. One integration case (a 10,000-call chain overflows the validator's stack) sits in the other task's file and stayed open.
  - Hurdle: two merge conflicts with the parser, which had touched the same printer function for the same reason (types that cannot be spelled). Two tasks fixing one function from two sides is a sign the function was underspecified, here: when a declaration needs a type annotation.
- **Review B** (`reports/review-b.md`): 7 defects in the string-generator phase, 8 failing tests, merged. About 1.1 million std, operator, constructor and texture cases were compared with the base, and no difference was found where the number of arguments is right.
  - Five defects survive the move to the IR unless designed against: a failed request leaves its root in the linker's log generator, a template's directives leak into every output of a linker, the header repeats directives on every describe, std calls print extra arguments, the Three port finds `enable` with a regular expression.
  - The last one was written after the tokenizer existed. Same pattern as the flattener's private scanner: "one tokenizer" as a rule does not stop a second scanner. A lint rule or a grep in review would.
  - The running `resolution` and `std-ops` agents were told about their findings while working (a note read between tool calls), and the tests are on `ir-v2` for them to merge.
  - Not a defect, but missing from the plan: pins on an incremental linker depend on the order of describes. 21 of 150 fuzz seeds throw where a one-shot link succeeds. It follows from "numbers never change" and needs a sentence in the docs.
- `gen-stmt` and `gl` started on the freed slots. `gl` also carries step 8: lowerings that are not GLSL syntax are written as shared passes under `wgsir/passes/`.

## Port, first three packages back

`gen-raw`, `gen-fn` and `resources` are merged (`reports/port-gen-raw.md`, `port-gen-fn.md`, `port-gen-resources.md`). `packages` started on a freed slot, so all ten are started.

State of `ir-v2` at `ccbe27cea`, measured here: 40 type errors, all in tests (501 at the contract). Unit suite at `177cb0243` (before `gen-fn` and `resources` were merged on top): 3,938 passed, 744 failed, of which 536 are snapshot mismatches.

- **Agents merging each other's branches works.** Every branch had the gates of all others within the first hours, and each finished package had 130 to 270 commits of other packages in its history. No package waited for the orchestrator. `gen-raw` started fourth to last and finished first.
- **`gen-raw`**: 235 of 235 assigned tests, text substitution deleted (stitcher and resolvable strings gone, 180 lines). The raw path costs 4.0 to 4.5 kB brotli on the default resolve path, of which the front end is 2.1 to 2.2 kB.
- **`gen-fn`**: both gates in one commit. Entry points, auto-IO structs, defaults, destructuring, recursion per specialization. The shell-less cache is a `WeakMap`, which fixes one of the five pinned linker defects.
- **`resources`**: the schema-to-WGSL resolver (286 lines) is deleted. Naga accepts 29 corpus entries it rejected before, 0 new rejections.
- **Hurdle: `git rerere` is shared between worktrees.** It is enabled in the machine's git config. A conflict resolution recorded by one agent was applied to another agent's merge of the same file, without a conflict marker, and dropped a recursion guard. The owner's version covered the case, so nothing broke. All agents now merge with the cache off.
- **Hurdle: the equivalence tool is too strict to be a gate.** All three packages report the tool's count and a hand classification side by side. Elided annotations, `@workgroup_size` defaults and merged `enable`s are differences to the tool. The per-file rule "update snapshots only when the file compares clean" blocks a file on one harmless difference. The rule needs a class of accepted differences that the tool knows.
- **Contract problems found by the packages:**
  - `ctx.expectedType` could be a list of type nodes, which cannot be told apart from a compound type node by shape. That breaks decision 2. Nobody assigns a list.
  - The raw function stub did not receive the shell or the stage it was supposed to check.
  - A raw expression is not always a complete expression. A snippet can be half a header. Raw references cannot all be named declarations.
  - A schema probe alone cannot refresh a nested struct's name when a cached parent is the only read.
  - Struct equality at the accessor boundary is structural, not WGSL's nominal identity.

## Port: `std-rest` and `resolution`

Both merged. Five of ten packages are in. `ir-v2` at `6049e0fb6`: 28 type errors, all in three test files of other packages.

- **`std-rest`** (`reports/port-gen-std-rest.md`): 103 of 140 assigned tests, the rest are snapshots. Texture signatures are families on type nodes. Log serializers are IR built in code. Rootless logging, one of the five pinned linker defects, passes.
- **`resolution`** (`reports/port-gen-resolution.md`): pipelines, roots and the linker run on the IR. `linkCapture.ts` with its name and number tokens is deleted.
  - All five pinned linker defects pass. All five linker findings of review B pass, with the review's tests unchanged.
  - The linker went from 1,636 to 990 lines and from 5,918 to 4,067 B brotli. A standalone `tgpu.resolve` bundle contains no linker code.
  - `names: 'random'` stays, as a naming strategy of the flattener.
  - What the plan did not have: a name and a module directive have different lifetimes. A shared name commits once per linker. A directive belongs to each projected output, because two templates on one linker may set opposite `diagnostic` severities. The flattener's transaction had to learn to commit names without directives.
  - Also new: the record's dependencies and the printed references answer different questions. An inferred struct type is an edge of the graph but not something the record's text names.
  - Left red on purpose: 11 linker assertions and 15 render pipeline snapshots that pin old spelling (an explicit `u32` annotation on `2u`, a single newline between template and declarations). The agent did not add formatting exceptions. They wait for the improved equivalence tool.
  - Visible to users: a shell-less vertex function's inferred input order now follows destructuring order, and the pipeline descriptor follows the shader. Hosts that inspect attribute indices see a different order.

## Port: `gen-stmt` and `std-ops`, and the size problem

Both merged. Seven of ten packages are in (`gen-expr`, `gl`, `packages` are running). `ir-v2` at `e840c3174`: 3 type errors, all test reads of a removed `origin` property. Unit suite one merge earlier (`3c45b5426`): 4,147 passed, 541 failed, 427 of them snapshots.

- **`gen-stmt`** (`reports/port-gen-stmt.md`): every statement kind is on the IR.
  - A contract error: the work package said a JavaScript `let` is a WGSL `var`. The old generator printed `let` for both unless the local is written, and `const` for literal values. So a local starts as `let` and a `markWritten` on the function scope turns it into `var`, in place, while the function is still being generated. Decision 7's one exception is needed after all, for a different reason than the decision named.
  - The equivalence tool could not parse a lone `default:`, so every `switch` compared as different until the agent fixed the tool.
- **`std-ops`** (`reports/port-gen-std-ops.md`): the answer to the first research question, on real code.
  - Lines: typing and conversion in std and the call path went from 944 to 509 (minus 46%). The schema conversion module (507 lines) and infix dispatch (89 lines) are deleted. `wgsir/typing.ts` grew by 82 lines over the same time.
  - Data-only bundle: minus 2.3 to 2.4 kB brotli against the contract commit, and minus 0.5 kB against the string generator (15,358 against 15,876 on esbuild).
  - Speed: a typed call (overload choice, conversion, building the result) is 2.4 to 4.6 times faster, interleaved in one process. That is the call alone, not a resolve.
  - All 208 disagreements between the old schema rules and the node rules now go the node way. 111 conversions by tag only are rejected, 84 malformed matrix products are rejected. No valid-call snapshot changed.
  - Arity is checked once in the typed-call choke point for 107 std functions. It costs 48 to 132 B brotli. The old hand-written emitters bounded arity by accident, std as data lost that, and review B found it.
- **Size is a problem.** The default resolve path is now 87,282 B brotli on esbuild and 56,241 on Rolldown. The string generator at the start was 74,062 and 44,018. That is +13.2 and +12.2 kB, more than v1's +8.0 kB, which v1's report already called too much.
  - Known parts: raw path 4.0 to 4.5 kB, flattener and printer about 9 kB (they replace the old printer code, so the net is smaller), typing rules 3.3 kB.
  - Suspected: modules of the old generator that are still imported (`data/snippet.ts` has importers), error message text, type-name tables that now exist in four places.
  - The plan's step 9 says "measure at every checkpoint". The measuring happened, each package reported its own number, and nobody owned the total. A budget per package would have been the right form of that rule.
  - A task now attributes the bytes per group against the old generator and trims.
- **Reviews started before the port is finished**: C1 (GPT) on `gen-fn`, `gen-stmt` and the contract core, C2 (Opus) on resources, raw, the linker and `std-rest`. Each reviewer is the other model than the authors of most of its scope.

## Fixes A2, and what a late foundation fix costs

`ir-v2-fix-a2` finished (`reports/fix-a2.md`): all 60 typing and validator cases of review A pass, plus the stack overflow on long call chains.

- The typing module now has two layers. WGSL rules say what type WGSL gives an expression. TypeGPU calls insert the casts the generator wants and end in the WGSL rule. The review had found the two mixed: 30 cases where the module answered a TypeGPU question when asked a WGSL one.
- The validator checks scope, types and control flow, without recursion. On 3,000 mutated modules it rejected none that is valid and missed 35 that Naga rejects.
- Cost: typing on the default path goes from 3.3 to 4.6 kB brotli. The validator is 11 kB brotli and stays out of production bundles.
- **Hurdle: it does not merge.** The fix branch was cut before the parser and before the port. Meanwhile the parser changed the same two files and seven packages were written against the old typing API. The merge has 18 conflict hunks in three files and changes the meaning of `constructorSignature` under the generator. A separate task integrates it.
- This is the cost of starting the port while a review of its foundation was still being fixed. The review took one task, the fixes two, the integration a fourth. Reviewing the foundation before the port was right. Starting the port before the fixes landed saved hours of wall time and costs one integration task. With a slower port it would have cost more.
- What an eager validator would have caught earlier: a test helper of the flattener built `let` declarations of abstract type, which is not valid WGSL. The first validator did not look at types.

## The equivalence tool gets named rules

Merged (`reports/equiv-canon.md`). The checker now reports a strict and a canonical result side by side. Each canonical rule has a name, a WGSL section, a positive and a negative test and a mutation check. A per-file verdict exists for the snapshot rule.

- On a capture of `ir-v2` at `501d2badf` against the baseline: 1,751 entries pass strictly, 2,027 with the rules. 104 of 223 test files are clean. 815 entries are missing, of which 777 are the GL and Three suites that do not load yet.
- The rules settle 307 of the parser task's 457 differences without assumptions, and all 457 if nearest-even rounding of decimal literals is assumed. WGSL leaves that rounding to the implementation, so the default gate does not assume it.
- Strict mode still catches all 9,320 mutations. With all rules on, 9,315. The five others delete an empty statement, which is what one rule accepts.
- What remains different is now a list with causes: 435 module entries. The largest groups are a changed return of a test helper (171), literal types (104), and value statements that used to be invalid and are now phony assignments (62).
- **Six entries that Naga accepted before are rejected now.** Four are in `sideEffects.test.ts` (a function returning a pointer to a local, builtins without a value returned as values), one returns `120000000000` as `i32`, one enables `subgroups`, which Naga does not support. They go to the expression package or the fix wave.
- One difference the tool flags as a definite change of evaluation order is the intended one: the old generator printed `Struct(firstImpure(), secondImpure())` for a literal written in the other key order and warned. The new one hoists `let second = secondImpure();` and keeps JavaScript's order.
- Changes a user can see, to be listed in the report: vertex input member order follows destructuring order (the pipeline descriptor follows the shader), and catch-all binding numbers follow the new order of first use in four cases.
- This tool should have had these rules from the start. The plan said "an equivalence check instead of byte equality" and five tasks each wrote their own classification script before one task put the rules into the tool.

## The port is in, and what it left at the seams

`gen-expr` and `packages` are merged. Nine of ten packages are finished, `gl` is still running (its work so far is already on `ir-v2` through the others' merges).

`ir-v2` at `43d0cf4c1`, measured here: 3 type errors, all in tests. Unit suite: 4,410 passed, 529 failed, about 420 of them inline snapshots, 54 of them review-A cases that wait for the typing integration. No test file fails to load. At the contract commit it was 2,689 passed, 1,420 failed, 27 files not loading.

- **`gen-expr`** (`reports/port-gen-expr.md`): every expression case builds nodes, the snippet code of expressions is deleted. 543 of 727 tests in its files pass. Its remaining failures are nearly all in other packages' files.
- **`packages`** (`reports/port-gen-packages-REPORT.md`, per-example table in `port-gen-packages-EXAMPLES.md`): Three is on the IR linker and reads directives from records, 63 of 63 tests. Docs examples: 72 of 76 tests, 277 of 281 captured shaders keep their meaning, no new Naga rejection.
- **A real defect in real shaders.** Four docs examples compute different numbers. `1.0 / gamma` with a named constant is now abstract-precision arithmetic rounded once, where the old generator computed in f32. The typed-call choke point concretized the result type and not the operation. The differences are in the eighth decimal. No unit test caught it, the first-difference triage hid it behind index suffixes, and the equivalence tool would have accepted it under a naive "numeric spelling" rule. It was found by reading the docs example comparison entry by entry.
  - This is the strongest argument so far for the corpus of real shaders as the acceptance test, and against trusting a tool's summary line.
- **Defects at the seams between packages.** Each package handed the defects it saw in another's files to its report. The list is `reports/fixwave-open.md`: return rules against expression origins, expected types leaking into declarations, bindings numbered for resources that were pruned, a copy in a conditional rejected, entry-point interface order.
  - File ownership made ten parallel packages possible and made nobody responsible for these. v1 had the same shape of problem and found the seams through five review rounds. Here they were listed by the packages themselves on the day they finished, because every report had a "Blocked by another package" section.
  - Two fix tasks take the list: F1 (GPT) numbers, conversions, std; F2 (Opus) functions, expressions, statements, bindings.

## Review C1: functions, control flow, entry IO

48 failing tests, merged (`reports/review-c1.md`). The old generator passes 21 of the 48 assertions and fails 27, so about half are regressions of the port and half are inherited. Naga rejects 16 of the new outputs, four of which the old generator got right. A differential fuzzer of 384 outputs found nothing. Every finding came from the reviewer reading the design.

The three to fix first all come from decisions of this run:

- **Hoisting (decision 11) had no rule for where a hoisted effect may go.** `while (Pair({b: tick(), a: 0}).b < 3)` hoists `tick()` in front of the loop and the loop never ends. A `for` condition hoists a read of the loop variable out of its scope. A later call is hoisted in front of an earlier read. The decision said "hoist into `let`s when key order differs". It needed: never across repeated or conditional evaluation, never past an earlier read, never out of scope, and reject where none of that is possible. The old generator reordered and warned, which was wrong once. The new rule was wrong in three more ways.
- **A function boundary did not isolate the caller's context.** A default argument's temporary was declared in the caller and the memoized function kept reading names that exist only there. The caller's expected type leaked into a cold generation. Decision 6 listed effects and keys and missed implicit inputs that the walk carries in the context: the statement destination and the expected type. The first run had the same class of defect and found it by review too. The rule that would have caught it: a cached function must be identical whether generated cold or through any caller, checked as a property test.
- **An explicit copy lost its marker** before a binding consumed it, and a ternary of a copy wrote through to the source.

Also from the review: a process-wide set of builtin names in `tgsl/gen/facts.ts`, against "no state outside the context".

A third fix task (F3, GPT) takes the F-numbered findings. F2 was told where the two lists overlap.

## The GLSL target

`gl` is merged (`reports/port-gen-gl.md`). All ten packages are in.

- `@typegpu/gl` is a `Target`: four shared lowering passes under `wgsir/passes/` (a generic rewriter, entry-point IO, texture and sampler pairing, pointer removal; 681 lines together) and a GLSL printer on the shared flattening pass. No generator subclass. 189 tests pass, 14 files. None of the 13 files loaded at the start.
- Checked with a real GLSL ES 3.00 compiler (ANGLE in a headless Chromium). The old corpus: 223 compile, 30 fail. The new: 246 compile, 23 fail. Every shader that compiled before still does. Naga cannot check this (its GLSL front end rejects `#version 300 es`).
- A defect found by running a WGSL regression row through the GLSL target: an abstract array converted as a whole (`float b[2] = a;` over `int[2]`). Fixed.
- **What the plan had wrong:**
  - A copy-on-write pass must report its copies. The linker finds records by node identity and threw when a pass handed it copies.
  - Raw WGSL under GLSL must be parsed, so the parser is in the GL bundle: about 6.2 kB brotli. "The parser is optional" holds for WGSL only.
- **Size:** a GL app went from 77,370 to 97,388 B brotli on Rolldown. About half of the growth is the parser. The rest is a printer and passes replacing a subclass that reused the WGSL generator.
- **Time:** resolve to GLSL ties with the old path within noise. The lowering is 3.6 ms of a 5.3 ms flatten for 300 functions, in several walks. Fusing three of them would save about 1.6 ms and was not done.
- A JavaScript target started on a free slot, to test whether a second target reuses the first one's passes. WebAssembly is not planned in this run.

## Review C2: resources, raw code, the linker, std lowerings

Five defects, eight failing tests, merged (`reports/review-c2.md`). Three are regressions, one cosmetic, one inherited.

- **Two numberings of one module.** The linker numbers what is reachable. A standalone resolve numbers every reported effect. A layout used only by code that was folded away takes a group number and the pipeline throws. The same root cause was already on the seam list from `gen-expr`. The effect table of decision 6 says what to replay, and says nothing about an effect of code that does not end up in the module.
- **Reserving free names of raw code (decision 9) breaks snippets.** A raw snippet that spells a local of the calling function meant that local in the old generator. Now the local is renamed away from it and Naga rejects the output. The decision was written for raw functions and applied to raw expressions.
- Extensions are enabled from use while `std.extensionEnabled` still answers false in the same resolve.
- What held up: memo keys and effect replay, binding numbers in the linker, names, raw headers, the std lowerings. A linker fuzzer with injected failures made 454 requests and 1,367 Naga checks without a failure.
- The count against review C1 (5 against 48) is partly scope: functions and control flow carry JavaScript semantics, resources mostly do not. It is also the area the first run had reviewed five times, and whose findings were tests before the port started.

F2 takes the numbering (it had it already), a fourth fix task F4 (GPT) the rest.

## A JavaScript target, to test the shared passes

Merged (`reports/js-target.md`). `compileToJs` from a new opt-in entry `typegpu/cpu` turns a shader function into a JavaScript function that rounds like a shader.

- It runs the same passes as GLSL (raw lowering, entry-point IO, pointer removal) and the same flattening pass, with a 405-line printer and a 197-line runtime. 1,452 lines are shared with GLSL, 716 are specific to JavaScript. The first run's JavaScript flattener was 619 lines plus 686 lines of helpers of its own.
- What the passes had to give up to be shared: the entry-point pass no longer decides where an input or output lives. A target supplies a callback. The pointer pass needed no change.
- A helper now composes the identities that passes change and reports records under the original nodes. It replaced code that the GLSL target had written for itself one task earlier. The second target is what turned "a pass must report its copies" from a GLSL fix into shared code.
- Checked three ways on the same inputs: the original function called directly, the generated JavaScript, and `tgpu.simulate`. 1,504 of 1,504 library cases (SDF, color, noise) agree, and 1,000 of 1,000 random arithmetic cases. 46 Perlin cases differ from the simulation because the simulation multiplies by a double where a shader multiplies by an f32. The generated code is the one that is right.
- The default bundles and all 358 tree-shake cases are unchanged.
- Not done: textures, atomics, derivatives. No WebAssembly target in this run.

## Size and speed, attributed

Merged (`reports/size-speed.md`). All numbers are the task's, measured with the run's scripts on one machine, three-way against the last string generator and against v1.

**Size of the default resolve path, brotli.** String generator 75.9 kB (esbuild) and 46.2 kB (Rolldown). v1 82.5 and 51.8. v2 after two trims 85.8 and 56.0. So v2 costs +9.9 and +9.8 kB against the string generator and is 3.3 and 4.2 kB larger than v1.

- **"New capabilities behind their own entry points" held, and it was the wrong thing to watch.** Linker, validator, parser, raw lowering and the GLSL passes add 0 bytes to the default path. The cost is the default path's own design: a separate flattener and printer (5.5 kB) in place of inline printing, type rules for all of WGSL on nodes (+2.9 kB), a larger walk (+2.8 kB), the raw front end (+1.4 kB), the kind table (+1.1 kB), paid back in part by a smaller context (−2.3 kB).
- Against v1 the extra is the typing module (+2.7 kB: v1 still typed with the old schema conversion), the walk (+3.0 kB) and the raw front end (+2.1 kB), minus the context (−2.5 kB).
- Old-generator code is gone from the bundles (276 B left).
- The data-only entry shrank by 0.6 kB brotli. Half of it is still the typed-call path: a callable schema and a vector operator are closures over the generator's call function. "Std as data" made descriptors and wrapped each one in a closure. Making the schema hold the descriptor and the generator call it would remove about 7 kB brotli from a data-only import. Not done, it sits in files the fix tasks are changing.
- Two findings that are older than the IR and larger than any IR trim, for esbuild users only: `export * as default from './tgpu.ts'` makes esbuild keep about 100 kB minified (22.7 kB brotli) of root and pipeline code in a bundle that only resolves, and esbuild ignores `__NO_SIDE_EFFECTS__` across files. The second is fixed by 278 call-site pure annotations (−1.6 kB brotli on esbuild). The first needs a plugin change and is described only.
- `std.typeOf` alone doubled in a tree-shaken bundle: with no map from a type node back to its schema (decision 4), reflection imports every vector and matrix schema.
- Tree-shake app, 358 entries: median bundle 20% smaller, 82 entries larger.

**Speed.** Against the string generator a resolve of 255 functions is 43 to 49% faster on Node and 48 to 56% on Bun, particles 26 to 35% and 43 to 48%. Allocation per resolve falls from 26.3 to 15.8 MB. **Against v1 there is no gain**: level on the large module, v1 5 to 10 points faster on the small one.

- Generation is 72 to 78% of a resolve, discovery 7 to 10%, printing 9 to 11%, naming 1 to 2%. v1 spent half as much in flattening because it named during generation.
- **The first research question, end to end:** typing and conversion as a whole got 2.6 times faster. That is 2.9 of 17.1 ms saved per profiled resolve: 17% of the saving, about 8% of the old resolve time. Most of the speed comes from what both IR runs dropped: source mapping of snippets, searching names in the context, assembling strings.

What this says about the second order: it did not buy speed or size over the first. It bought the things the review counts measure, and a typing module that follows WGSL, which costs bytes.

## Fixes F4: the findings of review C2

Merged (`reports/fix-f4.md`). GPT, one task.

- R01: an identifier in a raw snippet is bound at each use, to the local or parameter of the function that uses it. R02: the error spells the texture type. R05: the shader and the vertex layout now take locations from one shared function.
- An extension query (`std.extensionEnabled`) and a later use that enables the extension can no longer disagree inside one resolve. A contradiction is an error.
- `describe()` gives the same answer on repeated reads, and a binding replayed from the memo is counted once.
- Suite failures 585 to 581, no new ones. `tsc` 3 errors, all in older tests.

What the task says about the design, in its own section:

- Decision 9 (fixed names and holes in raw code) described a raw function. It left out what a name means when raw code sits inside a TGSL function. Caching the fragment is what made the difference visible.
- The memo contract of decision 6 recorded what a piece of code requires. It had no place for what it requires to be absent ("this branch was generated with the extension off").
- A transaction protected the linker's writes. A description handed out earlier could still read state written by a later transaction.

## Fixes F3: the findings of review C1

Merged (`reports/fix-f3.md`). GPT, one task, 47 of 48 findings. F12 stays an expected failure: a pointer to a variable that is reassigned afterwards. The string generator had it too, and a fix needs separate storage lifetimes.

- The hoisting rule is now written down (`docs/ir-generation.md`) and implemented in one place (`Generator.after`, `ordered`, `inMemberOrder`, `withDestination`). A temporary goes into the same block right before the statement, or into the callee's prologue for a default argument. It never crosses a short circuit, a ternary arm, a loop test or a loop update. Where a required hoist would cross one, generation throws.
- Function isolation has a property test: four functions generated cold and in eight module orders must produce the same four nodes.
- A value copy is recorded on the value until a binding or a conversion consumes it. Rebuilding "was this a copy" from syntax lost branch results and called JavaScript getters twice.
- Suite: 577 failing at the task's start, 460 on its merged head. 33 new failures: 19 GL tests that the stricter validator of A2 rejects (GLSL globals have no group and binding), 8 that come from F1's number changes, 6 review C2 tests that F4 fixed in parallel.

Where the task says the design invited the defects:

- The list of statements being written belonged to the generator. The lexical scope belonged to the function. A callee could write into its caller.
- "May have side effects" answers who writes. Ordering also depends on who reads. Two implementations of member ordering disagreed about that.
- A node for a copy is often equal to the node for its source. The distinction has to travel with the value.

One hurdle worth keeping: the A2 validator walked a graph of 31 shared structs along every path, more than a billion of them, and two suite runs stalled. The validator now visits a shared struct once per walk.

## Fixes F1: numbers, conversions and std

Merged (`reports/fix-f1.md`). GPT, one task, all seven items.

- **Precision.** The typed call chose abstract argument types and, when a named constant stopped folding, made only the result concrete. WGSL picks the overload from the operands, so the printed expression computed at a different precision than the node said. Now the chosen argument types are materialized together with the result. The four docs examples that had changed in the eighth decimal: box-raytracing compares clean. The other three still differ in one expression each, because the task also materializes when **both** operands are named constants, where the old generator let WGSL compute in abstract precision. Hable's `e / f` moves from 0.06666667014 to 0.06666666269. That is a change against the old output and it is not accepted yet.
- The rule that was missing from the contract: overload resolution on the printed operands must give back the signature the generator chose. A type stored on a node cannot force the precision of a child expression.
- The equivalence tool got a `materialization` rule with negative controls (`1.0 / gamma`, 16777217, changed signedness and others stay different). 195 checks, all 10,753 mutations caught.
- `120000000000` as an i32 wraps with a warning at generation time, as before. The test helper `CAPTURE` was itself a typed call and changed what it observed.
- Diagnostics pass the original expression to the conversion and name structs and arrays again.
- Suite: 529 failing at the task's start, 448 on its merged head, 74 new by name, each explained in the task's `new-reasons.md` (41 are review tests added meanwhile, 19 the GL validator case above).

Both tasks merged the other fix branches while they ran, so their counts overlap. The count that matters is the one of the merged head, taken after F2 and the A2 integration land.

Merging F3 and F1 gave three conflicts in three files (`resolutionCtx.ts`, `generator.ts`, `expressions.ts`) and two type errors that no conflict marker showed (a field one side had removed, a call whose signature the other side had changed). Fixed by hand, `tsc` is back to the three old test errors.

## Fixes F2: functions, expressions, statements and bindings

Merged (`reports/fix-f2.md`). Opus, one task, all eleven items.

- Return rules: F08, F09, F10 and F48 of review C1 pass. Most "rejected returns" came from the old test helper, which replaced the returned value before the generator saw it. The helper now observes and no longer rewrites.
- **One reachability pass for numbering.** A binding, a layout or an immediate was an effect reported when the resource was generated, which is earlier than knowing whether its node survives folding. Numbers are now a function of the module: what the roots reach. Standalone resolve and the linker share the function. R03 and R04 pass.
- Names are back to what the old generator printed: `_arg_<i>` for a destructured parameter, and an entry point keeps the plain name because roots are named first.
- `ctx.expectedType` is one type node or none and is reset at function and declaration boundaries.
- `tsc` is clean for the first time since the contract.

Where the task says the design invited the defects:

- **Origins.** The contract made the origin a function of scope and node. An explicit copy changes the origin and disappears when the value is lowered. Every check that has to honour a copy (return, conditional, `d.ref`, `arrayOf`) missed it once.
- **Expected types** were an ambient field set and reset by hand, and nobody had written down where its scope ends.
- **When an effect counts.** The contract named the effects and not the moment. "Reported during generation" and "part of the module" are different sets.
- **Test helpers are part of the contract.** A helper that rewrites what it observes hid the return rules in both generators and changed the meaning of 171 corpus keys.
- **Names are behaviour.** Parameter hints and the naming order of roots are in snapshots and in users' debugging. The port treated them as the flattener's free choice.

## The first comparison of the whole corpus after the fixes

Captured at `259c471c8` (F1, F3, F4 in, F2 partly), compared against the baseline of the old generator: 2,502 of 3,298 baseline entries are identical or equivalent (1,213 identical, 891 equivalent, 398 through a canonical rule). 85 entries that Naga used to reject are valid now.

What is left, by cause:

- **Numbers, 33 entries, and it is the F1 fix.** It materialized every operand of a typed call. Docs shaders now print `self_1.position / f32(domain)` where the old output was `self_1.position / domain` with `const domain = 2.06;`, tonemapping prints `rgb * (f32(a) * rgb + f32(b))`, and three examples add two named constants in f32 where WGSL used to add them in abstract precision. A folded `1 / 3` is spelled after rounding to f32. The first fix made the node's type concrete and left the operands abstract. The second made everything concrete. The rule that was missing both times: the printed operands must select the overload the generator chose, and a conversion WGSL performs by itself is not spelled. Task F5 (GPT) has it.
  - My part: the F1 brief said "compute at the selected precision" and did not say that the old output is the reference for spelling.
  - One difference is probably right as it is: `SKY_AMBIENT * 1.1` folded on the CPU multiplied f32 components by a double, which is what the CPU implementation of the operator does, and a GPU multiplies in f32. F5 is asked to confirm.
- **103 entries where the old module had declarations nothing reached** (a helper whose only call was folded, a resource only inspected). The new module omits them.
- **About 40 where a bare `foo;` became `_ = foo;`.** The old statement is not valid WGSL.
- **GLSL: 119 changed, 158 missing, 74 with another role.** The tool compares GLSL byte for byte, so a new target changes everything. The missing ones are tests that stopped at the stricter validator before uploading a shader.
- **Three: 143 groups of records differ**, mostly parentheses and a local named `var` that the WGSL name rules used to rename. In 10 groups a record lost a dependency. That one needs a look.
- Binding numbers, a location, an entry name: F2's, fixed in the merge above.

A gate script and a ledger now define "accepted": every baseline entry is clean, or fixed, or listed under a class of decided change with one sentence a user would understand. Snapshots are updated per file after that.

Then merged F2 and the current state of the typing integration (its validator fix for GLSL globals was needed; the task is still running). Three more conflicts, in a validator function two tasks had both fixed and in two tests where two tasks had removed the same type errors in different ways. Suite at `0fdb71aa8`: 4,698 passed, 376 failed of 5,077, in 62 files. `tsc` clean.

## The typing integration (A2 into the ported generator)

Finished (`reports/fix-a2-integrated.md`); its head was already merged above. Opus, one task.

- The two-layer typing module and the iterative validator are the base. Schema calls go through `castConstructorSignature`. The report has a table "For branches merged later" with twelve old calls and their replacements.
- **The validator was run on every generated module of the suite for the first time**: 61 rejections. 47 of them were wrong validator rules, eight kinds, all fixed (GLSL globals have no binding, repeated directives, swizzle `=`, a pointer to a larger buffer passed for a smaller one, two blowups on shared structs and on a call with 3,000 arguments).
- 26 rejections are generator defects, 13 kinds. The largest is the one F5 is on, seen from the other side: a typed call gives a concrete type to an operation on abstract operands. The node says `f32`, WGSL says AbstractFloat. Eight docs examples are rejected for it.
  - The task tried the obvious fix (all-abstract results stay abstract) and reverted it: GLSL then printed `clamp(scalar, …)` without `float()`. GLSL has no abstract numbers, so that target has to materialize in its own pass. Passed on to F5.
- **The validator covers less than I assumed.** It runs in the test files that import the testing utility, 115 of 258. Two review findings "pass" because the validator throws in tests while production still builds the module.
- Naga rejects every assignment to a swizzle. WGSL allows `=` with distinct components. For that rule Naga is the wrong judge.
- Cost: +1.0 to +1.2 kB brotli on the resolve path and +1.4 kB on a data-only import, nearly all in `typing.ts`. The validator itself is in no production bundle.

To do after acceptance: turn the validator on for every test file through a setup file, and bring the rejections to zero.

## Fixes F5: numbers print as before

Merged (`reports/fix-f5.md`). GPT, one task.

- The rule, in `callTyped`: fold on the CPU first. In a call that cannot fold, a literal next to an abstract name gets its default type and that literal selects the precision. A concrete peer converts a name by itself. Two abstract names keep an abstract result. A cast is printed only where WGSL would pick another overload without it (`f32(a) / b` for a float division of integer names).
- How the old generator got the same output, found by reading it: a reference to a local constant had a concrete type internally and still printed the original initializer. So the peer literal was converted against it and the name stayed bare.
- GLSL has no abstract numbers. Its printer now makes an abstract builtin result concrete when it chooses the argument (`max(float(scalar), limit)`). The WGSL output does not pay for it.
- Of the 33 numeric differences, 27 compare clean. Clean entries of the whole corpus 2,502 to 2,535, none lost. Four numeric differences stay, each checked with Naga's constant evaluator:
  - clouds: an f32 vector times a scalar is folded in f32, as a GPU computes it. The old fold multiplied by a double.
  - a u32 multiplication example: `10f * 0.001f` folded in f32, one f32 step from the old `0.01f`.
  - an f16 sum rounds after each step.
  - `i32(-2147483648)` in place of `-2147483648i`, which is not a valid literal.
- Both tests of the typing integration pass and all eight docs examples it saw rejected build valid modules.
- Two docs examples (circles, lines-combinations) still differ in the order of two vertex builtins. That belongs to the acceptance of the docs examples.

What the contract should have said, in the task's words: the type at every node agrees with WGSL's overload resolution on the printed children; the old precision of every intermediate is kept; only the operands needed to select it are spelled; check again when a lowering splits a call or removes an operand; a target without abstract numbers chooses its own concrete representation.

This is the third version of one rule. The first was written from the design, the second from a defect, the third from the old output.

## Acceptance, area by area

Four tasks, one per area, each with the same brief (`reports/acceptance-brief.md`) and the same gate (`reports/acceptance-check.py`): every entry of the old generator's corpus is clean, or fixed, or in a ledger under a class of decided change. Snapshots are updated per file after that. A second size task and F5 ran beside them, so seven tasks shared one repository. Fixes that others needed went into commits marked `SHARED:`.

**Tests s to z, `internal`, `std`, `data`, `gen`** (`reports/acceptance-rest.md`, GPT). Failing tests in the area 115 to 1. The gate is clean except one row that is F5's decision.

- Two defects of the port, both behaviour the old generator had and the new one lost without a failing snapshot saying so: a named buffer view was taken for a temporary, so `for…of` over a view stopped resolving; and the checks on byte buffers (address space, explicit size) were gone.
- Two canonical rules with evidence: a pointer taken from a dereferenced pointer is that pointer (§8.14, 8.15), and an uninitialized private integer is zero (§7.3). 10,753 of 10,753 mutations still caught.
- 32 rows in nine classes of decided change. The ones a user notices: a function whose switch can fall through without returning is rejected at generation (Naga rejected all five old outputs), a write to several lanes of a vector reads its source once, an unrolled loop reads each scalar once per iteration.
- 98 snapshots in 20 files, one file per run, each diff read.

**GL, Three, the other packages and the docs examples** (`reports/acceptance-pkg.md`, GPT). No generator defect in this area. Package tests: 952 passed. Docs examples: 75 of 76, the one left is the clouds snapshot that waits for the numeric ledger.

- **The dependency a Three record lost was redundant.** Record 0 is a private bridge variable. `outer` reaches it through `H`, and Three installs includes before their consumers. New assertions check declaration and assignment order in both languages and both traversal orders.
- **GLSL is accepted by three checks, since bytes cannot match a new target**: it compiles in ANGLE wherever the old one compiled (387 of 387, and 14 that failed before compile now), the interface is the same (uniforms with fields, stage inputs and outputs, precision, qualifiers), and the tests pass with their assertions. 346 rows in one class.
- The "missing" GLSL entries were a counting effect. The old WebGL root resolved once per stage. The new one resolves both stages in one call. A probe that records the second stage found all 103.
- A canonical rule for the order of entry-point parameters, which WGSL identifies by builtin or location (§13.2, 13.3.1). It explains the "changed builtin" and "changed location" rows of four docs examples. Negative controls: swapped reads, a changed location, an ordinary function.
- **Decided changes a user can see:** automatic binding numbers follow generation order and can differ from before (the bind group still pairs each buffer with its index, checked by a probe on two examples), and Three's GLSL records use GLSL's reserved names, so a local named `var` is no longer renamed there.
- All 281 docs shader entries were read: 12 identical, 144 equivalent, 119 through a rule, 5 accepted, 1 numeric.

**Top-level tests a to r** (`reports/acceptance-top.md`, Opus). 106 failing tests to 0 of 1,319. The gate exits 0: 92 rows in nine classes, each row re-checked by a script that applies only the class's change to the old output and compares.

- One defect: the linker's error about two layouts on one index named them in reverse. The resource walk now follows source order.
- 57 of the 92 rows are `foo;` printed as `_ = foo;`. It stays a ledger class. The old statement is not valid WGSL and the canonical rules assume valid input on both sides.
- **Automatic group numbers changed and this is the entry for the changelog.** Layouts without `$idx` are numbered in the order the code uses them. The old generator numbered a called function's layouts before the operand to its left. A host that hard-coded an index reads the wrong buffer silently when two layouts have the same entries. `usedBindGroupLayouts` or `$idx` avoid it.
- **One row is a defect of the old linker that the corpus had recorded as truth.** A vertex function shared by two pipelines whose fragments need different locations was reused, so the second pipeline read varyings from the wrong locations. The new linker generates it once per location assignment.
- The task wrote a canonical rule for `&*p`, then found the same rule on another branch and reverted its own. The `SHARED:` convention worked on the second try.
- For a person to decide: three error messages now describe the generated code where they used to quote the JavaScript source (`d.ref(myConst)` for `d.ref(myConst.$)`, `sin` for `Math.sin`), and a comptime callback inside a linker request that later fails runs once where it used to run twice.

**`tests/tgsl`** (`reports/acceptance-tgsl.md`, Opus). 147 failing tests to 2, both numeric decisions of F5. 112 rows in ten classes.

- 92 rows are declarations the old module contained and nothing reached. The task checked per test that the declaration that disappeared is not what the test is about.
- **Error messages were the real work here.** Seven messages had become less specific than the old generator's, and a GPU callable's errors quoted the lowered argument where they used to quote the source. All restored: `d.ref(myConst.$)`, `d.ref(Math.sin)`, `d.i32(1)` and not `1i`. This also took back three messages the top-level task had accepted in their weaker form an hour earlier. Two tasks, two answers to "is a worse message acceptable". The brief said a less specific message is a defect. One task read it, one did not apply it.
- Comptime callees get their arguments as JavaScript values again. Nothing in the corpus showed that. A test of an error message did.
- Three tests compared old snippet objects. With `-u` they would have stored a dump of IR tuples as the expectation. They now compare readable facts.
- Cosmetic changes a user will see: log helpers have other names, the `// unrolled iteration` comments are gone, a `console.log` that does nothing leaves no comment line.

## The output is accepted

All four areas merged at `ef7f7214c`. Two assertions about a conversion error then failed: one area had updated them to the lowered spelling (`'&packet'`) while another restored the source spelling (`'d.ref(packet.$)'`), which is what the old generator printed. Fixed by hand. Then the four numeric decisions of F5 went into a ledger of their own and their four snapshot files were updated, one per command.

Final head of the acceptance, `ba707c886`:

- **Suite, including the docs examples: 5,161 passed, 0 failed, 2 skipped, 1 todo.** `tsc` clean.
- **Gate: exit 0.** Of the 3,298 entries of the old generator's corpus, 1,238 are identical, 900 equivalent, 416 equivalent under a named canonical rule, 744 accepted as decided changes in 37 classes, 0 unexplained. 301 entries are new tests.
  - 499 of the 744 are GLSL (WebGL and Three), where bytes cannot match a new target and acceptance is compile, interface and tests.
  - 100 are declarations nothing reached. 63 are `foo;` printed as `_ = foo;`.
  - 4 change a number in the last bit, all four toward what a GPU computes.
- **Naga:** no complete module of the baseline is newly rejected. 103 entries it rejected before are valid now. Entries it calls invalid: 154 before, 68 now, and the 7 new ones among them are test fixtures (an experimental buffer type Naga does not know, a helper that empties a function body, a raw snippet with a name left unbound on purpose).

What the acceptance step found that nothing before it had: a view taken for a temporary, byte-buffer checks that were gone, comptime arguments, seven weaker messages, a reversed error. All five are behaviour the old generator had and no snapshot of shader text pinned. The corpus compares shaders. It cannot see an error that got worse or a check that disappeared. The tests that caught these were the old suite's own assertions, read one by one because the brief said a failing test is not fixed by `-u`.

What it cost: four tasks in parallel and about as many messages back to me as the whole port. It is the step the first run did not have, and the first run shipped byte-identical output instead.

## The repository's own gates

"The suite is green" was the unit suite. The repository's `pnpm test` has more, and I ran them on the accepted head only now:

- `ENABLE_ATTEST=1` unit run: passes.
- `test:style`: 25 lint warnings against a limit of 0, in 15 files of the port.
- `test:types`: one error, in the equivalence tool, from two acceptance tasks extending the same function.
- `test:circular-deps`: 8 import cycles, all through the new generator (`tgsl/gen` against `core/function`, `core/resolve` and `tgsl/forOfUtils`).
- **`TEST_BUILT=1`: 284 tests fail against the built package**, in 20 files. Functions are "not resolvable" and names fall back to `<unnamed>`.

No task of the run was asked to run these. Every brief said `tsc`, the unit suite, and lint on touched files. The built run would have told us at the contract commit that something about the built package differs. A task has them now.

## The validator runs on every module

Merged (`reports/final-validator.md`, GPT). The type-checking validator is now a setup file of every test project. Before, 115 of 258 test files of the main package ran it, and no other package did.

- 395 test files, 2,864 generated modules, zero rejections at the end.
- It found one more defect, three times: a raw reference from the Three bridge lost its address space and access mode on the way into the IR. The generator keeps both now, and the validator tells a writable reference from a read-only one and from a value.
- F37 and F43 of review C1 pass with the validator switched off, so production does not depend on it. No validator string is in any production bundle. Size change at most +106 B brotli on the all-exports bundle, +33 and −1 B on the resolve path.
- Suite time did not grow (median of three runs 28.1 s before, 24.9 s after, inside the noise).

My run of the whole suite on the merged head `fc0f8f3c9`: 5,162 passed, 1 failed, 2 skipped, 1 todo. The failure is a timing assertion (`names 5,000 locals with the same hint in linear time` measures a ratio of two wall-clock times) that fails when 395 files run beside it. Alone it passed three times of three. A ratio of two single measurements is not a stable test. It gets a best-of-three after the gates task merges.

## Review D: the finished generator

Ten defects, twelve failing tests (`reports/review-d.md`, Opus). The review ran on the accepted head, after the fix wave and the acceptance. Its tests are on `ir-v2-review-d` and come in with the fixes.

- **Two valid programs that compute something else.** A `for…of` over `std.copy(arr.$)` writes into `arr` (the loop turns the box into a node before it looks at it, and the copy marker is gone). GLSL and JavaScript write `arr[2]` where `arr[0]` is right after an index pointer changes (the pass that removes pointers keeps a parameter node and makes it by-reference, and still calls it stable). WGSL is right in the second case.
- **Four invalid outputs.** `const a = -1; x + a` with a u32 `x` prints `x + a`, which no compiler accepts. That is F5's rule ("a named abstract value prints bare, WGSL converts by itself") without the condition WGSL attaches: the value has to fit. An atomic captured into a `let` by hoisting. A uniform pointer printed as `inout` in GLSL.
- **Two crashes** on programs the old generator resolved, both from hoisting: a member assignment with a reordered struct literal on the right, and a `d.ref` argument before one.
- **Two messages**: an f32 overflow at generation time throws from the printer with no trace, and a folded infinity converted to i32 becomes `0`.
- Against the old generator: five regressions (D01, D04, D05, D06, D07), one new wrong program where the old one gave an error (D08), one on targets that are new or were invalid before (D09), two the old generator had (D02, D10), one partly (D03).
- What held up: integer folding, the JavaScript target on 55 functions, hoisting into `else if`, `switch` and ternaries, copies, names, binding numbers, 42 of 42 GLSL programs of the corpus in ANGLE (39 on the old generator), and the ledger: samples of seven classes and a scan of bindings, locations and literals over all 744 rows.

What this says about the run:

- **D01 is the third time the typed-call choke point got numbers wrong**, each time by fixing the previous case. F1 computed everything at the selected type. F5 let WGSL convert what it converts anyway. Neither asked what WGSL does when the value does not fit. The rule was written from examples (33 rows of the corpus) and the corpus has no `const a = -1` next to a u32.
- **The acceptance could not have found any of the ten.** Every one needs a program that the old test suite does not contain. A corpus says the new generator agrees with the old on what was tested. A reviewer writes what was not.
- **A review after the fix wave still pays.** 81, 8, 48, 8 and now 12 failing tests from five reviews. The count per review does not fall toward zero. It follows what the reviewer is pointed at.
- One judgement call the reviewer did not file: passing a private scalar to a `d.ptrPrivate(d.i32)` parameter throws where the old generator printed `incr(&g)`. It goes on the list for a person.

Two fix tasks, by cause: numbers (D01 to D04, GPT) and places, copies and pointer lowering (D05 to D10, Opus). Both get a byte budget of 300 B brotli on the default path, the corpus gate, and the instruction to fix the cause as one rule. D02 and D10 are inherited and get fixed anyway, since each sits on the same line as a regression.

## The repository's gates are green

Merged (`reports/final-gates.md`, GPT). All five commands of `pnpm test` pass on the task's merged head: types across the workspace, lint with zero warnings and both format checks, the unit suite with attest (5,162 passed), the suite against the built packages (4,212 passed), no import cycles.

- **The 284 built-package failures were two copies of the library in one test.** The port's test helpers import private source modules by relative path, while the test imports the built package. Each copy allocates its own symbols and its own metadata maps, so a function marked by one was "not resolvable" to the other. In built mode the relative imports of the main package's tests now resolve to the compiled files. No test moved and none was excluded. No export was missing from the built package.
- **The import cycles needed four small modules**: binding visibility, a guard for generic functions, schema concretization, and copies (`tgsl/gen/copy.ts`). Removing one cycle exposed another (`construct → callArguments → construct` through `copyOf`).
- The one type error was a guard in the equivalence tool that produced `false` where the next line expected an optional array.
- Output is byte-identical over 3,903 records. The capture command of my brief was not repeatable: ten records use random names. The task seeded them. The size task found the same and seeded differently. A capture command that two tasks have to repair on their own belongs in the tool.

## Size, second pass

Merged (`reports/size-2.md`, Opus).

**Where the fix wave's bytes went** (minified, esbuild and Rolldown): the typing rules of A2 +4.4 and +4.1 kB, the generator walk +4.4 and +3.9 kB (mostly F3's hoisting and `for…of`), typed calls +0.8 kB, resources +0.5 kB, raw +0.4 kB. The acceptance tasks then added about 1 kB brotli more. No validator or test code is in a bundle.

**Two trims, output byte-identical at each step:**

- **Callable schemas, vector operators and comptime calls are descriptors that the generator runs.** A schema's call forwards to a method of the generator, and an operator names its signature family by a string. A data-only import no longer contains the typing module, the typed-call path or the constructors. It went from 17.6 to 11.3 kB brotli on esbuild and from 16.4 to 10.6 kB on Rolldown.
- `std.typeOf` reaches the public schema through the generator. A bundle that only uses `typeOf` went from 41.9 to 36.7 kB minified.

**The cost, and my decision.** The indirection adds about 200 B brotli to the resolve path, and 6 of the 358 tree-shake cases (the ones that contain the generator) grow by about 400 B each, while 311 shrink. My brief said resolve must not grow and no tree-shake case may grow. The task did it anyway and said so. I keep it: 6 kB off every import that only builds data, for 200 B on imports that already carry 90 kB.

**Final sizes, brotli, default resolve path**: 90.2 kB on esbuild and 59.9 kB on Rolldown. The string generator: 75.9 and 46.2. The first run: 82.5 and 51.8. So the second run costs **+14.3 and +13.7 kB against the string generator** and is 7.7 and 8.1 kB larger than the first run. A data-only import: 11.3 and 10.6 kB, against 16.1 and 15.0 on the string generator (−30%) and 16.6 and 15.7 on the first run.

The resolve number is the worst result of the run. It was +9.9 kB after the first size task. The fix wave, the typing integration and the acceptance added 4.4 kB, and no task had a budget. The task's last section is a table of budgets per task (300 B for a fix task, 800 B for the typing integration, 0 on data) and a 13-second check. The two review-D fix tasks have that budget.

One rule came out of it that is worth more than a budget: **a schema or a std function never imports from the generator or the typed-call path. It calls a method of the generator it is handed.** That is what keeps a data-only import free of type rules.

My checks on the head with both merged (`af4e04919`): the whole suite 5,163 passed, 0 failed, 2 skipped, 1 todo. `tsc` clean, lint and format clean, no import cycles. One merge conflict, an import line in `generator.ts` that both tasks had changed. The timing test now takes the fastest of three runs.

## Fixes D-numbers: D01 to D04

Merged (`reports/fix-d-numbers.md`, GPT). Until the places task lands, the branch has seven known failing tests: the review-D tests for D05 to D10, which came in with this merge.

- **D01.** Overload choice saw an abstract integer and a u32 and lost the sign of the named constant. A named operand is now tested against the unsigned peer first. One that does not fit takes part as i32, as in the old generator: `u32(i32(x) + a)`, `i32(x) > a`. Wrapping −1 first would have changed comparisons, `max` and remainder. A name that fits still prints bare.
- **D02.** A constant the destination cannot hold takes the literal's path, with the warning: a named −1 returned as u32 prints `4294967295u`. Both generators printed invalid WGSL here before.
- **D03 and D04.** The range of a value is checked during generation, before a parent expression consumes it. An overflow names the function, the value and the type. A folded infinity is the Finite Math error again.
- The value check knows literals and what the IR's integer evaluator can resolve. It is not a WGSL constant evaluator.
- 14 tests, Naga accepts the 10 modules they print. Corpus gate exit 0, no new ledger row. Against the head before the fix only three shader bodies change, all three from rejected to valid. +134 and +175 B brotli on the resolve path, inside the budget of 300.

The rule for the typed-call choke point, fourth version: **print a conversion only where WGSL's own rules on the printed operands would choose another overload, would fail, or would be asked to convert a value that does not fit.** The third clause is the one F5 did not have.

## Resolve time was lost in the fix wave, and nobody looked

While the last fix task ran I built the benchmark workloads for the current head, to have the tooling ready for the final numbers. Four builds interleaved in one Node process, twice, same picture:

| Build | Particles | Procedural, 255 functions | Allocated per procedural resolve |
| --- | --- | --- | --- |
| String generator | 0.287 ms | 11.28 ms | 26.4 MB |
| First run | 0.172 ms (−39%) | 6.82 ms (−39%) | 15.4 MB |
| Second run after the port, before the fixes | 0.193 ms (−32%) | 6.27 ms (−44%) | 15.8 MB |
| Second run today (`e8c1bee0d`) | 0.257 ms (−11%) | 7.42 ms (−33%) | 21.6 MB |

A third of the gain on a large module is gone and most of it on a small one. The profile points at two places: `reachableResources`, the walk over the finished roots that F2 added so that binding numbers follow what the module reaches (6.2% of a resolve, it was not there before), and the generator's own module (2.3% to 7.3%: the hoisting rule and since today a range check per expression result).

This is the size story again. The last time anyone measured resolve time was before the fix wave. Five fix tasks, four acceptance tasks and a validator task had "the suite passes" and "the corpus gate exits 0" as their checks. Each fix was right and each added a little work per expression or a walk per resolve. **A number that only the final report needs gets measured only for the final report.** The size task wrote a byte budget per task after the fact. Time needs the same, and the check is one command and one minute.

A task has it now (`ir-v2-speed-2`, GPT): attribute per commit, win it back with byte-identical output, target within 5% of the numbers before the fix wave.

## Speed, second pass

Merged (`reports/speed-2.md`, GPT). Output byte-identical over 3,916 records.

**Where the time went**, per commit group, on Node:

- Numbering bindings from what the roots reach (F2): +10% on the small module, +9% on the large one, +1.3 MB allocated.
- Visiting children in source order with an array per node, diagnostics built eagerly, and the rest of F2, F5 and the acceptance: +8% and +6%, +2.9 MB.
- Sequencing operands for the hoisting rule (F3): +2 MB allocated, a callback per operand. Time within noise.
- The numeric range check of today: within noise.

**What won it back**, five commits:

- The resource walk reuses one array and one callback and stops when it has found every resource that was reported. −9.7% on the large module, −3.6 MB.
- Diagnostic text is built only when an error is thrown. A constant's initializer is walked only once it qualifies.
- Probe transforms are a stack that ordinary reports do not touch. −11% on the small module.
- A function body from the plugin is decoded once at metadata normalization and not per specialization. −12% on the small module.

**Final, against the string generator** (median of three processes): Node −34% on particles and −41% on 255 functions. Bun −45% and −42%. Against the port before the fix wave: level on Node (−2% and +1%, the second between +1% and +6% depending on how runs are pooled), allocation 3% and 1% lower. On Bun the large module stays about 10% slower than before the fix wave. What is left is the price of two rules: the source expression recorded for errors inside callees (about 2.4% of a large resolve) and left-to-right evaluation when a later operand hoists (about 1%).

+117 and +111 B brotli on the resolve path.

The task's budget proposal: 0.5% time and 1% allocation per task is below the noise of one run, so measure three paired runs per task, flag repeatable changes above 1%, and check the cumulative number at every merge.

## Fixes D-places: D05 to D10

Merged (`reports/fix-d-places.md`, Opus). All ten findings of review D are fixed.

- **One capture rule** for operands that come before a hoist (D05, D06, D07), in `Generator.#capture` and in `docs/ir-generation.md`. A value nothing can change stays. A value that can be copied and is not written is copied into a `let`. Anything else stays a place and only its indices are captured: `a[f()] = e` becomes `let i = f(); … a[i] = e`. No address is ever saved in a `let`. The task's first version did save addresses, needed a special case for vector components, and was over the byte budget. The budget pushed it to the simpler rule.
- The same rule frees compound assignment (`t op= e` becomes `t = old op e` when the right side hoists) and `for` initializers, which the contract had rejected.
- **D08.** A `for…of` over a copy iterates a local of its own. The pattern "turn the box into a node, then check" existed once more: a copy passed to a pointer parameter printed `zeroFirst(&local)` and wrote into the original. Fixed with the same helper.
- **D09.** A by-reference parameter is not stable in the pass that removes pointers. GLSL prints `uint idx = i; i = 2u; arr[idx]…`.
- **D10.** A pointer into read-only memory is passed by value.
- 66 new tests. 46 fail on the head without the fix, 20 pin what already worked. Naga accepts 54 of 55 WGSL outputs (the other needs a pointer-parameter extension Naga lacks), ANGLE compiles 50 of 50 GLSL outputs. Corpus gate exit 0, no new ledger row. +264 and +282 B brotli on the resolve path, inside the budget. Resolve time unchanged.

Found and not fixed, outside the findings:

- `tgpu.simulate` evaluates the index of a compound assignment's target twice.
- Two GLSL lowerings print an operand twice (float `%=` and `textureLoad`), so an operand with a side effect would run twice.
- A hoist inside an array index is still rejected.

Both review-D fix tasks had the 300 B budget and both met it. One of them changed its design to meet it and got a better rule. That is one data point for budgets doing more than holding a number.

## The final head

`a2dc821ee`, everything merged. All checks below are my own runs on that commit.

- **`pnpm test`, all five commands: pass.** Type tests across the workspace. Lint with zero warnings and both format checks. The suite with type assertions: 5,250 passed, 1 expected failure, 2 skipped, 1 todo, 405 files. The suite against the built packages: 4,299 passed, 1 expected failure, 4 skipped, 1 todo, 348 files. No import cycles.
- **Corpus gate: exit 0.** 1,238 identical, 900 equivalent, 416 equivalent under a named rule, 744 accepted in 37 classes, 0 unexplained, 379 entries from new tests. The same four numbers as on the accepted head: the review fixes changed no baseline shader's verdict.
- **Naga:** rejected entries 563 on the baseline, 529 now. Invalid 154 to 69. No complete baseline module is newly rejected: the 11 entries rejected only now are linker records, which are fragments. 103 baseline entries are valid now that were not. Of the 8 invalid entries in new tests, 4 use an experimental buffer type Naga does not know, 2 leave a name unbound on purpose, 1 is a test helper that empties a body, and 1 passes a storage pointer to a function, which Naga does not support.
- **Size, brotli:** resolve 90,589 (esbuild) and 60,246 (Rolldown), data 11,271 and 10,590, all exports 101,810 and 97,837. Against the string generator: resolve +14,672 (+19%) and +14,073 (+30%), data −4,797 and −4,458 (−30%). Against the first run: resolve +8,076 and +8,443.
- **Time, median of three processes per engine, paired against the string generator:**

| Build | Node, particles | Node, procedural | Bun, particles | Bun, procedural | Allocated, procedural |
| --- | --- | --- | --- | --- | --- |
| String generator | 0.300 ms | 11.24 ms | 0.346 ms | 11.77 ms | 26.3 MB |
| First run | 0.178 (−38%) | 6.65 (−41%) | 0.157 (−55%) | 5.52 (−52%) | 15.3 MB |
| Second run before the fix wave | 0.191 (−37%) | 6.30 (−43%) | 0.184 (−46%) | 5.93 (−50%) | 15.9 MB |
| Second run, final | 0.206 (−31%) | 6.55 (−41%) | 0.180 (−47%) | 6.65 (−43%) | 16.0 MB |

  On Node the large module is back and the small one is 6 points short of where the port had it. On Bun the large module is 12% slower than before the fix wave. The first run is ahead on Bun on both workloads.

Not run: the browser test project, anything on a GPU, a visual comparison of the examples.

The report is `report.html` in this folder: the second run on top, the first run's report below it as Legacy.

The artifact "Implementing WGSIR" now has this report: the second run on top, the first run's text below it under "Legacy", byte for byte except heading levels and prefixed anchors. The live page was checked against my copy of the first report by hash before it was replaced.

## On `main` again

`main` moved 58 commits (`70edd1efe`) while the second run was being finished. The user asked for both branches on top of it, and asked what the removal of `tgpu.simulate` on `main` changes here.

- **`feat/ir-scaffold`** was rebased the ordinary way: three small conflicts (`data/atomic.ts` twice, `data/unstruct.ts`), and one new commit, because `main` now allows `atomic<vec2u>` and the scaffold's type node for atomics did not cover it. Suite 4,439 passed.
- **`ir-v2` cannot be rebased commit by commit.** It has 772 commits and 345 of them are merges of the tasks' branches. A trial merge of the rebased scaffold gave 47 conflicted files. Five files that `main` changed do not exist here any more (`wgslGenerator.ts`, `shaderGenerator.ts`, `conversion.ts`, `entryInputRouter.ts`, the GLSL generator), so those changes had to be written again for the IR generator. One task did the merge and the ports (`reports/rebase-main.md`, 17 commits after the merge commit).
- **What the branches are now.** `ir-v2-history` is the old history with the merge and the ports on top: the place to look for why a line is the way it is. `ir-v2` is the rebased scaffold plus one commit with the same tree. Nothing is lost and `ir-v2` reads as a branch on `main`.

What `main` brought that the generator had to learn: template literals in `console.log`, argument errors that name the culprit types, `atomicStoreMin`/`atomicStoreMax` on `atomic<vec2u>`, the whole entry input used as a value is an error, no struct name inference in raw WGSL headers, `main` reserved for the GLSL entry function, vertex input locations checked against the device limit. The ported feature that costs most is the argument messages (+272 B brotli with esbuild).

One port could not be literal. `main` says it removed struct name inference in raw headers, and it still binds a header type that spells the struct's own name. Removing every binding broke `main`'s own test. The IR front end binds by own name too.

### `tgpu.simulate` is gone

The expectation was that simulate had forced workarounds on the generator. It had not. No branch in `tgsl/gen/*`, `core/function/*` or `core/resolve/*` knew about simulation. What it cost was elsewhere:

- **A mode that carries state.** Execution modes were objects (`NormalState`, `CodegenState`, `SimulationState`) only because a simulation needed somewhere to keep its buffers and variables. With simulate gone the mode is the string `'normal' | 'codegen'`, the mode stack holds strings, and a `$` access asks one question: am I generating.
- **A second store in every resource.** Buffer usages and variables kept a CPU-side value per simulation. Now a resource has a behaviour during generation and a behaviour in plain JavaScript, and the second one mostly throws.
- **Tests.** Four test files used simulate as the reference the generated JavaScript had to agree with. They now compare with the direct call, and with pinned values where a function uses private variables, which a direct call cannot run.
- **It was not a reliable reference.** It wrote into a private variable's initial value, so one simulation leaked into the next in the same file. One recorded value was wrong because of that (11, the source gives 10). Together with the double evaluation of a compound target's index found in the review-D fix, that is two defects of the oracle found by the thing it was checking.
- **Bytes:** 192 B brotli off the Rolldown resolve entry from `main`'s removal, 97 B more from the modes becoming strings. 377 and 157 with esbuild. Lines in `src`: about −207 from `main`'s step, −37 net from ours.

What remains because a GPU function can still be called as plain JavaScript: the `'normal'` mode and the places that push it (comptime calls, accessors, schema calls), the plain-JavaScript getter of 15 resources, and the CPU implementations of std functions. None of the CPU implementations existed only for simulate: constant folding at generation time and direct calls reach all of them.

`compileToJs` (`typegpu/cpu`) is the nearest thing to a replacement. It runs one invocation of the generated JavaScript, which covers pure functions and functions with private variables. It cannot read a variable's state back after a call, it takes buffers by emitted name and not by the buffer object, and it has no workgroups. It also runs the generated code and not the source, so it cannot check the generator.

### Checks on the merged head

My own runs on `971f49a20`.

- **`pnpm test`, all five commands: pass.** Types, style, no import cycles. The suite with type assertions: 5,406 passed, 1 expected failure, 2 skipped, 1 todo, 415 files. The suite against the built packages: 4,483 passed, 1 expected failure, 4 skipped, 1 todo, 358 files.
- **Corpus gate: exit 0**, on the task's seeded capture, after 25 rows got ledger entries in six classes, each naming the `main` commit that caused it: 15 rows whose tests `main` moved, renamed or removed, 6 GLSL rows where a non-entry function called `main` now prints as `main_1`, 4 rows whose input `main` changed (noise, the vaporrave cache, one more enabled feature). 1,217 identical, 896 equivalent, 416 equivalent under a named rule, 769 accepted, 494 from new tests.
- **Naga** (the task's run): no entry that existed before has a different result.
- **Validator** (the task's run): 3,056 modules in 415 files, 0 rejections.
- **Size, brotli:** resolve 91,171 (esbuild) and 60,213 (Rolldown), was 90,589 and 60,246. Data 11,100 and 8,875, was 11,271 and 10,590: `main`'s removals and its work on pure annotations. `main` itself: resolve 73,957 and 43,333, data 15,647 and 13,375.
- **Time** (the task's run): about +2% in both orders, inside the noise of a busy machine.

Not run: the browser test project, anything on a GPU.

Hurdles of this step:

- `main`'s text merged cleanly into two files that are no longer on the code path (`std/atomic.ts`, `tgsl/generationHelpers.ts`). The merge commit alone does not build: 360 test files failed to load until the first two ports. A clean textual merge of a file whose callers were rewritten is the dangerous kind.
- My list of `main` commits that change generation missed four (the geometry package's new tests, two example changes, one noise change). The agent found them from failing snapshots.
- The geometry package's new test project came without the IR validator. "Every module is validated" held only for the projects that existed when it was set up. A new project has to opt in, and nothing fails when it does not.
- The timing tool favours whichever build is listed first by about 6%. A single order read as a 6 to 13% slowdown of the merge. Both orders give about +2%, inside the noise. Measured on a busy machine, so the size of the bias is not settled. Every earlier paired number in this journal listed the string generator first. If the bias is real, those comparisons understate the IR's gain. They do not overstate it.

## Smaller, and the bundle that says how far that is from enough

The user asked for a branch, `ir-v2-small`, where the resolve bundle shrinks below `main` by improving how generation works. Five tasks took one part of the system each, with byte-identical output as the rule (`reports/small-brief-*.md`, `reports/small-*.md`).

| Task | What changed | Resolve, Rolldown, brotli |
| --- | --- | ---: |
| Raw | Function shells supply their WGSL reader. Free tokens are bound directly. Templates and entry points no longer parse signatures. | −488 |
| Typing | Callable schemas check shapes without the constructor rules. The scalar conversion ranks are one matrix. | −841 |
| Print | A standalone resolve flattens into a state without layers. The kind table is twelve strings. | −408 |
| Walk | A feature carries its own generation (`tgpu.unroll`, `std.range`, `d.ref` calls, `tgpu.const`), reached through four hook symbols. Entry IO moved to `entry.ts`, passed in by the entry shells. | −2,473 |
| Graph | What a bundle imports at all: type guards without classes, one export per vector operation, matrix math by operand schema, the log generator made by the root, pure annotations. | −6,814 |

| Resolve entry | `main` `70edd1efe` | `ir-v2` | `ir-v2-small` `749a13e1a` |
| --- | ---: | ---: | ---: |
| Rolldown, minified | 176,221 | 214,692 | 163,620 |
| Rolldown, brotli | 43,333 | 60,213 | 48,540 |
| esbuild, brotli | 73,957 | 91,171 | 89,560 |

Checks on `749a13e1a`: all five `pnpm test` commands pass (5,406 tests, and 4,483 against the built packages). The seeded corpus capture is byte-identical to `ir-v2`'s. Resolve time is within noise of `ir-v2`, 36 to 50% under `main` on the two workloads, measured in both orders on a busy machine.

**The tree-shake suite** (`apps/treeshake-test`, 358 single-import bundles, Rolldown through tsdown) against `main`: 310 smaller, 19 equal, 29 larger. The sum of all cases fell from 12.55 MB to 6.20 MB and the median case from 33.8 kB to 11.8 kB. The 29 that grew are the ones that generate code:

| Case | `main` | `ir-v2-small` | Δ |
| --- | ---: | ---: | ---: |
| `tgpu.init` | 273,483 | 301,868 | +28,385 |
| `tgpu.unroll` | 2,482 | 26,242 | +23,760 |
| `tgpu.computeFn`, `vertexFn`, `fragmentFn` | about 48,600 | about 66,000 | +17,350 |
| `std.typeOf` | 23,993 | 34,644 | +10,651 |
| `tgpu.fn` | 49,433 | 55,231 | +5,798 |

### The resolve entry was the wrong yardstick

It resolves one function with no resource. Most of what the graph task saved there is resource code that the bundle stopped importing. An app imports it again. I added a typical app to the bench (`appsize.mjs`: a root, a render and a compute pipeline, a uniform, a mutable array, a texture with a sampler, three `'use gpu'` entry functions, bundled and not run):

| Typical app, Rolldown | `main` | `ir-v2-small` | Δ |
| --- | ---: | ---: | ---: |
| Minified | 277,201 | 306,010 | +28,809 |
| Brotli | 66,688 | 81,938 | +15,250 |
| Brotli with every message string cut out | 58,797 | 73,841 | +15,044 |

Per module, 114 kB arrived and 85 kB left. By job, minified: the walk +4 kB, the type rules and typed calls +8 kB, the printer, flattening, the IR's own tables and resource numbering +11 kB, the raw WGSL front end +8.5 kB.

Three things I checked before believing it:

- **It is not dead code.** The suite under V8 coverage executes 92% of the statements of `wgsir`, `tgsl`, `core/resolve`, `core/function`, `std` and `data`. What it never runs is CPU implementations of rarely used std functions and vertex format readers. In the generation code the leftovers are a handful of functions in `data/snippet.ts`, `data/ptr.ts` and `data/ref.ts`.
- **It is not two type systems.** I expected schema and type node round trips. Shell-less specializations, std signatures and conversions all work on type nodes already. `schemasEqual` is in the bundle for buffers and bound functions, which is its job.
- **It is not messages.** Both branches carry about 8 kB brotli of message text in the app bundle. The difference with all of it removed is the same 15 kB.

Two tools misled me on the way. Per-module bytes come from the unminified bundle, where Rolldown keeps unused pure constants that the minifier later drops, so `std/packing.js` looked 2.2 kB larger here than on `main` and the matrix classes looked present. Both are gone in the minified bundle on both branches. Per-module numbers of modules full of pure constants (`std/*`, `data/vector*`) are too high, and after scaling to the total everything else is slightly too low.

### What this means

The user's expectation is that an IR lets TypeGPU ship less code than a generator that writes strings. On this branch it ships more, in every bundle that generates a shader. The walk did not get smaller by handing text to a printer, because the walk's work was never text: it is types, conversions, origins and JavaScript semantics, and `main` writes its text with template strings that cost almost nothing. So the printer, the flattening pass and the node tables are an addition of about 20 kB minified, of which `main`'s context gives back 8.

The rest of the difference is behaviour this branch has and `main` does not: evaluation order, abstract numbers and literal range checks, places and references, scope tracking in raw WGSL, minimal parentheses with the template-list rule, reserved identifiers from raw text. Each was asked for by a review and each has tests. How many bytes each one costs was never measured. Two tasks are measuring that now, one behaviour at a time, by removing it and bundling the app (`reports/cost-brief-*.md`). The table is what the user needs to decide which of them stay in every bundle, which become optional, and which go.

## What each behaviour costs, and where the rest is

The user, after the numbers above: "I am sure that the WGSIR architecture can lead to a simplification and reduction of actual code that TypeGPU has and ships to the users, make it happen."

### The two price lists

Both studies came back (`reports/cost-front.md`, `reports/cost-back.md`, one patch per row in `reports/cost-patches/`). Each row removes one behaviour that this branch has and `main` lacks, bundles the app, and counts the tests that fail. 25 rows in the walk and the type rules, 28 in the raw reader, flattening, the printer, the context, resources and entry IO. Neither study committed anything.

The two stacks had never been measured together, so I applied both to one checkout. They apply cleanly on top of each other.

| Typical app, Rolldown production | minified | brotli | code tokens |
| --- | ---: | ---: | ---: |
| `main` `70edd1efe` | 277,201 | 66,688 | 110,200 |
| `ir-v2-small` `749a13e1a` | 306,010 | 81,938 | 133,426 |
| Front stack alone | 290,292 | 77,527 | |
| Back stack alone | 290,769 | 77,095 | |
| Both stacks | 274,579 | 72,455 | 117,735 |

So the behaviours cost 31.4 kB minified and 9.5 kB brotli, and the two halves add up almost exactly. Without them the IR pipeline is 2.6 kB minified smaller than `main`'s generator and 5.8 kB brotli larger.

The most expensive rows, app brotli: operand order 431, structural raw signatures 392, minimal parentheses 308, switch selectors and exits 301, operator and update checks 291, raw identifier reservation 288, header snippet expansion 287, reachable resources 286, integer expressions 266, constructor shapes 266, leading raw directives 259, type inference in text 251, printer diagnostics 245, overload error wording 228, signature struct binding 225, diagnostic type spelling 219.

### Smaller in bytes, larger compressed

That last line of the table needed an explanation: fewer bytes, more brotli. I split each minified bundle into tokens with the TypeScript scanner and measured what each class of token contributes to brotli (`density.mjs`).

| Both stacks against `main` | `main` | both stacks |
| --- | ---: | ---: |
| Property names, bytes | 48,852 | 39,196 |
| String literals, bytes | 63,771 | 57,633 |
| Mangled identifiers, count | 23,305 | 26,127 |
| Punctuation, count | 62,381 | 66,892 |
| Numbers, count | 2,740 | 3,865 |
| All tokens | 110,200 | 117,735 |

`main`'s bundle is longer because its strings and property names are longer, and those repeat, so they compress to little. This branch has 7% more tokens of logic at equal behaviour, and 21% more with its behaviours. Brotli follows logic. That makes the token count the honest measure of "actual code", and it says the pipeline at equal behaviour is still about 7,500 tokens over `main`.

Where those are, from the per-module table with both stacks applied (unminified bytes): `tgsl/gen` is 65.6 kB against 64.2 kB for `main`'s generator, conversion, swizzle and helper modules together, so the walk is even. Arrived: flattening and the printer 16.1 kB, type rules 11.1 kB, the kind table, node constructors, layout, tokenizer, entry IO and type nodes 10.4 kB, std lowering 2.9 kB. Left: the context 13.1 kB, data 3.3 kB, console.log 2.8 kB, std 2.0 kB, constants, variables, declarations and unroll 4.1 kB. The back half of the pipeline costs more than what it replaced. The front half is paid for.

### What I decided, and why

Three moves need no decision from the user, because none changes what a valid program generates.

1. **One thing where there are two.** Both studies list overlaps: three type spellers, three constant-expression walks, two ways to find the local a write lands on, resource reachability re-walking what discovery walked, byte layout computed on nodes and again on schemas, entry IO built as schemas and again as structured parameters. Operand order is the largest: today every place that builds a node with several operands asks the generator to keep the earlier ones stable. With an IR that is one pass.
2. **Checks behind `DEV`.** `main` has had this rule since before the IR: `invariant` drops its message in production, `drawState.ts` and `dataIO.ts` skip validation, and `shared/env.ts` says why. Most "stricter" rows only reject programs. A check that only rejects, and whose invalid program still fails loudly without it (a later error, or WGSL the browser refuses), can be a development check. Where the program would silently become a different valid shader, the check stays. Code that only words an error can go the same way.
3. **Cheaper implementations of the same behaviour.**

To verify the second move the suite has to run both ways. `NODE_ENV=production vitest run` makes `DEV` false. At `023dc4115` that gives 5,278 passed and 129 failed, all tests of warnings and development checks. The list is the baseline: after the work, a new production-mode failure has to be a test that expects an error that was moved, never a test that compares generated code.

Five tasks run on these rules, one per part, each with the price list of its part (`reports/lean-brief-*.md`): the walk, the type rules and typed calls, flattening with the printer and the IR's tables, the raw WGSL reader, and entry IO with resources, the context and the function shells. A sixth, started earlier, deletes what the old generator left unreferenced (`reports/sweep-brief.md`).

What I did not hand out: dropping behaviours. Rows marked "imitation" exist to reproduce `main`'s text (struct names assigned late, root name priority, local `const` and cast spelling, conservative `var` promotion: about 560 B brotli). Removing them changes generated text without making it wrong, and that is the user's call, like every "new" row.

### Hurdles

- I had treated the two studies' totals as possibly overlapping. They do not. I should have applied both stacks the day they arrived.
- The size rules I gave the first five tasks said "error messages are behaviour, a message may not get less specific". That closed off the one lever `main` itself uses. The rule now is that development-mode messages stay as they are.
- Brotli alone hid what was going on. Two bundles with the same brotli can differ by thousands of tokens of logic if one has longer strings, and the other way round.
- `main` moved again (13 commits, `15738c733`, nearly all `@typegpu/gl`). Not merged yet: the GLSL generator changes will conflict with this branch's GL target, and I did not want five tasks to start from a moving base.

## The lean tasks: what one round of "no decision needed" is worth

Six tasks ran, each in its own checkout, and all six are merged (`reports/lean-*.md`, `reports/sweep.md`).

| Task | What it did | App minified | App brotli | Source lines |
| --- | --- | ---: | ---: | ---: |
| Type rules | The diagnostic type formatter asks the printer. Binary operators and seventeen unary float functions share one definition. Overload wording in development only. | −4,153 | −643 | −334 |
| Printer | One definition of a module declaration instead of three, discovery as one function, one name allocator for both scopes, shared name tables. Printer error detail in development only. | −2,972 | −809 | −124 |
| Raw reader | The root's guarded compute pipeline called `tgpu.fn` internally and kept the WGSL signature reader in every app. It wraps its callback directly now. | −6,047 | −1,732 | +26 |
| Walk | Locals carry one fact instead of five. One constant-expression walk, one "shares memory" test. Suggestions, call-argument sources and checks WGSL repeats in development only. | −3,321 | −936 | −49 |
| Entry | One implementation for the three entry shells. The render pipeline reads automatic IO off the entry nodes it already resolved. Entry checks WGSL repeats in development only. | −3,033 | −672 | −72 |
| Sweep | Unreferenced leftovers of the old generator. | 0 | 0 | −221 |

Each task's numbers are against the same start, so they do not add exactly. Merged:

| | App minified | App brotli | App tokens | Resolve brotli | Source lines |
| --- | ---: | ---: | ---: | ---: | ---: |
| Start `023dc4115` | 306,010 | 81,938 | 133,426 | 48,540 | 44,761 |
| Merged | 286,273 | 77,072 | 125,817 | 46,261 | 44,031 |
| `main` `70edd1efe` | 277,201 | 66,688 | 110,200 | 43,333 | 36,456 |

Source lines here are counted with the TypeScript scanner (the sweep's `loc.mjs`), which gives higher totals than the count used earlier in this journal.

Checks on the merged head: the suite passes (5,406, one expected failure), types, style and circular dependencies are clean. The seeded corpus capture is byte-identical to the capture at the start, all 283 files. In production mode 244 tests fail: the 129 of the baseline and 115 new ones, which is the four tasks' lists together minus two that overlap. I went through the 115 by name and ran the one whose name does not say "error" (`tgslFn` "resolves a function with a pointer parameter"): all assert an error or its wording. Two of them (`renderPipeline` "throws when a vertex shell output has an integer without interpolation" and the fragment twin) no longer throw in production, and one switch test emits a duplicate selector. The tasks checked that Naga rejects what production then generates.

Three merge conflicts, all small: the printer and the raw reader had both shared the texture name tables, in different files (kept the printer's, derived the reader's lookup from it), the sweep and the printer in the naming object, the sweep and the walk in the facts flags.

### What the tasks found that I had wrong

- **Most checks cannot move behind `DEV`.** I expected about 3 kB brotli from that rule. The type-rules task kept every check that runs before a CPU fold, because a fold can consume the bad call before any browser sees it. The raw task kept every signature check, because the emitted function carries the shell's types and the written ones disappear, so Naga accepts the mismatch. What moved is mostly wording.
- **The raw reader was in every app because of TypeGPU's own code**, not because of the user's. That was the largest single saving and nobody had looked.
- **Byte layout cannot be shared** between nodes and schemas: a packed struct has another size than its shader struct.
- **Operand order as one pass was not tried.** The walk task argues that temporaries are named after their site (`operand`, `copy`, `target_1`) and a pass over finished nodes does not know the site, so a hint node would be needed and the naming rules would be written twice. I have not verified this. It remains the most expensive behaviour of both lists.

### Where that leaves the user's expectation

After one full round of merging duplicates, development-only wording and cheaper implementations, a typical app ships 9.1 kB minified and 10.4 kB brotli more than on `main`, and 14% more tokens of logic. The resolve entry is 23 kB minified smaller and 2.9 kB brotli larger.

Message text is 7.2 kB brotli of the app here and 7.9 kB on `main`. Without any of it on either side the difference is 11.0 kB. So short production messages alone would not close it either.

What is left is the behaviours. The two price lists put them at 9.5 kB brotli before this round, and this round took the wording and the WGSL-repeated checks out of that. The pipeline at equal behaviour was 5.8 kB brotli over `main` and is lower now by whatever the duplicate merges saved, which I have not re-measured (the stacks no longer apply to the merged head).

### Hurdles

- Six tasks at once put the machine at a load of 40 and more. Every task reported timing tests failing under load (`wgsirFlattenState` 5,000 names, the `probability` example, the lazy JIT probe) and passing alone. I saw the same once after the first merge.
- One task (`entry`) edited a file that belonged to another (`raw`) and reverted it in its last commit. The file boundaries held otherwise.
- One behaviour change came in with the walk: `({ length })` on an array parameter and `({ $ })` on a pointer parameter used to throw "Cannot destructure" and are accepted now. No test or corpus record uses them.
- The sweep removed `TEST` from `shared/env.ts`. `main` defines it and does not use it. It will come back as a conflict when `main` is merged.

## Below `main`, and what the number is made of

The instruction was to give up the four behaviours that only reproduce `main`'s exact text, and to keep going until the bundle is below `main`'s. Six tasks ran after that, one or two at a time, each in its own checkout (`reports/below-*.md`). All six are merged. The head is `0d3ad34b4`.

| Task | What it did | App minified | App brotli |
| --- | --- | ---: | ---: |
| Start (the lean round, merged) | | 286,273 | 77,072 |
| Imitation | Dropped late struct names, the root's name priority, `main`'s spelling of local constants and casts, and conservative `var` promotion. | 284,814 | 76,561 |
| Residue | Pipeline layout offsets, log decoding with one cursor, the guarded compute callback, vertex format tables, source excerpts in development only, the immediate variable class. | 267,248 | 72,482 |
| Heavier | Automatic struct returns built as an object literal, one child walk for the node table. | 265,897 | 72,274 |
| Residue, second round | Trace formatting inside the error constructor, overload tables as pure initializers, switch clauses built directly. | 264,174 | 71,871 |
| Runtime | Buffer reads and writes on one shared `DataView` at absolute offsets, one layout walk for loose and aligned schemas, matrices derived from their dimensions, shared texture schema construction. 62 runtime throw sites keep a short production message. | 240,262 | 67,701 |
| Residue, third round | 67 generator message sites keep a short identifying text in production. Suggestions, links and type dumps are in development. | 235,698 | 66,283 |
| `main` `70edd1efe` | | 277,201 | 66,688 |

Rolldown, production flag set, typical app. The app is 41,503 minified bytes and 405 brotli bytes under `main`. The resolve entry is 141,155 / 42,847 against 176,221 / 43,333, so 35,066 and 486 under.

### The whole matrix

Minified / brotli.

| | `main` | Branch | Branch with the message pass | `main` with the same pass |
| --- | ---: | ---: | ---: | ---: |
| App, Rolldown | 277,201 / 66,688 | 235,698 / 66,283 | 220,213 / 61,691 | 247,872 / 58,958 |
| App, esbuild | 316,184 / 75,459 | 276,552 / 79,016 | 256,772 / 73,078 | 283,285 / 67,122 |
| Resolve, Rolldown | 176,221 / 43,333 | 141,155 / 42,847 | 130,330 / 39,460 | 154,541 / 37,490 |
| Resolve, esbuild | 308,117 / 73,957 | 274,214 / 78,457 | 254,486 / 72,535 | 276,689 / 65,786 |
| Data, Rolldown | 52,607 / 13,375 | 23,180 / 6,598 | 22,047 / 6,253 | 48,742 / 12,321 |
| Data, esbuild | 60,350 / 15,647 | 29,198 / 8,383 | 28,016 / 8,039 | 56,470 / 14,457 |
| All exports, Rolldown | 335,887 / 77,502 | 320,206 / 88,168 | 293,597 / 80,500 | 297,800 / 68,144 |
| All exports, esbuild | 340,487 / 80,472 | 329,643 / 93,183 | 303,368 / 85,576 | 304,311 / 71,269 |

Every minified cell is under `main`. In brotli the app, the resolve entry and the data entry are under `main` on Rolldown. Esbuild and the whole library are over.

Esbuild is over for one reason. It cannot drop unused properties of the `tgpu` object, so anything that touches `tgpu` carries nearly the whole library (the resolve entry is 274 kB of the library's 330 kB). Its number is the whole library's number. And the whole library has more distinct logic here than on `main`: in the unminified bundle the type rules, the walk, the printer and the WGSL reader are about 120 kB larger than `main`'s generator, and `std`, `data`, logging and the shared code are about 70 kB smaller. Rolldown only keeps what a program uses, and a program uses a fraction of the rules.

### The repository's own measure

I had not run `apps/treeshake-test` on a merged head in this round until the end. It shows two things my harness does not (`reports/below-treeshake.md`).

With the production flag set, 315 of 358 cases are smaller than on `main`, 18 are equal and 25 are larger. The sum of all cases is 54% lower. `tgpu.resolve` alone is 123,418 against 171,592.

The 25 larger ones are a shell or a type imported with nothing else. `tgpu.fn` alone is 62,761 against 48,526, an entry shell 72 kB against 48 kB, `tgpu.unroll` 42,931 against 2,482. On `main` the generator is one module that `tgpu.resolve` brings. Here a feature imports the part of the generator that handles it. A shell that nothing resolves cannot produce a shader, and with `tgpu.resolve` beside it every one of these is 28 to 48 kB under `main`. I left the imports where they are, because moving them behind the resolution context puts the entry and unroll generators into every resolve.

The suite does not set the production flag for tsdown. In that column development-only code counts, and this round moved a lot of text there. It also counts the build step I added: `inlineDev` writes the `DEV` expression at every use, so that esbuild can fold it. Without the flag it stays, 225 times. `STATIC_allImports` is 356,883 against `main`'s 340,039 with the step and 342,065 without it. The step saves esbuild users 8,342 / 2,496 bytes of the app and costs nothing where the flag is set. A bundle without the flag throws in a browser (`process` is not defined), so I kept the step. Whoever reads the suite's tsdown column will see the opposite of what users get.

### What the 10.8 kB are made of

The app lost 10,789 brotli bytes in this round. By where they came from:

- **About 8.2 kB from the runtime and the data layer** (residue and runtime): buffer IO, pipeline layout, log decoding, vertex formats. None of it is the generator. `main` could take the same changes.
- **About 1.4 kB from shorter production messages in the generator** (third residue round), on top of the 62 runtime sites inside the runtime task.
- **About 1.1 kB from the generator itself** (imitation, heavier, second residue round).

So the claim that holds is narrow. The branch ships less than `main` for a typical app. The IR architecture is the reason for the minified number, for the data entry and for the tree-shake suite, where a program stops paying for rules it does not use. It is not the reason the app got under `main` in brotli. At equal treatment of messages and runtime the generator pipeline is still several kB of brotli heavier than `main`'s, and the whole library shows it: 88,168 against 77,502.

The heavier task looked for the next large item in the walk and found none. Its report says the walk is even with `main`'s in size, and that the operand-order pass would save under 100 B.

### Checks on the merged head

- Suite: 5,408 passed, one expected failure, two skipped, one todo, in 416 files.
- Type checks, style and circular dependencies: clean.
- Seeded corpus: byte-identical to the capture taken after the imitation merge, all 283 files. The imitation task changed generated text on purpose (about 17 snapshot files), so the baseline had to move once.
- Production mode: 4,938 passed, 471 failed. I compared names with the two lists: the 379 known and the 92 of the third residue round, none new and none gone. All assert an error, a warning or its wording.
- Sizes with the harness, which runs each bundle and compares the WGSL it produces.
- The tree-shake suite, 358 cases, tsdown and webpack, on both sides.
- Not rerun on the merged head: resolve timing. The third residue task measured +0.6% and +1.5% against the previous head on its own branch, which has the same source.

### What changes for users

- An entry function that shares its name with a helper or a binding gets the suffix (`main_1`). Code that passes `entryPoint` by hand is affected.
- A struct renamed with `$name` after its first resolve keeps the earlier name.
- Generated code has more `const` and `let` and more explicit `3i` and `f32(...)`.
- Production messages are short at 129 hand-picked sites. The full text is in development and tests.
- `DEV` is false when `NODE_ENV` is not set, as on `main`. A plain Node script gets the short messages.
- Buffer IO is a rewrite. Its task ran about 32,000 differential cases against the old code. Interpreted `uint8x4` writes are about 8% slower, the rest faster. It deserves a human read.

### What I had wrong, and hurdles

- I measured with my own harness for the whole round and ran the repository's suite last. The isolated-shell cases and the cost of `inlineDev` without the flag were news to me at the end.
- I chained a test run after a merge that had a conflict. 325 files failed on conflict markers. I resolve first now and test after.
- Briefs carried baseline numbers from an earlier head. Tasks had to rebuild the reference before they could compare.
- Two tasks at once made the `probability` example time out at 5 s again. It passes alone.
- Attribution on the unminified bundle overstates constants that the minifier inlines. Some items on my list were worth far less than it said.
- Task checkouts left entries in the `wip` list for branches that were never pushed. I removed them.
- `git checkout --ours` during a rebase of the message-pass branch dropped its build wiring. I added it back.

### For the maintainer to decide

1. **The message pass** (`ir-v2-small-prodmsg`, two commits). It empties every error message in production builds of the package. It is worth 4.6 kB brotli of the app here and 7.7 kB on `main`. It is independent of the IR.
2. **The hand-shortened production messages**, 62 in the runtime and 67 in the generator. Each can go back. The generator ones are 1.4 kB brotli together, and without them the app is about 1 kB over `main`.
3. **`inlineDev`**. Keep it for esbuild users, or drop it for the suite's tsdown column. Setting the production flag in the suite would make the column show what users get.
4. **Entry names.** Giving entries their name first again costs little if it covers entries only.
5. **The WGSL reader in apps that never pass WGSL text.** About 6.2 kB minified and 2.2 kB brotli, and it needs an API that separates the two kinds of function.
6. **Features an app cannot opt out of**: console logging, texture upload and mipmaps, timing queries, automatic IO. Each needs an opt-in to leave the bundle.
7. **Still open from before**: `({ length })` and `({ $ })` destructuring is accepted, `TEST` is gone from `shared/env.ts`, `main` has 13 newer commits that are not merged, and one pushed commit message contains a local scratch path.

## The same build steps on `main`

The user asked for the report page to be updated, with what can be done before a migration to the IR. Writing that list, I measured the one thing I had assumed: what `inlineDev` does to `main`. I had only measured the message pass there.

| `main` `70edd1efe`, minified / brotli | App, Rolldown | App, esbuild | Resolve, Rolldown | All exports, Rolldown |
| --- | ---: | ---: | ---: | ---: |
| As it is | 277,201 / 66,688 | 316,184 / 75,459 | 176,221 / 43,333 | 335,887 / 77,502 |
| `inlineDev` | 275,534 / 66,251 | 313,909 / 74,673 | 176,221 / 43,333 | 334,220 / 77,188 |
| Message pass | 247,872 / 58,958 | 283,285 / 67,122 | 154,541 / 37,490 | 297,800 / 68,144 |
| Both | 246,027 / 58,327 | 280,505 / 66,090 | 154,363 / 37,459 | 295,957 / 67,662 |

The step touches 18 modules on `main` and helps Rolldown there too, which it does not on the branch. So the 405 B of the previous section are against `main` as it is. With the step on both sides the app is a tie, 66,283 here and 66,251 on `main`. The resolve entry stays 486 B under. With both steps on both sides `main` is 3.4 kB brotli smaller for the app and 2.0 kB for the resolve entry.

I should have run every build step on both sides the day I added it. The page now has the matrix at equal treatment, and a section on what `main` can take without an IR: the two build steps (measured), the runtime and data layer changes and the import graph work (measured on the branch only), the first four steps of the plan with the measuring tools this round added, and the decisions about generated text that the port otherwise has to imitate.

## Errors and the user's source

The user read "what the IR drops: source mapping of snippets" on the report page and asked whether errors can no longer map back to the user's code in development. The phrase was mine and it was loose. It named a cost in a profile and read like a lost feature.

What the phrase stood for: the string generator writes an entry into a weak table for every snippet, pointing at the expression that produced it (`setSourceNode` in `tgsl/stringifySnippet.ts`). An error raised later reads it back to quote the code. That write was 8.7% of a profiled resolve (2.9 of 33.6 ms, `reports/size-speed.md`). The IR walk throws while it holds the syntax node, so it has no such table. Errors on the branch quote the code as before in development (`shared/diagnosticSource.ts`), and a production build shortens the quote to an identifier, a number or `...`.

Line and column are another matter, and here I found something I had not known. At the base of the branch, `main` `70edd1efe`, the position map of tinyest is decoded and thrown away (`const [body, _] = stripSourceMap(ast.body)`), and the branch does the same once per function. Neither side had positions. One day before the question, `main` got them: `1c90d773b` "Include sourcemap in errors". So the honest answer was: the code is quoted, positions are missing, and `main` has just gained them.

I ported that commit to see whether the IR is in the way. It is one commit on `ir-v2-small-sourcemap` (`cf3cd1c87`), not merged.

- `main` marks three error sites with `failResolution(reason, node, suggestions)`, and copies each function's position map into the context on every function resolve.
- In the port, `Generator.expression` and `Generator.statement` catch an error on the way out, look their node up in the function's position map and note the first hit in a table keyed by the error. `ResolutionError` reads that table when it wraps the cause. No error site changed. An error that leaves a called function without a position gets the position of the call.
- The position map stays on the normalized metadata. Nothing is copied on a resolve.

Results:

| Check | Result |
| --- | --- |
| `main`'s `sourceMaps.test.ts`, nine tests, unchanged | pass |
| Four errors `main` does not locate (missing directive, comparison inside a statement, argument conversion, error in a called function) | located, four new tests |
| Repository suite, positions recorded for the whole typegpu package | 5,421 passed, 1 expected failure, 2 skipped, 1 todo (417 files) |
| `test:types`, `test:style`, `test:circular-deps` | 0, 0, 0 |
| Resolve time, positions off, paired against the branch head (procedural, Node) | −2.9%, +3.2%, −3.1% in three runs, inside the noise |
| Resolve bundle, Rolldown, minified / brotli | 141,155 / 42,847 → 142,217 / 43,212 (+1,062 / +365) |
| App, Rolldown | 235,698 / 66,283 → 236,760 / 66,727 (+1,062 / +444) |
| The same feature on `main` (`15738c733` → `1c90d773b`), resolve | 176,247 / 43,363 → 176,938 / 43,633 (+691 / +270) |
| The same feature on `main`, app | 277,227 / 66,511 → 277,917 / 66,840 (+690 / +329) |
| Plugin positions on, on the branch | 7 to 16% more resolve time, 16.6 → 20.4 MB allocated per procedural resolve |

Not run on the port: the suite in production mode, the suite against the built package, the seeded corpus. The size harness ran its bundles and compared their WGSL.

The machine was noisy during the timing. One of three runs had a p90 twice its median, and the order of variants moved the medians by more than the difference I was looking for. I report the three paired medians and claim no difference, which is all they support. The cost of recording positions was not measured on `main`.

### Hurdles

- I started with a merge of all of `main`. It conflicts in 15 files. Six are in `@typegpu/gl`, whose string generator changed by about 320 lines in thirteen commits. That is a port of its own, so I aborted the merge and took the one commit.
- With positions on, the plugin writes an identifier as `[9, name]`. A test of mine that edits raw metadata by hand broke on the new shape.
- Every error now carries a position, and a position holds the absolute path of the checkout. 58 snapshots failed. On `main` only three errors show one, and its test utility turns positions off inside its own `it`. Tests that use Vitest's `it` needed a setup file.
- The first setup file imported `typegpu` at the top. That loaded the library before a test's `vi.mock` and broke the mock. The import is now inside `beforeEach`.
- Formatting the new test file moved lines, and the positions in two snapshots with them.

### For the maintainer to decide

- Whether to take the port into `ir-v2-small`.
- Whether a production build keeps positions. They exist only when the plugin records them. Gating the lookup on `DEV` would take part of the 1,062 B out of production bundles. I did not measure how much.
- `main` now has 15 commits that the branch lacks. The `@typegpu/gl` ones need the GLSL target updated by hand.
