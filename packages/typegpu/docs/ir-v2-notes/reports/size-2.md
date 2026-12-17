# Size 2: the fix wave's growth, attribution and trims

Branch `ir-v2-size-2`, head `a81cb9c56`. It is local only and not pushed. It holds two trim commits and two merges of `ir-v2`:

- `e95caf7e2`: callable schemas, operators and comptime calls become descriptors that the generator runs (step 2).
- `acc7696ef`: `std.typeOf` reaches `publicSchema` through the generator (step 3).
- `33c3ff0f9`: merge of `ir-v2` at `c56cf0283`. The proof was repeated on this commit.
- `a81cb9c56`: merge of `ir-v2` at `ccbef0f46`. That merge brought in only docs (`journal.md`, `review-d.md`, `fix-d-brief-common.md`), so no source changed.

All sizes are minified / brotli bytes. "es" is esbuild and "rd" is Rolldown. Brotli moves by about ±50 B between builds of the same code.

## 1. Where the fix wave's bytes went (`2c166bfee` → `0c8a692be`/`5399d5f57`)

Totals, brotli:

| Entry | esbuild | Rolldown |
| --- | ---: | ---: |
| resolve | +3,199 | +2,713 |
| data | +1,849 | +1,754 |

Minified, by module or group:

| Group | resolve es | resolve rd | data es | data rd | Cause |
| --- | ---: | ---: | ---: | ---: | --- |
| `typing.js` | +4,446 | +4,114 | +5,383 | +5,266 | A2: rule split, `castConstructorSignature`, `compositeConstructor`, `evaluateInt`/`constantInt`, `inRange` |
| generator walk | +4,420 | +3,882 | | | F3 and others (list below) |
| `callArguments` | +787 | +694 | +633 | | F1: `5fa294370`, `c18d97de1`, `928c08098`, `fa3d9e4bb` |
| `moduleResources` | +534 | | | | F2 `1a81824a7` |
| `raw.js` | +410 | | | | F4 `2095dead9` |
| `resolutionCtx` | +353 | | | | |
| `flatten/shared` | +228 | | | | |
| `typeNames` / `typeName` | | | +477 / +84 | | type names reached from typing errors |
| total | +11,274 | +10,325 | +6,892 | +6,482 | |

Where the walk's bytes came from, by module and commit:

| Module | Minified | Commits |
| --- | ---: | --- |
| `generator.js` | +1,050 | F3 `12bd7db82`, `dd8314180`, `a8900ed93`, `928c08098`, `250552581` |
| `forOfUtils` | +747 | `dd8314180`, `6b6fe9038` |
| `functions` | +529 | |
| `statements` | +513 | |
| `expressions` | +288 | |
| `calls` | +250 | |
| `fnCore` | +196 | |
| `accessIndex` | +172 | |
| `accessProp` | +130 | |
| `createCallableSchema` | +156 | |

On the resolve path, measured by text cut in brotli, typing went from 4,382 to 5,799 B and the walk from 15,582 to 17,038 B.

The data-only entry grew because of A2. A callable schema closes over `callTyped`, so every typing rule ends up in a data import.

Code that only development or tests need: none of the validator reaches a bundle. All the DEV branches are removed except one: esbuild keeps an `if(!1){...}` block in `warnConversions`, about 100 B. Everything else that grew is production rules.

The acceptance tasks also grew the bundle after the fix wave. Between `5399d5f57` and the `ir-v2` tip `c56cf0283`, resolve grew by +3,900 / +992 (es) and +3,731 / +1,023 (rd). Data grew by +860 / +289 (es) and +833 / +257 (rd).

## 2. Trims

Brotli saved on each measurement. A negative number means the bundle grew.

| Trim | resolve es | resolve rd | data es | data rd | Tree-shake (358 cases) | Corpus | Failing tests | tsc |
| --- | ---: | ---: | ---: | ---: | --- | --- | --- | --- |
| T2 descriptors `e95caf7e2` | −157 | −170 | **+6,014** | **+5,577** | 311 smaller, 41 same, 6 larger (+370 to +384 B); total −4,028,010 B | identical | same 376 | 0 errors |
| T3 typeOf `acc7696ef` | −65 (noise) | +35 (noise) | 0 | 0 | 2 smaller, 350 same, 6 larger (+16 B each); `std_typeOf` 41,942 → 36,697 B | identical | same 376 | 0 errors |
| merged head `33c3ff0f9` vs `ir-v2` `c56cf0283` | −204 | −176 | **+6,325** | **+5,834** | 311 smaller, 41 same, 6 larger (+394 to +405 B); total −4,296,595 B | identical | see below | 0 errors |

Sizes, minified / brotli:

