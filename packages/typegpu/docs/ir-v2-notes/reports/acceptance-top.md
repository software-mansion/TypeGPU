# Acceptance acc-top: `packages/typegpu/tests/[a-r]*.test.ts`

Branch `ir-v2-acc-top`, head `85f93dca2`. It includes `ir-v2` at `168e84cde`, so F5 and the merges of acc-rest and acc-pkg are in.
Capture of the final head: `cap-head/`, comparison `cap-head-compare.json`, gate `check.py ... --area='^packages/typegpu/tests/[a-rA-R][^/]*$'` exits 0.

## Counts for the area

| Category | Start (`0c8a692be`) | Final (`85f93dca2`) |
| --- | --- | --- |
| identical | 542 | 543 |
| equivalent | 360 | 361 |
| equivalent-canonical | 168 | 171 |
| added | 104 | 104 |
| different | 77 unexplained | 0 unexplained |
| different records | 11 unexplained | 0 unexplained |
| kind or language | 4 unexplained | 0 unexplained |
| missing | 5 unexplained | 0 unexplained |
| accepted by the ledger | 0 | 92 |

Naga: no new rejection. 63 entries that Naga rejected at the baseline are valid now.
Unit tests of the area: 106 failing in 19 files at the start, 0 failing of 1,319 at the end.
`tsc --noEmit -p packages/typegpu`: no errors.

## Defects fixed

- **Layouts named in reverse in the linker's conflict errors.** `reachableResources` (`tgsl/gen/moduleResources.ts`) popped children off a stack in reverse, so the sets it returns listed the last-reached layout first. For `useFirst() + useSecond()` the error said "'second' and 'first'". It now walks in source order. Numbering doesn't change, because it follows the order uses were reported. Test: `link.test.ts` "rejects two layouts with one index that are used together later". Commits `7b071fcf1` and `85f93dca2` (`SHARED:`). I ran `packages/typegpu/tests` and `packages/typegpu-gl/tests` with and without the change: no new failure outside my area, and the link test passes again.
- **Assertions that pinned old spellings.** Changed by hand, nothing weakened:
  - `link.test.ts`: a resolve separates a template from the declarations with a blank line, like any two declarations. Both template tests now join `output + '\n\n' + tail`. Before, they needed `'\n'` in one test and `''` in the other. `const x_1 = 2u;` has no annotation (canonical `annotation`).
  - `function.test.ts`: four `toContain` checks (grouping, annotation, `array<u32, 2>`, `ptr<function, u32>`).

## Canonical rules

- **`&*p` against `p` (ref.test.ts "turns an implicit pointer into an explicit one").** WGSL §8.15: `*p` is the reference with the memory view, address space, store type and access mode of `p`. §8.14: `&r` is the pointer with those of `r`. So `&*p` is the pointer value `p`.
  - I first added a structural rule, `address-of-indirection`, and proved it (10,753 of 10,753 mutations caught). Then I found that acc-rest had already put `pointer-roundtrip` on `ir-v2` (`5a3c92669`). I reverted mine (`139faf1e9`) so there is one rule.
  - `pointer-roundtrip` needs a known pointer type, and the tool couldn't type `let pos = &positions[0]` on a storage buffer. I extended the typing (`22fe579e3`, `SHARED:`): `&v[...]` of a module-scope `var` in the private, workgroup, uniform or storage space is a pointer in that space with the variable's access mode (storage defaults to read). acc-pkg did a narrower version at the same time (`c444cb504`, whole buffer only, explicit access). The merge keeps mine, which covers theirs. Their checks pass.
- **`(*vec) += 1` against `*vec += 1u` (mutabilityTracking.test.ts, two rows).** F5 didn't cover these. The tool now types `*p` by the store type of its pointer (§8.15, §6.4.3), so the existing `materialization` rule for compound assignments applies. This extends the tool, not the generator.
- Evidence for both extensions:
  - `checks.ts`: 228 checks. Three new positive examples, each with a mutation.
  - Negative controls: a vec4f target with `1u`, an unbound `*q`, and a pointer to another element of the buffer.
  - `prove.ts` on `corpus-3/base` with the merged tool (`prove3.json`): 10,753 of 10,753 mutations caught, 0 failures.

## Ledger `ledger-acc-top.json`: 9 classes, 92 rows

Every row was checked by `tools/residual.ts` in my scratchpad. It applies only the class's change to the old source (or old records) and asks `compareCanonical` / `compareCanonicalRecords` for equivalence. The rows marked "by hand" below I also read in full.

