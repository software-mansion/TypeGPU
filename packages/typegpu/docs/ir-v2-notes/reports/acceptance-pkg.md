# Package and docs acceptance

Local branch `ir-v2-acc-pkg` started at `0c8a692be`. The final capture is at `caa061551b9400aa62ca900d19419a28f9bd5cc0`, including `ir-v2` at `d8fac3190`. The reference is `f68ea99c7`. The captures cover all 1,178 baseline keys in this area. The ordinary package tests and the example tests ran separately. See `before-compare.json`, `final-compare.json`, `final-docs.tsv` (all 281 example entries), `final-docs.diff`, `final-gate.txt`, and the sibling ledger.

| Category | Start | Final |
|---|---:|---:|
| Identical | 226 | 226 |
| Equivalent | 295 | 298 |
| Canonical | 134 | 149 |
| Different WGSL modules | 24 | 6 |
| Changed GLSL | 139 | 139 |
| Missing positional keys | 104 | 104 |
| Different roles | 103 | 103 |
| Different records | 143 | 143 |
| Different dependencies | 10 | 10 |
| Added | 43 | 45 |

The area gate exits 1. It reports 504 accepted, 45 added, 298 equivalent, 149 equivalent-canonical, 226 identical and one unexplained difference. The only open key is Clouds #1, assigned to F5. All 504 accepted rows have individual keys. No file waivers.

## Findings and checks

No new generator defect survived investigation in this area. F5 restored the intended numeric spelling in 12 modules and left the already identified Clouds rounding decision. Its GLSL fix `4a946b64e` materializes the abstract result type when a builtin needs concrete operands. The new `abstractNumbers` test exercises `max(float(scalar), limit)`. No generator source changed in my own commits.

**Canonical rule.** Commit `ba9f51ca6` adds `entry-input-order` to the testing utility. WGSL §§13.2 and 13.3.1 identify inputs by builtin or location. The rule sorts only directly attributed parameters of entry points and updates local IDs by binding identity. Attributes, types and uses must all match. It leaves positional calls and struct members alone. Circles #0, global-wind-map #1 and lines-combinations #0 exchanged the vertex and instance parameters. Point-light-shadow #1 exchanges two arguments while keeping normal at 1 and UV at 2. Negative controls cover swapped reads, changed location, interpolation and an ordinary function. The original focused run passed 203 checks.

**Pointer evidence.** Commit `c444cb504` extends type inference for the shared `pointer-roundtrip` check in `5a3c92669`. WGSL §§8.14–8.15 apply to the address of a storage variable. The inferred pointer retains its declared store type, address space and explicit read or read_write mode. The check rejects a change of buffer or access. Sort #0 and wgsl-resolution #0 now compare clean. Cubemap-reflection #0 has a separate fold below. The final focused run passed 216 checks plus verdict and record assertions. Both `proof.json` and `proof-final.json` caught all 10,753 mutations with zero failures. The shared changes are confined to canonical.ts, types.ts, checks.ts and README.md in packages/typegpu-testing-utility/wgsl-equiv.

**Naga 30.0.1.** All 477 previously valid WGSL entries still pass. The 130 prior rejected fragments remain rejected. Eight new rejections are individual directive or helper records from Three review tests. The before/after check pairs reordered records by name within a linker request. The disco linker reordered declarations, with identical entry names, bindings and outputs. Perlin-noise #0 still exports `mainCompute`. The helper gets the suffix. Appjs-venue and confetti return to the baseline input locations.

### WebGL

`pkg-gl` covers 346 non-clean keys. The old WebGL root called resolve once per stage. The new root obtains both stages in one call, which returns the vertex text and keeps both strings in `target.program`. A second capture with `probe.mts` recorded the fragment before the cache and verified the untouched capture matches when those extra records are removed. This restores all 103 fragment resolves, even on cache hits and mock allocation failures. All 42 vertex and 39 fragment uploads remain. The other missing key is the renamed glslGenerator test about struct properties with side effects. It used to warn and call firstImpure before secondImpure. Its replacement saves secondImpure then firstImpure, as written in JavaScript, and constructs the fields in schema order.

