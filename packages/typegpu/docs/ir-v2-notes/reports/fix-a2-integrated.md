# a2-integrated: strict typing and the validator on ir-v2

Branch `ir-v2-a2-integrated`, head `2496072e6`. It contains `ir-v2` up to `0e86cc438` (gen-expr, gen-gl, packages, review C1/C2, the JS target, size and speed, fixes F4) and `ir-v2-fix-a2` (`43c9fbce8`). Nothing was pushed.

Commits on top of `ir-v2`:

- `f8e5207c3` Merge `ir-v2-fix-a2`. The conflicts were in `typing.ts`, `meta.ts` and `wgsirTyping.test.ts`.
- `8d78b43c3` Route callable schemas through `castConstructorSignature`, accept buffer pointer arguments, and accept use and attribute raw holes.
- `24e126020` and `2496072e6` Merges of `ir-v2` as it moved. The last one had a one-hunk conflict in `resolutionCtx.ts`: `disabledExtensions` plus the hook's `languageKey`.
- `0df0d38c1` Validator rule fixes, recursion fixes, unit tests, and failing tests for the expressions owner.

## What was built

### Merge resolution

- **`typing.ts`**: fix-a2's two-layer design is the base. Kept from `ir-v2`:
  - the atomic case in `typesEqual`;
  - `matchesAccessor`, in the TypeGPU layer;
  - `defaultAccess` and `addressOf`, in Pointers;
  - `commonType` and `commonBasis`, in the WGSL layer, built on fix-a2's `findBest`.

  `ir-v2`'s second intrinsic `concretize` branch was dropped; fix-a2's shared-node version covers it. `legacyTagCompatible` stays removed.
- **`meta.ts`**: fix-a2's validator is the base. The `bufferKind` count case was dropped, because a buffer size is now a `'v'` slot (a number or an expression), which the walker handles.
- **New in `typing.ts`, WGSL layer**:
  - `argumentConversion(src, dest)`: the automatic conversions, plus WGSL's buffer_view call-argument rule. `ptr<AS, buffer<N1>, AM>` passes for `ptr<AS, buffer<N2>, AM>` at rank 1 when N2 < N1 or N2 is runtime-sized.
  - `isConstructible` keeps a visited set, so shared struct DAGs are linear.
- **Generator call sites**: `createCallableSchema` now calls `castConstructorSignature`, because a schema call is a TypeGPU cast. Every other generator site already called the TypeGPU layer (`conversion(..., true)`, `convertTo`, `unify`, the std families). The parser and the validator call the WGSL layer.

### Validator fixes

Each fix below changes a rule that was wrong for WGSL, or wrong for IR that the printer handles:

| Rule | Fix | Source |
|---|---|---|
| GLSL globals need one `@group` and one `@binding` (31 events) | The hook now receives `languageKey`, and `assertValidModule(module, languageKey = 'wgsl')` requires bindings only for WGSL. Other targets allow at most one of each. | The GLSL printer drops them; the GL root assigns locations. |
| Duplicate directive (5) | Removed; the diagnostic-conflict check stays. | WGSL §4: a redundant enable is not an error; diagnostic filters that don't conflict may repeat. Naga 30 accepts both. |
| Any swizzle assignment (5 tests) | Swizzle `=` with distinct components is accepted. Compound assignment and repeated components are rejected. | WGSL §9.2.2, `swizzle_assignment`. |
| Raw holes other than declarations (2) | `use` and attribute nodes are accepted in raw parts. | `flatten/wgsl.ts:470-473` prints them. |
| Buffer pointer arguments (2) | Call arguments are checked with `argumentConversion`. | WGSL buffer_view argument conversion. |
| f16 bound | `<= 65504`, which matches the parser (`parse/tokens.ts`, "an oversized half 65505"). f32 is `<= 3.4028234663852886e38`. | WGSL §15.7.3: values above MAX may round to infinity, so they aren't portable. |
| Struct walk exponential on shared DAGs (1; depth 18 took 39 ms) | `holds()` and `isConstructible` don't re-enter a struct they've seen. Depth 18 now takes 0.2 ms. | |
| `max(...)` with 3,000 arguments overflowed the stack (1) | The builtin first-argument chain is walked iteratively. | review-a I05 |

