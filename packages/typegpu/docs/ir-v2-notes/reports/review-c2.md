# Review C2: resources, raw WGSL, resolution, linker, std lowerings

Branch `ir-v2-review-c2`, from `3c45b5426`. Tests are in `packages/typegpu/tests/review-c2.{resources,raw,pipeline}.test.ts`. The 8 tests fail today, each for the reason in its title. Product code is unchanged.

Baseline: the old generator at `f68ea99c7`, built in a temporary worktree (now removed). Every finding below was run on both. WGSL was checked with Naga 30.0.1.

## Resources and numbering (`review-c2.resources.test.ts`)

| id | severity | minimal case | expected | observed | fault |
|---|---|---|---|---|---|
| R03 | crash (regression) | `d.f32(std.arrayLength(folded.$.arr)) + used.$.x` in a compute entry; the pipeline gets only `used`'s bind group | Dispatches. The folded `arrayLength` needs no binding, and base asks only for `used`. | `MissingBindGroupsError: 'folded'` | `tgsl/gen/moduleResources.ts:38-41` numbers every reported `layoutUseProbe`/`bindingUseProbe` effect. The linker filters them by reachability (`core/resolve/link.ts:320-321`, "A folded expression can report unused bindings"). Standalone resolution doesn't. |
| R03 | invalid layout list | `std.isKnownAtComptime(folded.$.a) ? 1 : used.$.b` in a helper | `usedBindGroupLayouts` is `[used]`, with `b` at `@group(0)` | `folded` takes group 0 and `used` takes group 1. The resolve and `unstable_link` disagree. | same as above |
| R04 | crash (regression) | `const T = std.typeOf(inspected.$); return used.$;` with two immediates | Resolves (the link does) | `Cannot use both immediate variables 'inspected' and 'used'` | `moduleResources.ts:27-35` (`moduleImmediate`) takes every `immediateUseProbe` effect. The linker counts only reachable global variables (`link.ts:594-597`). |
| R04 | wrong program (numbering) | `std.typeOf(inspected.$)`, then `used.$` with two root uniforms | `used` at `@binding(0)`, as in the link and in base | The standalone result puts `used` at `@binding(1)`, and the catch-all layout has an entry for `inspected` that the shader never declares | same as R03 (`numberModule` gets unreachable fixed uses) |

## Raw WGSL (`review-c2.raw.test.ts`)

| id | severity | minimal case | expected | observed | fault |
|---|---|---|---|---|---|
| R01 | invalid output / changed meaning (regression) | `rawCodeSnippet('x * 2.0', d.f32, 'runtime')` used in `tgpu.fn([d.f32], d.f32)((x) => twice.$ + x)` | `fn f(x: f32) { return (x * 2.0 + x); }` (base) | `fn f(x_1: f32) { return (x * 2.0) + x_1; }`: Naga rejects the unbound `x` | Free names in raw parts are reserved (`resolutionCtx.ts:574-580`, `rawNames`). The flattener then keeps locals and parameters off them (`wgsir/flatten/shared.ts:551`, `const avoid = new Set(info.fixed)`). A snippet that means the TGSL local is renamed away from it. |
| R01 | invalid output (regression) | snippet `'acc'` after `let acc = d.f32(1); acc += 2;` | `acc` keeps its name (base) | local renamed to `acc_1`, and the snippet's `acc` is unbound | same |
| R02 | cosmetic (wrong diagnostic) | shell `[d.texture2d(d.f32)]` with raw header `(t: texture_2d<i32>)` | error names `texture_2d<f32>` | `JS type "type#385"` | `tgsl/gen/typeName.ts:23` has no case for texture or storage-texture types and falls back to `type #N` |

## Pipelines (`review-c2.pipeline.test.ts`)

| id | severity | minimal case | expected | observed | fault |
|---|---|---|---|---|---|
| R05 | invalid pipeline (pre-existing, same on base) | vertex input `{ a: d.location(5, vec3f), b: u32 }` with the matching vertex layout | the descriptor's `shaderLocation` for `b` equals the shader's `@location` | shader `@location(0) b`, descriptor `shaderLocation: 6` | `core/vertexLayout/connectAttributesToShader.ts:91-94` continues counting after the last pinned location. The shader's IO assignment fills free locations from 0. |

## What held up

Each item below matches base or is better, and passes Naga.

- **Memoization and keys.**
  - A lazy in a slot in a lazy.
  - `getShaderStage` read per stage. Vertex specialization drops a log.
  - Accessor with a lazy default.
  - A lazy returning a fn that reads a slot.
  - Buffer picked by a lazy accessor.
  - Same item used with and without a root, in two stages, and in two pipelines.
  - `ctx.expectedType` doesn't leak into memo hits. A lazy or accessor holding a plain object, array or vector is constructed per use site, under two different struct and array types.