| Commit | resolve es | resolve rd | data es | data rd |
| --- | --- | --- | --- | --- |
| start `5399d5f57` | 330,682 / 88,971 | 209,767 / 58,678 | 63,683 / 17,307 | 60,969 / 16,191 |
| T2 `e95caf7e2` | 331,046 / 89,128 | 210,145 / 58,848 | 43,564 / 11,293 | 41,760 / 10,614 |
| T3 `acc7696ef` | 331,062 / 89,193 | 210,161 / 58,813 | 43,564 / 11,293 | 41,760 / 10,614 |
| `ir-v2` tip `c56cf0283` | 334,582 / 89,963 | 213,498 / 59,701 | 64,543 / 17,596 | 61,802 / 16,448 |
| head `33c3ff0f9` = `a81cb9c56` | 334,963 / 90,167 | 213,892 / 59,877 | 43,564 / 11,271 | 41,760 / 10,614 |

What T2 does:

- `createCallableSchema`, `comptime`, `dualImpl`, `struct` and `array` no longer hold the typed-call path. Their `[$gpuCallable]` forwards to a generator method:
  - `ctx.gen.callSchema`;
  - `ctx.gen.callComptime`;
  - `ctx.gen.callTyped`;
  - `ctx.gen.constructFrom`.
- Operators name their signature family by a string (`'add'`, `'mul'`, `'div'`, `'neg'`, `'shift'`). `callTyped` looks the family up in `ctx.gen.signatureFamilies`.
- A data-only import no longer pulls in `typing`, `callArguments` or the constructors.

The 6 tree-shake cases that grow are the ones that already include the generator: `tgpu_init`, `tgpu_initFromDevice`, `tgpu_resolve`, `tgpu_resolveWithContext`, `STATIC_tgpu` and `STATIC_allImports`. They pay for the indirection:

- five fields on the generator;
- the families table;
- the string lookup;
- the function headers of `schemaCalls.ts`.

T3 makes `std.typeOf` reach `publicSchema` through the generator. A bundle that only uses `typeOf` then no longer carries the reflection tables.

## 3. Final sizes against the string generator and v1

The head is `a81cb9c56`.

| | resolve es | resolve rd | data es | data rd |
| --- | --- | --- | --- | --- |
| head | 334,963 / 90,167 | 213,892 / 59,877 | 43,564 / 11,271 | 41,760 / 10,614 |
| string generator `f68ea99c7` | 304,406 / 75,917 | 180,811 / 46,173 | 60,785 / 16,068 | 58,390 / 15,048 |
| head − string | +30,557 / **+14,250 (+18.8%)** | +33,081 / **+13,704 (+29.7%)** | −17,221 / **−4,797 (−29.9%)** | −16,630 / **−4,434 (−29.5%)** |
| v1 `23b827333` | 329,222 / 82,513 | 198,113 / 51,803 | 63,782 / 16,642 | 61,804 / 15,745 |
| head − v1 | +5,741 / **+7,654** | +15,779 / **+8,074** | −20,218 / **−5,371** | −20,044 / **−5,131** |

The brief had no data column for v1. I measured it at `23b827333` with the same script.

## 4. Described, not done

| Item | Expected gain | Why not done |
| --- | --- | --- |
| Matrix lowerings (`translation4` and the rest) | about 2 kB minified off data bundles that use them | They still pull `stdLowering` and typing constants into data bundles. The fix is to name lowerings by key, the way T2 names signature families. That touches the folding code `ir-v2-fix-f5` works in, so I kept it out. |
| `layout.ts` off every resolve | about 0.4 kB minified on resolve | Every resolve runs the raw signature reader, and that reader builds buffer types through `layout.ts`. I found no change I could prove keeps the reader's output. |
| Type-name tables derived from the printer lists | none | Tried. Resolve moved by ±20 B brotli, which is noise, and 92 `std` tree-shake cases grew by about 150 B. Reverted. |
| `warnConversions` DEV block | about 100 B, esbuild only | Wrapping it in a DEV check still left `if(!1){}` in the esbuild output. Reverted. |
| Named imports in `std/numeric.ts` | none | Rolldown's minifier already drops the unused builtins. Reverted. |
| `/* @__PURE__ */` on typing constants (`intVecs`, `anyFloat`, …) | small, on bundles that touch `typing` without using them | They are top-level `vecOf` calls. Not measured. |
| `FrexpResults` / `ModfResult` lookup out of `typeOf` | small on `std_typeOf` | It grows Rolldown resolve. |
| T2's cost on resolve | about 200 B brotli per bundler | This is the indirection itself. I found no cheaper form that keeps the data entry free of `typing`. |
| Error text in production, esbuild namespace rewrite | | Left alone, as the brief asked. |

## 5. Checks run

Every proof ran in its own worktree, one run at a time, on an explicit SHA:

| Label | Commit |
| --- | --- |
| base | `5399d5f57` |
| base-again | `5399d5f57` |
| t2 | `e95caf7e2` |
| t3 | `acc7696ef` |
| m-base | `c56cf0283` |
| m-head | `33c3ff0f9` |