## Rejections of generated modules: the list

The logging run swapped the hook for a non-throwing logger and turned it on in every test file through a setup file, so files that don't import the testing utility were also checked.

- **First run**, before the rule fixes: 61 events, 47 distinct (`rejections-first-run.tsv`).
- **Final run**, on the committed rules: **26 events, 24 distinct** (`rejections-final.tsv`).
- **Corpus run**, which includes the example tests that the unit suite excludes: 8 more example tests are rejected.

**Wrong validator rule: 8 kinds, 47 events, all fixed** (table above).

**Generator defects: 13 kinds, 26 events in unit tests, plus 8 example tests.** None of them is a validator problem. Each is listed with its owner:

| # | Defect | Owner | Events | Tests that show it |
|---|---|---|---|---|
| 1 | A typed call (`callTyped`) gives a concrete type to an operation on abstract operands (`a \| 2` with `const a = 1`, `~5`, `c * b` on abstract consts). The node says `i32`/`f32`; WGSL gives AbstractInt/AbstractFloat. | expressions | 10, plus 8 examples | **`tests/a2-integrated.expressions.test.ts`** (2 new failing tests). Also `glslGenerator %`, `minification \|`, `switch` (nested), `capturedSnippets` ×2, `resolve` (nested folded helper), `sideEffects` (unary). Examples: tonemapping (`hableCurve`), box-raytracing, jelly-slider, jelly-switch, jelly-knob-lifecycle (`rayMarch`), cubemap-reflection (`computeFn`), game-of-life (one of its 5 modules), lines-combinations. |
| 2 | `return voidCall()` in a void function | statements | 4 | review C1 F08; `sideEffects` texture writes ×2; `bufferView` "passes buffers only to … smaller size" |
| 3 | `++` on f32 | statements | 2 | review C1 F15; `ref.test` ephemeral local |
| 4 | Swizzle compound assignment (`v.xy += 1`, `v['xy'] += 1`) | statements | 2 | review C1 F16; `swizzleAssignment` ×2 |
| 5 | Default-initializer temporary out of scope (`'a'`) | functions | 2 | review C1 F01 |
| 6 | Hoisted `for` condition reads the index out of scope (`'i'`) | statements | 1 | review C1 F05 |
| 7 | A void call used as a value | functions | 1 | review C1 F41 |
| 8 | `&` of a non-place | expressions | 1 | review C1 F13 |
| 9 | `vec2.z` | expressions | 1 | review C1 F43 |
| 10 | Struct constructor arity | functions | 1 | review C1 F33 |
| 11 | Workgroup size 0 | functions | 1 | review C1 F37 |
| 12 | NaN literal from `std.div(0, 0)` | expressions | 1 | `wgslGenerator` "NaN or Infinity" (failed on `ir-v2` too) |

The review C1 tests already existed as failing tests, so only defect 1 got new ones. I tried fixing defect 1 in `callArguments.ts` by keeping all-abstract results abstract. It fixed 3 tests, but it printed `clamp(scalar, …)` without `float()` in GLSL ES (invalid) and changed `let b = (a + 1i)` to `let b = a + 1`. I reverted it. The fix belongs to whoever owns expressions, together with the GLSL printer.

No rejection came from raw WGSL or from unresolved external types.

## Checks

