# Fixes for review A: printer, state and records, integration

Branch `ir-v2-fix-a1`, on `ir-v2-review-a` (`fba58439a`) merged into `252de3cbf`. Not pushed. Worktree `<worktree>`. Head hash in the final message.

**Result:** 20 of my 21 cases pass. I05 still fails. Its fix belongs in `meta.ts`, which I wasn't allowed to edit (see below). I changed one test, S01, and say why below. The flattener's own tests pass, and so do 15 new ones. The random modules now share subtrees between functions. Both 10,000-seed runs are clean through Naga and through a new record check.

## Cases, root causes and changes

Root causes are numbered R1 to R11. Several cases share one.

| Case | Root cause | What changed |
|---|---|---|
| P09 | **R1** Discovery kept one "already seen" set of local declarations for the whole flattening. A `let` or parameter shared by two functions was walked only for the first one. | `shared.ts`: the set is cleared for each declaration. A shared node now counts for every function that reaches it: its global references, enables and fixed names. The local names of the second function then avoid `rate`. |
| S06 | R1 | Same fix. The second function's `enables` contains `f16`. |
| P06 | **R2** The flattener had its own raw-text scanner. It tested UTF-16 halves, ended line comments only at LF, and looked for a hex prefix at the start of the whole snippet. | Scanner deleted. `rawIdentifiers` now uses `tokenize.ts`. String parts are joined with a space for each hole and lexed as one piece, so a comment around a hole is handled. An unclosed block comment throws. |
| P07 | R2 | Same. |
| P08 | R2 | Same. |
| P01 | **R3** The template-list check only looked at binary `<` in call arguments. It skipped template arguments and raw text. | `wgsl.ts`: an array count is printed as a template argument. Shifts, comparisons, `&&`, `||` and non-primary raw text get parentheses there. |
| P02 | R3 | Raw text that isn't obviously one primary expression counts as possibly leaving a `<` open. It gets parentheses in a list unless it is the last item. `@workgroup_size` uses the same list printer. |
| P03 | **R4** The `i32(-2147483648)` exception didn't check the type, so a negative f32 counted as primary inside a raw hole. | The exception is now for i32 only. A negative hole gets parentheses, `0.0-(-2147483648f)`. |
| P04 | **R5** Comment boundaries used only `\n`. | Comment nodes are split at every WGSL line break. |
| I03 | R5 | Raw expression text that ends in a line comment gets a line break after it. I check this by lexing `text + ';'`: the `;` is missing only if a comment swallowed it. It runs only when the text contains `//`. |
| P05 | **R6** Bare or `_ =` was decided by node kind, not by type. | Any expression statement of type `void` prints bare. |
| S01 | **R7** A layer committed without checking its parent. | `state.ts`: each state has a version that every change bumps. A layer commits only if its parent's version is the one it saw at `begin()`. The nested flattening commits first, so the outer one throws. **Test changed**, see below. |
| S02 | R7 | Committing into a committed parent throws. |
| S03 | **R8** `deps` came from the names the printer asked for. Anything not spelled was missing (`use`), and order followed printing (right before left). | `deps` is now discovery's edge list, in tuple order. After it come declarations that earlier flattenings named and that raw text spells. To find them, the state now records which declaration took each generated name (`ownerOf`). |
| S04 | R8 | Same. |
| S05 | R8 | Same. `[x, y]`. |
| S07 | **R9** The sorted run was spread into `splice`. | Copied back with a loop. |
| I01 | **R10** The printer had its own `typesEqual`. It compared intrinsic structs by identity, typing compares them by name. | The printer imports `typesEqual` from `typing.ts`. One comparator. |
| I02 | **R11** The printer spelled the declared type whenever it differed from the initializer's, even when WGSL can't spell it. | A `let` or `var` whose type can't be spelled is left to inference. WGSL gives it the concrete type of the initializer. Checking that this is the declared type is typing's job. `const` still throws. |
| I04 | **R12** Directives were only deduplicated by their text. | Setting a diagnostic rule to a second severity throws before commit. This holds within one module and across flattenings into one state. |
| I05 | `assertValidModule` recurses once per IR level. | **Not fixed**, because it is in `meta.ts`. See below. |

### S01: why I changed the test

The review said "serialize, isolate or reject reentry", but the test only checked that the combined output compiles. I chose to reject. Serializing can't return the nested result synchronously. Isolating would mean both layers seeing each other's uncommitted names. With rejection, the nested flattening commits `item` and the outer one throws. The test now checks three things: the outer call throws, the state then holds only `const item = 2i;`, and flattening `a` again gives `const item_1 = 1i;`, which Naga accepts.

I first wrote a lock: one open layer per state. I dropped it. An existing test abandons a layer without closing it, and a lock would block the state for good after such an abandoned layer (or after any throw that skipped cleanup). A version check needs no cleanup.

### I05: what `meta.ts` needs

