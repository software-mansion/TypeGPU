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