| File | Changed roles | Missing | Reason |
|---|---:|---:|---|
| programCache | 67 | 86 | 86 paired resolves, including 52 pipeline creations with four distinct sources |
| webglFallback | 19 | 9 | 9 paired resolves |
| garbageCollection | 6 | 3 | 3 paired resolves |
| uniforms | 5 | 2 | 2 paired resolves |
| glslGenerator | 2 | 2 | 1 paired resolve and the renamed test |
| textureSamplerPairing | 2 | 1 | 1 paired resolve |
| varyings | 2 | 1 | 1 paired resolve |

`interface.py` compares uniforms including struct fields, stage inputs and outputs, precision, qualifiers and layouts. A removed duplicate uniform must have no use in that stage and an identical declaration in the linked program. The old raw fallback shaders literally contained WGSL. The new code implements their location-zero vec4 output in GLSL. The texture linker still supplies tex_flipY and flipYConditionally in the same request, in reverse order. No interface regression. Manual checks included uniforms “binds referenced uniforms from both stages” #0–3 (factor in both, offset vertex, color and optimizedOut fragment), textureSamplerPairing “allows a sampler to sample two different textures” #2–3 (both texture and flip names), and glslGenerator “concretizes values returned from an auto-struct entry function” #2–3 (flat int t, float s and flat uint id).

ANGLE in Chromium with SwiftShader compiled each of 420 paired baseline entries, using the ES 3.00 header and an empty main for libraries. All 387 prior successes remain, 14 were repaired and 19 still fail. Those 19 are value-returning mains, arrays of arrays, unbound palette names or isolated linker fragments. All 103 generated pairs, 39 uploaded pairs and two explicit texture-stage pairs linked. The old raw fallback missed three generated links and three uploaded links. Of 17 genuinely new fixtures, 13 compile and the other four are isolated records missing their dependencies. All GL assertions pass.

### Three

The 153 flagged rows represent 43 linker graphs. The ten dependency rows are two WGSL graphs of five records each. The corresponding two GLSL graphs are reported under different text. I checked every changed edge, including the order swap in the enable-only test.

