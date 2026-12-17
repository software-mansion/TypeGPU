# Step 6. Standard library descriptions

Branch `ir-v2-std`, head `203cef0079b9d1d4b011e189e8ef76bdc4abb62d`. Base `5e8bcafb6a89067080a59ce24d4581aafb4269a5`. Three local commits. Clean worktree. No snapshots changed.

Each ordinary export describes its name, signature, CPU function or missing-implementation message, and effect flag. The default is pure. For example, `floatBuiltin('sin', cpuSin)` selects the same restricted signature as 30 other functions. The factory builds the descriptor at the export. There is no global registry. Atomic operations, synchronization, discard and texture writes are effectful. Derivatives inherit effects only from their arguments.

`core/function/dualImpl.ts` installs the callable and handles a descriptor and its arguments. It picks a signature after unwrapping implicit pointers, converts in order, folds when possible, and materializes the runtime result type. Only MissingCpuImplError from the fold triggers a fallback. The static signature getter still supplies contextual typing. `callArguments.ts` shares argument typing, conversion and folding with schema constructors. The default constructor lowering is typeInstantiation. Boolean casts retain extra validation. The surrounding generator's existing contextual conversion of strict calls still runs. This preserves existing source locations and warnings.

`emitBuiltin` receives the chosen concrete type, name, converted arguments and optional template arguments. It delegates to the current generator's emitCall, including GLSL overrides. Omitted trailing arguments already arrive as shorter argument lists. `tgsl/stdLowering.ts` contains the target-specific work for operators, compounds, pointers and templates. No std file constructs shader text. TGSL arithmetic dispatch uses the callables directly. JS scalar truthiness, strict equality, short-circuit and assignment rules remain in the generator. Component-wise std comparisons use the existing binary emitter.

## Counts

I matched the barrel to all 194 generated std import tests. See count.py and count.log. Count each public name once. CPU functions and a reference to a reusable family do not count as bespoke callbacks. Classification is by operation, even when several share a dependent rule. This is separate from counting syntax sites.

- **138 data rows**. 116 plain names with static or shared signatures. These include restricted float, integer and vector families, identity, reductions, bit fields, subgroup index choices, derivatives, packing, barriers, and fixed-result texture operations. 22 more use shared lowering families. They are 12 infix operations (add, sub, div, mod, six comparisons, and, or), min and max as left folds, three width-preserving deprecated bitcasts, and five transform-by-matrix operations.
- **46 custom or dependent operations**. The table below accounts for each. 13 have a dependent signature but still emit a plain call. 33 have another lowering or dispatch.
- **10 generation-time helpers**. identity2/3/4, extensionEnabled, range, getShaderStage, getTargetShaderLanguage, isBeingTranspiled, typeOf and isKnownAtComptime have no GPU builtin to print. They keep their comptime or metadata behavior.
- Thus 129 public names use ordinary name-only emission. I compared the set to v1's 133 string sites. The four others there all say bitcast. Here they use one shared template lowering because the current generator and GLSL need the destination schema as a template argument. The general bitcast factory covers 52 source/destination pairs. Internal powOperator is additional to the 194. Public pow is an ordinary float builtin.

| Count | Custom operations | Why |
|---:|---|---|
| 7 | determinant, dot, frexp, ldexp, mix, modf, refract | Square-matrix check, vector primitive, two intrinsic record lookups, exponent shape, scalar vs vector interpolation, and ratio precision. |
| 6 | textureSample, textureSampleLevel, textureLoad, textureDimensions, textureGather, textureGatherCompare | Depth vs color, sampled/storage format, rank, optional component or array index and index conversion. |
| 12 | 11 atomic operations and workgroupUniformLoad | Unwrap the pointed-to value. The element type determines operands and load/update results. Store returns void. Compare-exchange returns an intrinsic struct. The uniform load also accepts non-atomics. All share address-taking. |
| 4 | arrayLength, bufferLength, bufferView, bufferArrayView | Fixed length literal vs runtime pointer, buffer validation, schema-valued templates, byte ranges and address space. The views keep their own argument handling to preserve pointer origin. |
| 6 | mul, bitShiftLeft, bitShiftRight, neg, not, intdiv | Matrix products, unsigned count vectors with scalar splats, rejecting unsigned negation, checking boolean shape, and integer-only unification with the original error candidates. |
| 3 | select, isCloseTo, allEq | Unify and validate the two branches while preserving diagnostics, choose scalar vs vector precision math, reduce component equality. |
| 5 | translation4, scaling4 and rotationX4/Y4/Z4 | Compose matrix elements from components or trigonometric expressions. These are re-exported from data/matrix. |
| 3 | bitcast, copy, discard | Choose a strict cast pair at comptime, pass a value through while changing ownership, or emit a statement. |