| Check | Result |
|---|---|
| `tsc --noEmit -p packages/typegpu` | 0 errors, down from 3. The 3 `.origin` reads in `switch.test.ts` and `shellless.test.ts` now use `originOf`. |
| Unit suite on `ir-v2` `0e86cc438` | 5,033 tests, 581 failing (`failing-ir-v2.txt`) |
| Unit suite on the branch `2496072e6` | 5,042 tests, 532 failing (`failing-branch.txt`) |
| Newly failing, compared by name | **8** (`newly-failing.txt`). 2 are the intended a2-integrated tests. The other 6 are defects 1, 2 and 3 above, which the validator now catches in hooked files: `glslGenerator %` (1), `capturedSnippets` snippet extraction (1), `resolve` nested folded helper (1), `sideEffects` unary (1), `sideEffects` texture writes (2), `ref.test` ephemeral (3). |
| Newly passing | **57** (`newly-passing.txt`): review-a typing 26, validation 28, integration I05, review C1 F37 and F43. |
| review-a T01–T30, V01–V30, integration | All pass. No review-a test is in the failing list. |
| New unit tests | `wgsirMeta.test.ts`: GLSL without bindings, raw use and attribute holes, swizzle `=` versus `+=` and `xx`, buffer pointer argument. `wgsirTyping.test.ts`: `argumentConversion`. All pass. |
| `test:style` | 2 warnings in my code (unnecessary casts in `typing.ts`), fixed. The 20 warnings and 1 format issue that remain are in files this branch doesn't touch and come from `ir-v2`. |
| Shader corpus, `ir-v2` against the branch | 3,364 identical and 0 changed spellings. 47 missing: each one is a module the validator now rejects (the defects above). The 10 "added" are tests that use random names. The 11 record errors are files with the same bytes on both sides (JS target and three); they are limits of the comparison tool. |
| Naga | Not needed: stricter typing changed no printed shader. Checked earlier: Naga 30 accepts `65505h`, `3.4028235e38f`, repeated enables and diagnostics, and rejects every swizzle assignment. |

## Bundle size (minified bytes, `bundle-size.mjs`)

`results/bundle-a2-integrated-base.json` (`ir-v2` `0e86cc438`) against `results/bundle-a2-integrated.json` (`2496072e6`):

| Bundler | Entry | Before | After | Δ bytes | Δ brotli |
|---|---|---|---|---|---|
| esbuild | resolve | 320,430 | 324,890 | +4,460 | +1,205 |
| esbuild | data | 57,371 | 62,703 | +5,332 | +1,358 |
| esbuild | all | 365,948 | 370,406 | +4,458 | +971 |
| rolldown | resolve | 199,959 | 204,350 | +4,391 | +989 |
| rolldown | data | 55,044 | 60,390 | +5,346 | +1,374 |
| rolldown | all | 360,848 | 365,257 | +4,409 | +1,060 |

The esbuild metafile breaks this down per module. Almost all of the change is `wgsir/typing.js`: +4,446 in resolve (9,704 → 14,150) and +5,331 in data (6,861 → 12,192). `meta.js` in resolve is 132 bytes smaller; the LAYOUT table ships there, the validator doesn't.

- **Stricter typing costs about 4.4 kB minified (about 1 kB brotli) on the resolve path.** The strict WGSL rules (constructors, conversions, `findBest`) sit alongside the TypeGPU layer.
- **`data` grows more than `resolve`** because callable schemas now call `castConstructorSignature`. It is built on the strict `constructorSignature` and the conversion tables, where the old lenient `constructorSignature` was smaller. Making schema calls lazy would win this back; I didn't try.
- **The validator hook costs nothing measurable**: `onModule?.(module, languageKey)` plus 22 bytes in `resolutionCtx.js`.
- **The validator is not in any production bundle.** "Invalid IR", "is not in scope here", "a swizzle can only be assigned" and `assertValidModule` don't appear in the esbuild `data` or `resolve` output.
- Both bundles link as self-contained strict ESM, and the harness's own check passed.

## For branches merged later