| Class | Rows | Checked by hand |
| --- | --- | --- |
| `top-bare-expression` | 57 | commandEncoder "submits a single command buffer for multiple draws" #0 (`foo;` → `_ = foo;`, the rest identical up to order); computePipeline "throws an error if bind groups are missing" #0; ref "turns an implicit pointer into an explicit one" #0 (`pos;` → `_ = &*pos;`, the `&*` is canonical). Naga rejects `x;` ("expected assignment or increment/decrement"). |
| `top-unreachable-declaration` | 8 | generatedDeclarations "omits storage used only by a folded runtime array length check"; declare "keeps a declaration whose only user was folded away" (`fn h` gone, `const K` and `const_assert` kept); constant "allows for tgpu.const-tgpu.const index access". |
| `top-linker-memo-after-failure` | 7 | All three declarationNames tests. After the old requests are renumbered without the empty nested request, the groups are equivalent with the same dependencies. |
| `top-required-enable` | 5 | lazy "can return dynamic schemas" (`array<f16, 4>`), numeric "works for default constructors" (`0h`), renderPipeline "automatically uses flat interpolation" (`@builtin(primitive_index)`). |
| `top-varyings-per-assignment` | 4 | pipeline-resolution "generates the vertex function again ... (custom location first/second)". The old second output paired `vert` with `a@1, b@0` and `fragPlain` with `a@0, b@1`, which is wrong. The new output has `vert_1` with `a@0, b@1`. |
| `top-automatic-group-order` | 4 | link "is idempotent" #0–#3. With groups 0 and 1 swapped, the records are equivalent with the same dependencies. |
| `top-old-output-invalid` | 3 | All three: ref float `(*n)++` (Naga: "increment/decrement operation requires ... i32 or u32"); renderPipeline vertex output without `@builtin(position)` (Naga: "Vertex shaders must return a `@builtin(position)`"); bindGroupLayout two layouts pinned to group 0. The old output had two bindings at one slot. This was an `it.fails` test on the baseline, and now it throws as the test expects. |
| `top-generator-option-removed` | 3 | The `deprecatedGeneratorOptions.test.ts` file is deleted on `ir-v2` (`5fd059e76`). |
| `top-let-address-taken` | 1 | array "allows picking among references using comptime-known indices": `let x` → `var x`, `&x` taken (§8.14 needs a reference, a `let` isn't one). |

Class ids carry a `top-` prefix, because `check.py` merges all ledgers into one class table.

## Decisions asked for in the brief

- **Automatic group numbers may change.**
  - Evidence:
    - The docs (`apis/resolve.mdx`, `integration/webgpu-interoperability.mdx`) present `$idx` as the way to force an index. Without it "code-gen" assigns one, and `resolveWithContext` returns `usedBindGroupLayouts` to tell which layout got which index.
    - TypeGPU's own pipelines bind by layout (`.with(layout, group)`), never by number.
    - Standalone resolve and the linker now use the same rule (JavaScript evaluation order). acc-pkg accepted the same for automatic buffer numbers (`pkg-bindings`).
    - No record lost a dependency in my area: every record group is equivalent after renumbering, with the same direct dependency sets.
  - What a host that stored a group index sees: it built a pipeline layout from the old order ([x's layout, z's layout]) or calls `setBindGroup(0, groupOfX)`.
    - If the two layouts have the same entries (here, one `uniform u32` at binding 0), WebGPU treats them as group-equivalent and accepts the call. The shader then silently reads x's buffer as z and the other way round.
    - If the entries differ, it gets a validation error when the pipeline is created or at the draw.
  - Reading `usedBindGroupLayouts` or pinning with `$idx` avoids both. The changelog has to say this.
- **renderPipeline.test.ts: no location changed.** Its corpus rows are clean except two. One adds `enable primitive_index`. The other keeps the `@builtin(position)` output the old output dropped, with locations 1 and 0 unchanged. Vertex attribute structs compare clean. Entry structs moved only in declaration order: roots are sorted by name, so `fragment` comes before `vertex` (`orderRoots` in `wgsir/flatten/shared.ts`). The one location change in my area is pipeline-resolution's linker case, and there the old pairing was the defect (see `top-varyings-per-assignment`).
- **ref/array, `let` against `var` and `&*p` against `p`:** a ledger row for the first (the old output was invalid), a canonical rule for the second (see above).
- **`foo;` against `_ = foo;`:** a ledger class. The canonical rules assume well-formed WGSL, and the old statement isn't a WGSL statement, so there is no program for the tool to call the same. `discarded-call` covers only calls.

## Snapshot files

- Updated (one file per `-u`, each diff read before the commit):
  - Accepted in one sweep: `link`, `function` (by hand), `abstractCast`, `accessor`, `array`, `bindGroupLayout`, `constant`, `declarationNames`, `externalPropAccess`, `immediates`, `lazy`, `numeric`, `pipeline-resolution`, `ref`, `renderPipeline`, `resolve`.
  - Updated in two steps because of F5:
    - `jsMath` and `mutabilityTracking`: first with `-t`, leaving the rows that waited for F5.
    - The rest after F5 was merged and the tool was extended: `minification`, and the two remaining `mutabilityTracking` tests.
- Error and warning snapshots checked by hand. The same conditions throw in all of them; only the text differs:
  - accessor mismatch spells the value type in WGSL (`array<i32, 3>`) and still spells the schema in JavaScript (`arrayOf(f32, 0)`);
  - an array-constructor error trace is one line;
  - assigning to a `tgpu.const` says "is a constant" instead of "is immutable";
  - two immediates: same message without the resolution trace;
  - renderPipeline: "Property 'prop' is not an input of this entry function" instead of "Identifier prop not found";
  - numeric "throws when argument datatype is unknown": "undefined has no representation in WGSL" at the snippet, instead of "Unknown argument type for 'd.bool'";
  - `d.ref` messages describe the generated value (`d.ref(myConst)`, `sin`) instead of the source (`d.ref(myConst.$)`, `Math.sin`).
- Not updated: none.

## Tests still failing

None in the area.

## Rows skipped for F5

At the start: jsMath "allows using Math.sin" #0, minification "handles |" #0, and mutabilityTracking "resolves pointed variable" #0 and "resolves d.ref to a struct prop" #0.
- After the F5 merge, the first two compare clean.
- The last two were left by F5. They are equivalent through the tool extension above.

## Changes a user can see

- Automatic bind group indices (layouts without `$idx`) follow the order the shader code uses the layouts. Code that hard-codes a group index from an older output must read `usedBindGroupLayouts` or pin the layout with `$idx`.
- A vertex function shared by pipelines that need different varying locations is generated once per location assignment by the linker. Before, the second pipeline read its varyings from the wrong locations.
- Shaders that use f16, subgroups or primitive_index include the `enable` they need.
- A value used as a statement is written as `_ = value;`. A `const` whose address is taken becomes a `var`. A float `x++` is `x += 1f`. A declared `@builtin(position)` vertex output is no longer dropped.
- Two layouts pinned to the same `$idx` in one shader are an error instead of an invalid shader.
- Declarations nothing uses are left out (folded helpers, consts or buffers only inspected in JavaScript).
- The `unstable_shaderGenerator` option is removed; `unstable_target` picks the target.
- Inside a linker, a comptime or lazy callback that ran in a request that failed later isn't run again.
- Cosmetic changes:
  - fewer parentheses, and no type annotation on a `const` whose type is clear;
  - module declarations sorted by name, so a fragment function can come before its vertex function;
  - `tgpu.resolve` with a template puts a blank line before the template body;
  - unrolled loops lose their `// unrolled iteration` comments.
- Several error messages read differently (list above).

## Left for a human

- Error message wording: should `d.ref` and accessor mismatch messages spell the JavaScript source again, as acc-tgsl did for other messages in `034f04784` (on `ir-v2-acc-tgsl`, not yet on `ir-v2`)? Same for the numeric "unknown argument type" message.
- Whether `top-linker-memo-after-failure` is wanted. A comptime callback with side effects now runs once after a failed request where it ran twice before.
- Declaration order: should vertex come before fragment in pipeline output? It's not semantic, but it changes every pipeline snapshot.

## Hurdles, and where the brief was wrong

- The checkout had no `node_modules`. `pnpm install --frozen-lockfile --prefer-offline` fixed it.
- `--project='!browser'` with explicit file paths selects nothing in a plain `vitest run`. A path to a folder that doesn't exist makes the JSON reporter write an empty report with no error.
- Three tasks extended the same piece of `wgsl-equiv` within about ten minutes (`pointer-roundtrip`, then storage pointers twice). Looking for `SHARED:` before starting a tool rule wasn't enough, because theirs landed while mine was being proved. Two of my commits only revert or merge others' work.
- The brief told me not to touch numeric rows, but F5 finished with two of them still open. I closed them in the tool, not in the generator, and say so here.
