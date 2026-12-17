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