| Old call | New call | Why |
|---|---|---|
| `constructorSignature(type, args)` for a TypeGPU cast (`d.vec3f(vec2i, f32)`) | `castConstructorSignature(type, args)` | `constructorSignature` is WGSL's rule now and rejects `vec3f(vec2i, f32)`. |
| `binarySignature(op, l, r)` for a JS operator | `addSignature`, `mulSignature`, `divSignature`, `bitShiftSignature`, or `operatorSignature` in `std/signatures.ts` | `binarySignature` is WGSL only and throws on mixed types. A new `runtime` flag concretizes a shift on an abstract left side. |
| `legacyTagCompatible` | `typesEqual`, `autoConversion` or `conversion` | Removed. |
| `floatReductionSignature` on abstract arguments returned `f32` | Returns AbstractFloat | As in WGSL. Concretize at the use site if needed. |
| `variadicUnifySignature` with no common type fell back to the argument types | Throws `SignatureError` | Callers must catch or check first. |
| `bestConversion(...).candidateIndex` | Index into `candidates` as passed | It used to index the deduplicated list. |
| `typesEqual` on arrays | Count semantics: creation-time counts compare by value; overrides only as the same identifier | `array<T, 2>` equals `array<T, 2u>`; two override expressions are different types. |
| `bufferViewAccepts(srcPtr, destPtr)` | Also requires the same access mode | WGSL buffer_view. |
| `alignOf` / `sizeOf` on abstract scalars and other types without a memory layout | Throw | Previously any scalar node gave 4. Array counts are now any creation-time constant expression (`constantInt`), not only a number or a literal. |
| `INTERNAL_setModuleHook((module) => …)` | `(module, languageKey) => …` | The validator needs the target. A one-argument hook still type-checks. |
| `assertValidModule(module)` for a non-WGSL target | `assertValidModule(module, languageKey)` | Bindings are required only for `'wgsl'`. |
| A call argument checked with `autoConversion` | `argumentConversion` | Adds the buffer_view pointer rule. |

## Not checked

- The browser test project: not run.
- The example tests in the unit suite: the acceptance command excludes them. The corpus run covers them, and 8 of them fail through defect 1.
- Validator speed on real modules: measured only on the struct DAG and the `max` chain.
- typegpu-gl, three and the other packages: covered by the unit suite and the corpus only. GLSL bytes were identical in the corpus.

## Hurdles

- `node_modules` was missing. `pnpm install --frozen-lockfile --prefer-offline --ignore-scripts` skipped Bun's postinstall, which the bundle harness needs; I ran `node install.js` in the Bun package.
- `ir-v2` moved three times during the task (81 commits, then review C2, the JS target, size and speed, fixes F4), so I re-ran the baseline twice. The final comparison is against `0e86cc438`.
- The struct linear-time test timed out from an exponential `holds()`, and `max` with 3,000 arguments overflowed the stack. Both are fixed above.
- The validator runs only in test files that import `typegpu-testing-utility` (115 of 258 files in `packages/typegpu/tests`). Counting rejections needed a temporary logging hook and setup file, which were reverted before committing.

## Where the brief was wrong

- "Merge `ir-v2-gen-expr` if it has moved past `ir-v2`": it was already merged into `ir-v2`, and so was gen-gl.
- "No more errors than before (3 test `origin` reads)": the reads were trivial to fix, so tsc is now at 0.
- The brief treats the validator as covering generated modules in tests, but only hooked files are covered (115/258). The rest, the GL package files and the example tests, needed the logging setup or the corpus run to be seen.
- review C1 F37 and F43 now "pass" only because the validator throws in tests. Production still generates the bad module, so these are not fixed.
- Swizzle assignment: fix-a2 rejected all of it. WGSL allows `=` with distinct components (§9.2.2), so the generator's `v.xy = …` is valid WGSL. Naga 30 rejects any swizzle assignment, so Naga is the wrong judge for that rule.
- The acceptance suite excludes the example tests, so it would have hidden the 8 example modules that defect 1 breaks.
