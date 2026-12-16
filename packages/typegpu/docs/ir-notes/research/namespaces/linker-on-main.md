# Linker on main's string generator

> Agent report, as delivered. Built against the linker contract as it was before the review, see `../namespaces.md`.

Branch `linker-on-main-prototype`, based on `origin/main` at `c11cef31e`, head `7a91d2ef2`. Two local commits, not pushed.

## Verdict

- **Yes, with listed gaps.** `unstable_link` / `unstable_linker` ship on main with the same public API. All 26 contract tests pass, and only one line of them changed.
- It took about 200 lines in the generator: per-entry declaration capture, a journal for rollback, and linker-wide binding placeholders. There was no rework of the generator.
- Gaps: names are chosen while generating, not at commit (rule 2 differs in nested requests). Rollback is an undo log, not a discard. One re-entrancy case is not handled (a nested describe of an item the outer request is still generating).

## Rules

| # | Rule | Result | Evidence (test) | What made it hard on the string generator |
|---|---|---|---|---|
| 1 | `describe` idempotent, non-consuming; dependency-first items have a record | Holds | `link.test.ts`: "is idempotent…", "links each declaration once, with its direct dependencies", "exposes records with identity and direct dependencies" | A cache hit returns only the identifier. The text exists only at the first `addDeclaration`. Fix: each memo entry stores the declarations it added (`own`) and the entries it reached (`reached`, including cache hits). Records are made from those. |
| 2 | Named at first commit, name kept for the linker's life | Holds with a hack | `linkOnMain.test.ts`: "names while generating: an outer request that has not committed holds its names"; `link.test.ts`: "commits nothing when a describe fails" | `makeUniqueIdentifier` names at generation time. A name becomes final only when the request commits, and a failed request gives its names back. Observable difference: with a nested describe of a same-named function, main gives the outer request `same` and the nested one `same_1`. The reference does the opposite. I ran that test on an `ir-linker` checkout to confirm it. Committed names never change. |
| 3 | No emitted set; each record has its own text and direct deps | Holds | "produces one complete module per pipeline…", "gives complete outputs of a linker that grew over time" | Same as 1. Each record carries its text, so nothing depends on what was printed before. |
| 4 | A throwing describe commits nothing (names, records, numbers) | Holds with a hack | "commits nothing when a describe fails", "rejects a late conflicting pin before committing anything", `linkOnMain`: "gives back the binding numbers and names of a failed request" | Generation mutates the namespace (memo cache, taken names) as it goes. Fix: in link mode the context journals every memo insert (resolves and lazies) and every global name reservation. The linker undoes them on failure. Numbers are computed on copies and published only after the last throw point. Not rolled back: `shelllessRepo` entries (harmless, they are re-instantiated) and log IDs the failed request consumed (they leave gaps). |
| 5 | Re-entrant describe completes and commits first; a pasted name stays in the outer roots | Holds with a hack | "commits a nested describe first, and the outer one finds its names", "commits the numbers of a nested describe first", "keeps what a nested describe committed when the outer one fails", "includes a declaration whose name was asked for during generation", `linkOnMain`: "commits what an outer request generated when a nested one reaches it…" | The outer request has already generated and named entries (H, inner) that the nested request reaches from the cache, uncommitted. Fix: a commit takes over ("adopts") every uncommitted entry reachable from its roots, whoever generated it. The outer rollback skips adopted entries and their names. The pasted-name case reports an `explicitRootProbe` into the outer context, and main's probe replay carries it through cache hits. **Not handled:** a nested describe of an item that the outer is still in the middle of generating. It is not in the cache yet, so the inner context generates it again, and the recursion guard is per context. Not tested. |
| 6 | Linker owns `@group`/`@binding`: pins, then catch-all, then first-use; late conflicting pin throws pre-commit; enables in header; template literals reserved | Holds with a hack | V23, V24, "grows the catch-all group…", "rejects a late conflicting pin…", "rejects conflicting pins…", "describes an item that binds resources…", "numbers groups once for the whole link…", V26 "owns enables…", V28 "reserves identifiers a template declares literally" | Main bakes automatic binding numbers into the text as literals (`fixedBindings.length`, counted per context, so every resolve starts at 0). Layout groups use `#BIND_GROUP_LAYOUT_n#` with a per-context counter. Fix: in link mode, `allocateFixedEntry` returns `#LINK_BINDING_k#` and `allocateLayoutEntry` returns `#LINK_GROUP_k#`. Both are unique across the linker, so a nested request can adopt outer text. The commit substitutes them, together with `#CATCHALL#`. Layout use is now a probe (`layoutUseProbe`, link mode only), so first-use order survives cache hits. Enables were already outside declarations on main, so the header is just the options. Main has no `rawTokens`, so `literalDeclarations` uses a small regex tokenizer. |
| 6b | One immediate per output | Holds | "checks the single immediate for each output, not for the whole link" | `registerImmediate` throws per context. In link mode it instead tags the current entry frame, and the declaration gets the immediate. `output` checks the closure. |
| 7 | `output(roots)` complete for any subset; outputs agree | Holds (one hack) | "produces one complete module per pipeline…" (Naga), "matches a separate resolve…", "projects a render pipeline into one module per stage", "gives complete outputs…" | `entryPoints` has no IR attributes to read, so the stage comes from a regex `^@(vertex|fragment|compute)` on the record text. Layouts, catch-all and logs used by an output are read off its records' placeholders, for items and records alike. |
| (8) | Generation cache scoped to the linker | Holds | V27 "keeps the extensions it was created with…" | The linker owns its namespace. On main this test passes trivially, because `tgpu.resolve` always uses a fresh namespace (`resolveToIR` → `tgpu.resolve` was the one line changed). |