- `pkg-three-bridge`, 20 rows. Record 0 is the private f32 bridge for the 7.0 FloatNode. H (#2) reads it when constructing S. Outer reads H and the second bridge (#3), with no direct reference to #0. The path outer → H → #0 remains. StageCatalogue.include recursively builds TSL code includes before their consumers. bridgesOf walks the same closure and generate writes the values into the flow. The new assertions in `aa983f7e2` verify declaration before H and assignment before the H call for both traversal orders in both languages. Checked “declares a nested toTSL function” WGSL #3, #5 and #7, plus both “nests a toTSL node” #7 rows.
- `pkg-three-glsl`, 70 rows. The GLSL printer can use var. WGSL reserves it, and still emits var_1. The WebGL and WebGPU builders have separate catalogues. ANGLE accepted all 23 generation groups, including the 18 with var. Three supplies the texture and varying globals in the additional typegpu-node cases. Checked “inspecting A only” #0, “calls a void function as a statement” #2, and “declares a GLSL helper shared by two functions once” #3. The remainder helper uses trunc(x/y) where the old code used sign times floor of absolute value.
- `pkg-three-analysis`, 63 rows. The independent analysis linker uses empty TSL operands and discards the code. Parentheses, empty returns and native GLSL helper spelling change there. All 22 incomplete GLSL analysis groups failed standalone in both runs. Checked “retries analysis after a dependency throws” #0, “restores the outer context after nested analyze traversal” #1, and “can be written to in the vertex stage (WebGL)” #0.

### Docs decisions

- `pkg-bindings`, two rows. The `bindings.mts` probe checks resource identity in the catch-all bind group and the index assigned to its exact shader attribute. See `pairs.ndjson`. In log-test #7, indexUniform, indexBuffer and dataBuffer use 1, 2 and 3. In vaporrave #1, sphereColorUniform, sphereAngleUniform and memoryBuffer use 2, 3 and 4. All are automatic. No explicit binding moved.
- `pkg-order`, one row. In ray-marching #0 each of the two sphere distances and the box frame distance is evaluated in a temporary before constructing Shape(color, dist). This accounts for Shape against sdSphere in the first diagnostic. All three calls still happen once in the same order.
- `pkg-fold` covers generation-time evaluation. In tgsl-parsing-test #0 the two fixed array lengths still equal 2 and 3. Both comparisons fold to true. The subsequent element and copy checks remain. In cubemap-reflection #0, the twelve values of i minus i modulo 3 are 0, 3, 6 and 9 three times each. The emitted constants match every value and all uses still select the same triangle.

`residual.py` rechecks whole diagnostic copies after substituting just the reviewed changes. It never writes to the original corpus. The gate uses the untouched capture.

## Snapshots and tests

The individual update logs, statuses and diffs are under `updates/`. I updated the three GL files glslGenerator, textureSamplerPairing and textureSampling. The two warnings were checked against f68ea99c7 and restored by hand to struct:Box and struct:vertFn_Output. The remaining six GL changes are parameter spellings. No assertion was weakened.

The final examples contain 12 identical, 144 equivalent, 119 canonical, five accepted and one numeric entry. None of their source texts changed between the F5 review and final capture. Only the six comparison verdicts for parameter order and pointer identity changed.

Thirteen clean docs edits independently matched F5's commit `7c5644c25` byte for byte. I used that commit. The rest were committed in small groups. See `snapshots.txt` for the file list. There are 47 changed docs snapshots and three GL files from the starting branch. Other packages and Three needed no snapshot updates. The texture pairing error assertion was line-wrapped with its text intact.

All 69 package files passed. Vitest reported 952 passes, two existing skips and one existing todo. The separate docs run passed 75 of 76 tests across 64 files. The two TypeScript checks passed for typegpu and typegpu-testing-utility. Oxlint and oxfmt passed for changed TypeScript files. The diff whitespace check passed.

**Numeric handoff.** I left Clouds #1 out of the ledger and left clouds.test.ts untouched. That file has the only failed inline snapshot. It also contains a harmless fragment input rename. In raymarch, SKY_AMBIENT times 1.1 rounds the green component from 0.4949999749660492 to 0.4950000047683716 and blue from 0.824999988079071 to 0.8250000476837158. F5's Naga experiment and journal support the new f32 result. Replacing just those two numbers on a diagnostic copy makes the whole module equivalent. The numeric owner should record the decision and refresh this file. No other decision remains.

The other numeric rows at first review were 3d-fish #1 and #2, boids #1, circles #0, game-of-life #1, jelly-knob-lifecycle #0, jelly-slider #0, jelly-switch #0, lines-combinations #0, oklab #0, ray-marching #0, shifting-gradient #0, slime-mold-3d #3, spinning-triangle #0 and tonemapping #0. F5 cleared their numeric differences. F5 also changed spelling in already equivalent box-raytracing #0, fluid-double-buffering #2 and #3, ripple-cube #3 and #4, and restored the original index suffixes in cubemap-reflection #0. The ledger covers only the remaining nonnumeric changes.

## Changes a user can see

WebGL compiles both stages from one resolution, omits unused cross-stage duplicates and translates raw WGSL entry points. GLSL and WGSL use their own reserved names. Struct initializers preserve source evaluation order. Automatic bind group numbers and declaration order can change. Explicit interfaces remain paired. Generated entry names take precedence over helper names.

## Hurdles

The worktree had no installed dependencies. I copied the existing dependency tree with local workspace links. The Vitest directory filter needed explicit package paths. The old corpus already included partial shaders. Role changes are positional, and record counts are per row rather than per graph. The old GL comparison script skipped cache-hit resolves and could pair a failed upload with a later fragment. The probe pairs by pipeline invocation. Chromium required unsandboxed execution. No browser rendering or visual comparisons were performed.