- **Binding numbers.**
  - Pinned `$idx(0)`, plus catch-all, plus a free layout.
  - Same layout entry read twice.
  - Fixed textures and samplers in link and linker, with stage visibility.
  - Render-target and fragment-output location mapping (shell-less and shelled MRT, `fragDepth`).
  - Immediates conflict detection when both are really used.
- **Struct names.** Names that collide with builtins and keywords get a suffix: `vec2f_1`, `sin_1`, `fn_1`, `texture_2d_1`. Also checked:
  - two equal-named structs;
  - non-ASCII, empty and invalid names;
  - declare vs struct collisions;
  - raw locals vs globals.
- **Raw headers.**
  - Block and line comments, CR and CRLF line endings, attributes, odd spacing.
  - `vec4<f32>`, a trailing comma, `3u` counts, external counts, and mat/vec shorthand. v2 accepts more than base here.
  - Snippet precedence is better than in base.
- **Std lowerings.**
  - Every texture dimension: storage, depth and external textures, plus samplers.
  - Atomics, `std.copy`, `std.typeOf`, `std.discard`, `std.extensionEnabled`.
  - bufferView errors and behaviour match base.
  - `console.log` handles many types, works in helpers in vertex and fragment stages, and gives the unsupported-type errors.
- **Linker sequence fuzzer.** Source: `review-c2/linker-fuzz.test.ts` (copy it into `packages/typegpu/tests/` with `linker-fuzz-util.ts` to run).
  - Setup: 240 seeds × 3 option sets (`{}`, `groupsPer: 'item'`, `names: 'random'`).
  - Pool: structs, fixed buffers, layouts (one pinned with `$idx(2)`), a private var, a const, a slot, `declare('enable f16')`, a raw helper, slot-specialized helpers, a logging entry, a helper whose comptime throws, and a lazy that calls `linker.describe` nested and returns a snippet spelling a declared name.
  - Each run takes a failure-injecting linker and compares it against a shadow linker that gets only the successful requests.
  - Checks: records, header, groups and outputs are identical; group indices never move; every output passes Naga.
  - Result: 454 describes and 1,367 Naga runs with 0 failures. The only errors were the expected pinned-conflict and `groupsPer: 'item'` errors.

## What I didn't look at

- @typegpu/gl, gen-expr and std-ops (out of scope).
- Anything that needs a real GPU or browser.
- Garbage collection of linker state.
- Bundle size.
- `std.subgroup*` beyond one function.
- Naga can't validate subgroups or `var<immediate>`, so those outputs were read by eye.

## Hurdles

- vitest swallows `console.log`, so the probes wrote to a file.
- A deep compare of layouts (`toStrictEqual`) reads GPU-only accessors and throws. The tests compare by identity.
- `slot.$.$` / `lazy.$.$` on a buffer, snippet or immediate throws "Property '$' not found". It does the same on base, so it isn't reported.
- A nested `describe` inside a request that later fails stays committed. That's the contract, so the fuzzer keeps nested describes out of its failure injection.

## Where the decisions or the contract are wrong

- **Two numberings of one module.** The contract says "code that is folded away takes no number" (`link.ts:144`). Only the linker does this. `moduleResources` numbers raw effects, so `tgpu.resolve`, pipelines and `unstable_link` can give the same program different layouts and immediates (R03, R04). One reachability-filtered pass should feed both.
- **Decision 9 (reserving free names of raw code) conflicts with how snippets are used.** A runtime snippet that spells a TGSL parameter or local meant that variable in v1. Reserving the name renames the variable away from the snippet (R01). Either the reservation should only apply to global and declared names, or the docs must say that snippets can't see locals. In that case referring to one should be an error, not invalid WGSL.
- **Extensions.** `enable f16` / `enable subgroups` are derived from use, while `std.extensionEnabled` still returns false for the same resolution. Code that branches on `extensionEnabled` takes the fallback path even though the extension ends up enabled.
- **`describe()` results are read lazily.** `usedBindGroupLayouts` and `catchall` are computed from the current table when read. A later request can change the catch-all's visibility before an earlier result is read.
- **`groupsPer: 'item'` error advice.** The error suggests pinning, but the catch-all group can't be pinned.
- **Probe replay** creates new payload objects for bindingUse on every hit, so duplicates pile up in long resolutions. This costs performance only.

## Seen outside scope

None that isn't covered above. R05 sits in `core/vertexLayout`, which borders the pipeline area, and is the same on base.

## Fix first

1. **R03.** Any shader that reads `arrayLength`, `typeOf` or `isKnownAtComptime` of a layout entry, without using that layout otherwise, can't run. The pipeline demands a bind group the shader doesn't declare. It's a regression from base. The fix also removes the standalone-vs-link split behind R04.
2. **R01.** Valid v1 programs turn into WGSL that doesn't compile, with no error at generation time. Snippets that spell a parameter are a common pattern in existing code.
3. **R04.** `std.typeOf` on an immediate makes the resolve throw, and the binding numbers then differ between `tgpu.resolve` and the linker for the same program. It shares the root cause and the fix with R03.