## What I added to the generator

`git diff --stat origin/main` (numstat, + / −):

| File | + | − | What |
|---|---|---|---|
| `src/resolutionCtx.ts` | 116 | 7 | `link` option; entry frames in `_getOrInstantiate` (own declarations, reached entries, cache hits recorded); journal of memo inserts (resolve and lazy) and global names; placeholder-returning `allocateLayoutEntry` / `allocateFixedEntry`; `captureLink()` (per-item entry and probe frame); `registerImmediate` tags the frame. All of it only when `link` is set. The default path gains a few `if (this.#link)` checks. |
| `src/core/resolve/linkCapture.ts` | 67 | 0 | Types (`CapturedDeclaration`, `LinkEntry`, `EntryFrame`, `LinkJournal`, `LinkHooks`), `layoutUseProbe`, `explicitRootProbe` |
| `src/core/resolve/link.ts` | 738 | 0 | The linker (after the formatter). It has the commit with adoption, numbering on copied tables, placeholder substitution, records and deps, outputs, catch-all cache, `literalDeclarations`, `link()`. It adds an option the reference doesn't have, `unstable_shaderGenerator: () => ShaderGenerator`, because a generator serves only one resolution on main. |
| `src/core/resolve/namespace.ts` | 8 | 1 | `link?: LinkEntry` on memo entries |
| `src/types.ts`, `src/tgsl/shaderGenerator.ts` | 3 | 2 | `binding: number \| string` |
| `src/core/resolve/tgpuResolve.ts` | 1 | 1 | export `tryFindRoot` |
| `src/indexNamedExports.ts` | 11 | 0 | `unstable_link`, `unstable_linker`, types |
| `tests/link.test.ts` | 844 | 0 | ported contract |
| `tests/linkOnMain.test.ts` | 216 | 0 | 6 main-specific cases |
| `typegpu-three/src/typegpu-node.ts` | 126 | 177 | port |
| `typegpu-three/tests/installation.test.ts` + snapshot | 445 | 0 | ported scenarios |

In the terms you asked about:
- **Per-declaration text capture:** yes, per memo entry.
- **Dependency tracking:** yes, as `reached` edges on memo entries. Entries with no declarations of their own (slots, lazies, accessors, pipelines) pass their exports through.
- **Name rollback:** yes, via the journal, skipping committed or adopted names.
- **Placeholders:** linker-wide group and binding placeholders, substituted at commit.

`namespace()` behaves as before. `linkOnMain`: "leaves tgpu.resolve with a shared namespace as it was" checks that, and every existing test still passes.

## What survives the move to the IR

- **Thrown away:** everything in `resolutionCtx.ts` for link mode (frames, journal, placeholders, the probe), all of `linkCapture.ts`, and from `link.ts` the commit with adoption, placeholder scanning and substitution, the regex `entryPointsOf` and the hand-written tokenizer. The IR derives these from nodes, and the names transaction replaces the journal. That's roughly 180 generator lines plus 300 of `link.ts`.
- **Stays as is:** the public types and API (`DeclarationRecord`, `LinkDescription`, `LinkOutput`, `TgpuLinker`, `TgpuLink`). From `link.ts`: the `describe`/`output`/`rootsOf`/`recordOf` shape, closure, catch-all caching, the immediate-per-output check, `link()`. All of `link.test.ts`, unchanged. The `@typegpu/three` port is the reference file with one options line changed. On the IR, `unstable_shaderGenerator` becomes `target`. The naming test in `linkOnMain.test.ts` flips, which I confirmed against the reference.