`validate` calls itself once for each child. For a chain of calls the depth is about five frames per call (fn → block → statement → call → fn). At 10,000 calls that overflows the stack. The fix is an explicit work stack of `(value, path, inRawDecl)` frames, with children pushed in reverse so the first error stays the same. Paths should be built lazily, for example as a parent frame plus an index, so a valid module doesn't pay for path strings. If V01's cycle check lands (tracking active ancestors instead of every node seen), it needs an exit marker on the stack, the same way discovery does it in `shared.ts`. Whoever owns `meta.ts` should take this with V01.

### The four decisions

1. **P09.** Discovery is per declaration (R1). To test it, the random generator (`tests/internal/wgsir/random.ts`) now shares subtrees:
   - A pool of `let`s whose initializers only reference globals. They are built with no locals in scope and never from a compute-only global. Each function puts 0 to 2 of them at the start of its body, as the same node.
   - Half the time a function first declares a local with the name of a global that the shared `let` references, but another type. So a capture becomes a Naga type error.
   - Helpers reuse parameter nodes from earlier helpers.

   Of seeds 0 to 9,999, 3,603 modules share a `let` between functions (4,461 shared `let`s in total) and 713 share a parameter. A new oracle (`tests/internal/wgsir/records.ts`) checks every record against a separate walk of that declaration alone: `deps` and order, `f16` in `enables`. It also checks that no local or parameter of a function has the name of a global the function references, which catches a capture even when the types are equal. To check the test, I put the old shared set back. On the 200 in-repo seeds, the record check failed and Naga rejected 6 modules.
2. **One tokenizer.** The private scanner is deleted. Sizes measured alone: the old scanner is 927 B minified, 423 B brotli (esbuild). `tokenize` is 716 B and 428 B. Inside the flattener-only bundle the swap is about neutral: −211 B minified, +5 B brotli, plus a small wrapper. In the product, `tokenize` already ships on the resolve path (`rawSource`, `minify`), so the swap removes a duplicate of about 0.9 kB minified, 0.4 kB brotli.
3. **Transactions and records.** Rules written in `docs/ir.md` under "Records and what a linker can rely on" and "Transactions":
   - `deps` is every declaration the node reaches without passing through another declaration. That covers references, calls, struct types in any type position, attributes, array counts, override initializers, raw holes and `use`.
   - The list is in tuple order, without duplicates and never the declaration itself. Then come earlier generated names that raw text spells. Nothing else.
   - `use` is the only way to express a dependency that nothing spells. The generator must emit it for raw preludes.
   - The linker takes the closure over `deps`, orders it dependencies first with `deps` order breaking ties, and takes the union of `enables`.
   - A failed flattening commits nothing. A second flattening into a committed state prints and renames nothing that was committed before (existing tests).
4. **Template lists and comment boundaries.** Rules in `docs/ir.md` under "Lexical boundaries":
   - (a) An expression that leaves a `<` open gets parentheses in a comma list unless it's last. Open means a `<` comparison, `&&` or `||` with one on the right, or raw text that isn't obviously primary.
   - (b) Inside a template list, only primary, unary, multiplicative, additive and bitwise forms stay bare.
   - (c) A raw hole that isn't primary gets parentheses, so it can't fuse with the text around it.
   - (d) Comment nodes split at every WGSL line break.
   - (e) Raw expression text that ends in a line comment gets a line break after it.
   - (f) Raw text that ends inside a block comment throws.

## Bytes

Minified bytes, then brotli-11. Built the same way as the flattener report: the "before" files are `252de3cbf`'s flattener copied into the report folder. Scripts: `bench/size.mjs`, `bench/iso.mjs`, output in `bench/size.txt`.

| Part | esbuild 0.25.12 before → after | Rolldown 1.2.14 before → after |
|---|---|---|
| Shared pass (`shared.ts`, `state.ts`, walker, now `tokenize`) | 8,317 / 3,171 → 8,823 / 3,483 (+506 / +312) | 8,514 / 3,108 → 8,968 / 3,413 (+454 / +305) |
| WGSL printer alone (shared pass external) | 16,301 / 5,585 → 17,766 / 6,219 (+1,465 / +634) | 15,567 / 5,565 → 16,983 / 6,128 (+1,416 / +563) |
| Both | 24,503 / 8,436 → 25,762 / 8,988 (+1,259 / +552) | 24,014 / 8,332 → 25,188 / 8,921 (+1,174 / +589) |

- When the printer is measured alone, it pulls in its own copy of `tokenize` (for the line-comment check). In "Both" there is one copy.
- `typesEqual` from `typing.ts` is 759 / 365 B on its own. It replaces the printer's own, smaller copy.
- The rest of the growth: the version check and `ownerOf` in the state, the diagnostic conflict check and its message, the raw-name dependency loop, `TEMPLATE_ARGUMENT`, `LINE_BREAK` and error messages.

## Flatten time, 255-function module