The internal ** operator checks the known exponent, including uniform vectors, and avoids dropping or duplicating an effectful base.

Formatted physical lines including comments and blanks. All std files went from **5,467 to 4,594**. Including every changed runtime file outside std, new files counted from zero, **9,622 to 8,991** (631 fewer). Tests add 38 lines separately. Moving exceptional emitters out of std accounts for part of its decrease.

## Tree shaking

I used apps/treeshake-test/generateTests.ts and runTests.ts with --tsdown, the normal pull-request CI configuration. Both revisions built tinyest and typegpu. The app guarded against source imports. I ran both import styles on both revisions and compared raw minified bytes by filename. The generated filename sets match. The nearest sorted observations to the listed quantiles are below. Negative values mean fewer bytes.

| Import | Smaller | Same | Larger | Min | p10 | p25 | Median | p75 | p90 | Max |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Namespace, 353 exports |315|38|0|-8622|-617|-351|-291|-171|0|0|
| Named, 353 exports |315|38|0|-8622|-618|-351|-292|-171|0|0|

All 194 std bundles shrank in each style. The median was −327 bytes for both. The range was −8,622 (fwidth) to −7 (buffer views). The data exports had 102 smaller and 34 equal, tgpu 17 and 2, common 2 and 2. Including static fixtures, the repo comparison reports 320 smaller, 40 equal and zero larger or unknown for namespace. Named has five static fixtures, all smaller. See comparison.md, delta.py and the four before/after JSON files. I did not run the optional manual webpack matrix.

## Applications

Minified bytes / Brotli bytes. Production browser ESM, esbuild 0.25.12 and Rolldown 1.0.0-beta.45 with their TypeGPU plugins, built aliases and tree shaking. I copied the reference bench into this folder and removed the separate linker entry. Three identical repetitions on each revision. Each bundle was imported in a fresh process and the two bundlers' lit shader outputs agreed. Node default Brotli quality 11. Raw results in bench/results/bundle-{before,after}.json.

| Entry | Bundler | Before | After | Change |
|---|---|---:|---:|---:|
| Lit resolve | esbuild |309208 / 74062|298642 / 73421|−10566 / −641|
| Lit resolve | Rolldown |178526 / 44018|175213 / 44015|−3313 / −3|
| Data struct | esbuild |61195 / 15876|60619 / 15957|−576 / +81|
| Data struct | Rolldown |58839 / 14838|58222 / 14968|−617 / +130|
| All exports | esbuild |341329 / 80572|325261 / 79972|−16068 / −600|
| All exports | Rolldown |336859 / 77546|320862 / 77090|−15997 / −456|

The data entry shrank minified but grew compressed. The Rolldown lit Brotli change is negligible. The much larger raw saving on all exports includes many repeated strings and field names that compressed well already.

## Resolve time

Apple M5 Pro, shared machine. Node 26.15.0 and workspace Bun 1.4.5. bench/save.mjs builds the original performance harness's two unminified production esbuild inputs. bench/interleave.mjs imports both revisions in one process per engine and alternates AB/BA. Four warmup rounds and twelve measured rounds with 300 particles and 25 procedural strict resolves per revision per round. Depth seven, full tree, seed reset to 117440512. Timings include printing and exclude imports, compilation and GPU work. Median [p10–p90] of twelve round medians in ms. Paired change is the median [p10–p90] of the per-round percentage changes. Samples in bench/results/interleaved-{node,bun}.json.