## Tests

- **`link.test.ts`:** 26 ported, **26 pass**, **1 line changed** (`tgpu['~unstable'].resolveToIR(...)` → `tgpu.resolve(...)`, since main has no `resolveToIR`). **0 dropped**. **0 snapshots regenerated**: every inline snapshot matched main's output as is, and Naga was on the PATH and ran in every `validateWgsl` call.
- **`linkOnMain.test.ts`:** 6 new tests, 6 pass. I initially had 3 expectations wrong (`shared` and `read` are reserved/enumerant WGSL words; main resolves `f32(x)` before stitching `first`) and fixed the tests, not the code.
- **Full suite** (`pnpm exec vitest run --project='!browser' --exclude '**/individual-example-tests/**'`): **289 files passed, 4388 tests passed, 2 skipped**, exit 0. The 2 skips are the existing `it.skip`s in `typegpu-gl/tests/uniforms.test.ts`. No existing expectation changed.
- **`tsc --noEmit`:** `packages/typegpu` exit 0. `packages/typegpu-three` (`tsc -p ./tsconfig.json --noEmit`) exit 0.

## Three port: done

`typegpu-node.ts` is the reference version: one `TSL.code(record.code, record.deps.map(include))` per record, no second resolve, no name search, no analyze namespace. The only change is `{ unstable_shaderGenerator: () => glOptions().unstable_shaderGenerator }` for WebGL.

Package tests: **53/53 pass**. That's the 24 existing ones plus `installation.test.ts`, the reference's 14 scenarios on WGSL and on GLSL, plus 1 GLSL helper case. Two expectations in the ported scenarios changed:
1. **GLSL "produces these builder strings" snapshot.** `struct S` and `float var_1;` swap order. Both still come before `H`, which uses them. This is the order of `H`'s deps on main: S is reached before the bridge variable. Valid GLSL either way. I edited the snapshot by hand.
2. **"declares a GLSL helper shared by two functions once".** Main's GLSL generator lowers a vector `select` to `mix(...)` and declares no helper. `match(...)` returned `null`, so the assertion became "at most one helper". The real checks, A and B declared once, are unchanged and pass.

## Reference review repros (extra data point, not committed)

While I worked, `ir-linker` moved to `476a9d50c` ("Reproduce linker, GLSL and Three projection and rollback failures"). That commit adds three `link.review.test.ts` files, 23 tests that reproduce known failures in the reference. I ran them on both:
- **Reference at `476a9d50c`:** 0/23 pass.
- **Main:** 7/23 pass. In `typegpu`, 6/17: immediate through a template, log metadata through a template, log IDs mixing items and records, bindings of a helper named by a nested request, compute entry with a raw WGSL body, same catch-all when an unrelated layout is added. In `typegpu-three`, 1/2: an enable hoisted from a declaration.

I did not look into why the other 16 fail on main. The 4 `typegpu-gl` ones call `unstable_linker({ target: glOptions().unstable_target })`, which doesn't exist on main, so they fail on the API before testing anything. I removed these files from the branch: they weren't in the brief, and they are repros, not the contract.

## Not verified

- Bundle size of the default path. The resolve path gains `if (this.#link)` branches and the `captureLink` / `#mergeFrame` methods. `link.ts` is a named export and should tree-shake, but I didn't measure.
- Browser tests, `individual-example-tests`, and a real Three renderer (only builder strings were checked, as in the reference).
- A nested describe of an item that the outer request is still generating. It is regenerated in the inner context, and a self-describing function would probably recurse forever.
- Lazy results: rollback removes the memoized lazy instances of a failed request even if a nested request adopted entries derived from them. A later resolve recomputes the lazy, which can give a second declaration of the same thing. No test.
- The linker's `config` option and the `names: 'random'` strategy beyond one test. `minify` is not supported by the linker (same as the reference).
- Log metadata of a failed describe stays in the shared `LogGenerator`. Its IDs are never reused, so I believe it's harmless, but it's untested.
- Performance compared to `tgpu.resolve`.