`bench/perf.mjs`. Both versions are bundled with esbuild (not minified) and loaded into one process. Four variants run interleaved: before and after, each with the full printer and with a no-op printer ("shared"). 40 warm-up rounds, then 40 rounds of 5 flattens each, order shuffled and reversed every other round, a fresh state per flatten. Three processes per engine. Load average was 10.5 to 11.6 on 15 cores. Output is byte-identical before and after on this module (142,514 bytes). Median ms [p25–p75], from `bench/perf.txt`:

| Variant | Node 26.15.1 (3 runs) | Bun 1.4.5 (3 runs) |
|---|---|---|
| full, before | 1.92 [1.86–2.04], 2.02 [1.88–2.26], 2.14 [2.03–2.36] | 1.34 [1.21–1.68], 1.27 [1.16–1.69], 1.64 [1.30–2.01] |
| full, after | 1.91 [1.84–2.10], 2.05 [1.90–2.23], 2.18 [2.04–2.47] | 1.27 [1.18–1.68], 1.23 [1.14–1.64], 1.57 [1.26–2.04] |
| shared, before | 0.98 [0.95–1.03], 1.01 [0.96–1.09], 1.09 [1.03–1.27] | 0.53 [0.50–0.57], 0.53 [0.50–0.58], 0.62 [0.54–0.76] |
| shared, after | 0.99 [0.95–1.05], 1.03 [0.98–1.11], 1.08 [1.02–1.23] | 0.54 [0.51–0.59], 0.53 [0.49–0.58], 0.61 [0.54–0.78] |

No difference beyond noise. This module shares no locals between functions. A module that does now pays one walk of the shared node per function that reaches it, which is the price of the correct answer.

## Checks run

| Check | Result |
|---|---|
| The three review files I own (21 tests) | 20 pass, I05 fails (`meta.ts`) |
| Flattener tests `wgsirFlatten*.test.ts` | 92 passed (77 before). 15 new: lexical boundaries, every dependency position, shared nodes, reentry, stale commits, raw-name deps, diagnostic conflicts, record oracle on 200 seeds |
| Full unit suite, `timeout 900 pnpm exec vitest run --project='!browser' --exclude '**/individual-example-tests/**'` | 4,689 passed, 61 failed: the 30 T and 30 V review cases (other agent's) plus I05. Log in `unit.log`. |
| Random modules, `tools/fuzz.ts`: validate, flatten, record oracle, Naga 30.0.1 | Seeds 0–9,999: 10,000 printed, 0 threw, 0 record failures, 0 Naga failures, 22.7 MB. Seeds 100,000–109,999: same, 22.3 MB. `fuzz.log` |
| `tsc --noEmit -p packages/typegpu` | 0 errors |
| `oxlint --type-aware --max-warnings=0` on `src/wgsir`, `tests/internal` | 0 warnings |
| `oxfmt --check` on changed files, `git diff --check` | clean |
| 255-function module, output before vs after | byte-identical |

**Not checked:**
- The whole-repo `pnpm run test:style` (I linted the two directories I changed).
- Browser tests, GPU, Tint.
- A GLSL target.
- Anything through `tgpu.resolve`, since nothing uses the flattener there yet.
- Whether typing agrees that a concretized intrinsic `let` (I02) has its declared type. That depends on T19.

## Hurdles

- **zsh again.** My first fuzz loop passed `"0 5000"` as one argument, so every run did 200 seeds and printed nothing. I noticed it from the counts and reran with separate arguments.
- **Hidden output.** vitest's config swallows `console.log` in tests, so I probed by throwing.
- **A bug in my own oracle.** It first counted a statement-level `const_assert` as a global. That was my mistake, not the flattener's.
- **Order of `deps`.** "First reference" turned out to be ambiguous. Tuple order puts a function's attributes after its body, while printing puts them first. I kept tuple order because it is what `forEachChild` gives and what discovery already used, and documented it.
- **Lock dropped.** The lock design for S01 broke an existing test that abandons a layer. Switching to a version check removed the need for any cleanup.

## Where the brief or the plan was wrong

- **The split by file conflicts with the split by section.** I05 sits in "Integration", but its only fix is in `meta.ts`, which was given to the other agent. "Every review-a test in the three sections passes" can't be met without editing a file I may not touch.
- **The S01 test asserted the wrong thing.** The review itself allowed rejection, but its test required success. With rejection as the rule, the test had to change.
- **"One tokenizer" isn't a size win for the flattener alone.** It's neutral in a flattener-only bundle. It saves bytes only in the product, where the tokenizer already ships.
- **"Records contain every edge and nothing else" can't be fully exact for raw text.** Raw text is scanned conservatively, so a raw local spelled like an earlier generated global adds that global to `deps`. This only causes over-emission, never a missing edge. I documented it rather than parsing raw text.
- **I02 isn't a printer-only fix.** The printer can trust inference, but it can't check that inference gives the declared type until typing concretizes intrinsic results (T19).