| Engine and input | Before | After | Paired change |
|---|---|---|---|
| Node particles |0.288 [0.269–0.302]|0.296 [0.273–0.309]|+2.5% [−0.3 to +7.5]|
| Node procedural |12.308 [11.829–13.061]|12.641 [11.807–13.199]|+2.0% [−4.1 to +6.3]|
| Bun particles |0.377 [0.329–0.397]|0.317 [0.303–0.359]|−9.4% [−21.6 to −4.1]|
| Bun procedural |14.117 [12.458–15.769]|13.669 [12.494–15.916]|−1.0% [−15.2 to +17.5]|

Only Bun particles shows a consistent direction across the middle 80% of pairs. No general speed claim. Both engines and revisions produced identical WGSL. Particles has 13 functions and 4,061 bytes. Procedural has 255 and 118,928. The harness compared full strings at the ends, lengths at every iteration, and saved SHA-256. Naga validated both files.

## Checks and hurdles

- Installed locked dependencies. Offline install lacked cached tarballs. The normal locked install succeeded. The tsx CLI's IPC socket needed local permission. The second measurement used node --import tsx for generation. The original bundle and workload builds had already passed when fixture generation first stopped.
- Type checks during conversion caught optional texture tuple arguments, then a generic constraint on the subgroup factory. A first scratch AST transform attempted to load the workspace compiler's absent default entry. Using its lib/typescript.js resolved it. Final pnpm exec tsc --noEmit -p packages/typegpu exited 0. I compared the built std declarations. The three barriers now reference the equivalent AnyFn alias. The internal restricted unifier moved from numeric to signatures and is absent from both public barrels. No public overload changed.
- The prescribed workspace Vitest run excluded the browser project and individual example tests and used five workers. First run 4,348 passed and 2 skipped. The focused bufferView, shader generator and effect checks passed 199 tests. Final run **281 files, 4,351 passed, 2 skipped**. The three new tests check derivatives with pure and impure operands, atomic loads inside max, and texture writes and barriers. No snapshot updates. Both style runs passed, including type-aware lint with zero warnings, Prettier and oxfmt. The circular-dependency check passed. git diff --check passed.
- cpu.mjs bundled both built revisions and compared serialized return values or thrown names and messages for 32 argument lists on each of 194 functions, plus two valid generic casts. **6,210/6,210 matched**, including 1,587 successes per revision. This deliberately includes invalid and GPU-only calls. It is not exhaustive. Loading multiple complete bundles in one process produced expected duplicate-version warnings. No browser project, GPU execution, exhaustive shader corpus or heap measurements.
- The first namespace check had 130 increases, up to 144 bytes. Sharing conversion and folding with constructors removed the duplicate code but introduced helper overhead in constructor-only imports. The next check had 99 generated increases plus one static increase. Defaulting construction to typeInstantiation and sharing scalar argument selection eliminated all increases. The third namespace run and the final two-style check were clean. See first, second and third namespace JSON files.

## Where the brief or plan was wrong

The 133 count is a count of syntax sites on a different generator. It includes four template calls. The public surface also includes metadata helpers and higher-order functions. One generic name printer cannot represent all of them. The 29-function experiment also missed the cost of retaining an extra factory in a single-export app. The per-export guard changed the implementation.

## What the IR generator still needs

For ordinary calls, change emitBuiltin to build a typed builtinCall from the selected type and converted operands. No std row needs a target-specific edit. Port the special operations in tgsl/stdLowering.ts to typed operators, address-taking, literals, templates, statement and constructor nodes. At that boundary replace the temporary string snippets, including the address-of placeholder, with genuinely typed operands. The current generator resolves buffer-view type names early for validation. A name-free implementation will need schema-based diagnostics. Fixed array lengths are still abstract until the existing runtime concretization step.

The descriptors carry schema rules and a call effect bit. They do not encode stage/uniformity constraints, a complete WGSL overload validator, or effects of generating resources. Keep operand effects distinct from call effects when rewriting powers. Raw and user calls still need their own policy. Consumers needing effects after emission must preserve or reconstruct the bit because the proposed four-slot builtin tuple does not carry it. No standalone introspection table is linked.