- **Corpus:** the brief's `SHADER_CORPUS` command, with `timeout 300`. Each pair was compared with `diff -r`:
  - base and base-again: identical;
  - base and t2: identical;
  - t2 and t3: identical;
  - m-base and m-head: identical.
- **Tests:** `timeout 600 node_modules/.bin/vitest run --project='!browser' --exclude '**/individual-example-tests/**'` with the JSON reporter, compared by name.
  - base, t2 and t3 each fail the same 376 tests. That set matches `status/failing-0fdb71aa8.txt` once the `packages/` prefix is stripped.
  - m-base fails 1 test: `wgsirFlattenState.test.ts > names 5,000 locals with the same hint in linear time`. m-head fails none.
  - That test is a timing test. It also failed once when two of my runs overlapped. Apart from it, the failing set is the same.
- **tsc:** `node_modules/.bin/tsc --noEmit -p packages/typegpu` gives 0 errors on every commit.
- **Tree-shake:** `apps/treeshake-test` (`generateTests.ts`, then `runTests.ts named --tsdown`), 358 cases, each commit compared with the one before.
- **Sizes:** `attr.mjs` with 3 repeats. I also ran `bundle-size.mjs` on the final head; it gives the same numbers.

## 6. Hurdles

- **Captures were not reproducible.** Two captures of the same commit differ, because `names: "random"` draws from `Math.random` (`wgsir/flatten/shared.ts`).
  - I load a seed hook through `NODE_OPTIONS=--import`. Only calls whose stack contains `flatten/shared` get a PRNG seeded from the test file and test name. Every other caller gets the real `Math.random`.
  - Three simpler seedings failed:
    1. Seeding once per process still differed.
    2. Reseeding on every call timed out.
    3. Reseeding when the test changed hung a Vitest worker, because Vitest uses `Math.random` itself.
  - With the hook, base and base-again are byte-identical.
- **A first T2 grew a resolve bundle.** Putting the families table inside `callTyped` pulled every operator signature into the `bufferView` bundle (+967 B). The table now lives on the generator.
- **Two mistakes in my proof setup.** Passing `HEAD` to my proof script resolved it in the proof worktree. Two runs sharing one worktree produced bogus failures. I re-ran both alone.
- **Shell and install.** zsh does not word-split variables. The new worktrees needed `pnpm install --frozen-lockfile --prefer-offline`.

## 7. Where the brief was wrong

- **Data saving.** "About 7 kB brotli off the data-only entry": it was 6.0 kB (es) and 5.6 kB (rd) at the start, and 6.3 / 5.8 kB against the current `ir-v2`.
- **Resolve.** "Resolve unchanged or smaller": the descriptor indirection costs about 200 B brotli per bundler on resolve.
- **Tree-shake.** "The 358 tree-shake cases do not grow" cannot hold for T2 as written. The 6 cases that contain the generator grow by about 0.1% (about 400 B raw each), while 311 shrink, by 4.3 MB in total.
  - I committed T2 anyway because it is the trim step 2 asked for.
  - Drop `e95caf7e2` if the tree-shake rule is strict.
- **Corpus command.** As written, it is not reproducible with random names. It needs a seed (section 6).
- **Type-name tables.** They are not a gain.
- **v1 data size.** The v1 row had no data numbers (now measured, section 3).
- **376 failing tests.** That count is stale. The acceptance tasks brought it to 0 or 1 by the time I merged.

## 8. A byte budget per task

| Task | Grew (resolve brotli, es / rd) | Budget it should have had |
| --- | --- | --- |
| A2, typing layers | about +1.4 kB on resolve, +1.8 kB on data | 800 B on resolve, 0 on data |
| F3, generator walk | about +1.4 kB | 400 B |
| F1, `callArguments` | about +250 B | 300 B |
| F2, `moduleResources` | about +170 B | 200 B |
| F4, `raw` | about +130 B | 150 B |
| each acceptance task | about +250 B on average (+1.0 kB in total) | 150 B |

A2 rewrote the typing layer, so 800 B on resolve is enough for that. Its 0 on data holds after T2, because data no longer carries typing. A task that needs more than its budget says so in its report and names the rule that costs the bytes.

How to check it in under a minute:

```sh
node <scratch>/size-speed/bench/bundle-size.mjs "$PWD" --label before   # 13 s, rebuilds dist
# … make the change …
node <scratch>/size-speed/bench/bundle-size.mjs "$PWD" --label after
```

Compare the four brotli numbers (resolve and data, esbuild and Rolldown).

- Brotli noise is about ±50 B, so a budget under 100 B cannot be checked.
- The tree-shake run takes minutes. Leave it for the task that lands last.
- To keep the data entry flat, a schema or `std` function must not import from `tgsl/` or `core/function/callArguments.ts`. It calls `ctx.gen.<method>` instead. That rule, and not the budget, is what kept the data entry at 11 kB.
