# Building typed IR in TypeGPU

Use plain readonly tuples inside a few typed operations. Keep the two decisions that must agree together. Pick the overload and result type, then convert and emit from that same choice. A function for every tuple layout added 101–153 Brotli bytes and caught no extra faults. A shared factory for 29 numeric functions saved 161 formatted lines and 86–87 Brotli bytes in the slice. The end-to-end saving depended heavily on tree shaking.

**Check the finished module in tests.** A wrong result type on scalar logical negation survived all 4,896 workspace tests and printed byte-identical valid WGSL. The module check caught it. The first eager validator also rejected 68 valid tests because an inferred entry parameter was still under construction.

## What I ran

Local branch `ir-v2-builders` at `538d9a0e06fd144714f437c525bbb7c5341cc0a7`.

Reference `ir-linker` at `23b82733361daa20e0e1bdfa5839adda90ec19c4`. The branch contains the reproducible transforms in `packages/typegpu/docs/ir-notes/builders/`. No permanent changes to the runtime. Each transform starts from the same source. The directory next to this report contains inventory.json, diagnostics.json, the formatted control sources in sources/, the corrected dev sources in recheck/sources/dev/, logs and out/{sizes,times,probes}.json.

## Results

All sizes in bytes, minified / Brotli. Times are ms per complete resolve, median [p10–p90] of ten round medians. Lines include comments and blanks in the same ten files after oxfmt. The last column counts distinct faults detected by TypeScript, local or module validation, generation failure or Naga on a single adversarial shader. It excludes unit tests and string comparison. Numbers in parentheses identify the additional detector.

|Design|esbuild|Rolldown|Particles|Procedural|Lines|Caught|
|---|---:|---:|---:|---:|---:|---:|
|base|86733/23014|82826/21765|0.413 [0.347–0.500]|17.59 [15.36–21.24]|6545|3|
|small|87258/23167|83379/21866|0.436 [0.366–0.497]|17.25 [15.53–19.99]|6623|3|
|dev|87258/23159|83379/21866|0.425 [0.379–0.458]|16.92 [13.94–20.01]|6722|8 (validator)|
|call|85142/23072|81242/21758|0.414 [0.344–0.437]|19.33 [14.83–22.58]|6422|3|
|data|84879/22927|80976/21679|0.430 [0.323–0.513]|16.42 [13.73–23.22]|6384|3|
|ops|86781/23023|82874/21773|0.440 [0.354–0.559]|15.71 [13.79–26.49]|6548|3|
|module|86733/23014|82826/21765|0.432 [0.291–0.508]|17.60 [14.13–21.51]|6632|8 (validator)|
|types|86733/23014|82826/21765|0.457 [0.397–0.510]|16.00 [14.50–24.11]|6555|4 (TS)|
|generated|86664/23001|82761/21760|0.351 [0.299–0.409]|15.85 [14.95–20.04]|6547|3|
|bare|86665/22985|82758/21736|0.465 [0.319–0.611]|16.26 [15.12–23.50]|6544|3|

### What each row changes

- **base** is v1. It already mixes tuples, `exprOf`, small helpers, shorthand names and a common conversion loop. Removing them would produce an artificial baseline.
- **small** changes the tuple sites in the generator, helpers, struct and auto-struct access, index and swizzle. Named emitters take typed positional arguments from the tuple definitions. Binary, unary, builtin, construct, literal, member, index, swizzle, assignment and return are covered. Alternate arities preserve omitted trailing fields.
- **dev** checks those emitter results in development and tests. The final version defers checking a member's unfinished parameter. **module** runs a stack-based identity-deduplicated check over roots and template at the end of every `generate` in tests, before optional lowering. Both validate selected result/operand relations and child categories. These are slice validators. They are incomplete for all WGSL overloads, scopes, cycles, raw code and statement legality. The stack scan is only a benchmark substitute for the proposed per-kind child table. Naga runs on complete measured shaders outside the timed path. Many unit tests resolve fragments, deliberately invalid inputs or partial namespace outputs.
- **call** factors the GPU path out of `dualImpl` into `call(descriptor,args,ctx)`. A name-indexed table supplies the overload rule for 29 numeric names. The same operation unifies, converts, tries CPU folding, concretizes the result and emits. No caller of those 29 supplies the result or converted arguments. The injected bypass is inside this trusted operation, where it is still possible. Other dependent/custom paths retain v1 behavior.
- **data** replaces the same 29 option records with individual tree-shakeable `floatBuiltin(name,cpu)` rows sharing the restricted-float unifier. **generated** extracts the same rows into a description at build time and emits individual option records referencing one shared rule. The emitted lines are counted. The generation script is extra. The three experiments cover one common signature family and preserve overloads of each CPU function. They do not model a global table of unrelated builtins.
- **ops** uses a result-category lookup, five arithmetic signature/token records and direct GPU callables. Existing shift, matrix and comparison logic remains. **types** adds a precise `satisfies` constraint for scalar ! and a phantom converted-array marker at the builtin boundary. The marker is asserted at allocation in this experiment. It catches passing the wrong array, not incorrect filling. **bare** overloads the operator generator so assignment statements go straight into the body without `rsnip`, `setSourceNode` or `resolveSnippet`.
- These are independent changes to the same slice. Only small/dev rewrite every selected family. The other rows isolate one decision at a time. A sum of deltas would be misleading.

### How to interpret the measurements

The slice exports all of tgsl/{wgslGenerator,irBuilders,accessProp,accessStructProp,accessIndex,swizzle}, core/function/dualImpl, std/{numeric,operators} and resolutionCtx. Unrelated dependencies are external in this size-only entry. I also used the adjacent bench's lit-surface entry with its real dependencies. Production browser ESM, tree shaking, unplugin-typegpu, esbuild and tsdown's Rolldown, Node Brotli quality 11. I built tinyest and TypeGPU, overlaid TypeScript-transpiled changes on dist and verified byte equality of the ten unchanged transpiles with the package build. Both lit bundles executed and agreed across all designs.

|Lit surface|esbuild|Rolldown|
|---|---:|---:|
|base|329114/82538|198059/51845|
|small|329508/82548|198457/51851|
|dev|329508/82580|198457/51851|
|call|325841/82202|197090/51924|
|data|325554/82066|196814/51811|
|ops|329162/82498|198107/51776|
|module|329114/82494|198059/51845|
|types|329114/82538|198059/51845|
|generated|329008/82490|198002/51826|
|bare|329046/82520|197991/51779|

The data row saves 472 B Brotli in esbuild's lit app and 34 B with Rolldown. A global name table is a poor trade for one signature family. It costs 145/79 B Brotli over data in the isolated slice and 136/113 in the app. Generating explicit records removes only 13/5 B in the slice. The operator table adds 48 minified bytes in both slice builds. The module check leaves the slice unchanged. Small variations like the 44 B esbuild app difference at identical minified size can come from renaming/compression. Do not treat those as structural savings. In an initial build, importing the shared DEV flag retained checks in esbuild's lit bundle (82,984 vs 82,548 for small). Inlining the environment comparison brought it to 82,580.

Node 26.15.0, production unminified esbuild, one process, rotated by three and reversed every other round. Each round measures 300 particles and 25 procedural strict resolves per design. Four warmup rounds, ten measured. Procedural resets seed 117440512, full binary tree depth seven. This includes printing and excludes imports, GPU work and Naga. First result compared byte for byte per variant, then length checked every time. Particles 13 functions / 4,061 bytes, procedural 255 / 118,928. Both passed Naga 30.0.1. The first shorter run (120/8 per round, six warmups) is in out/times-first.json. In that run generated took 18.39 ms vs base 16.70 on procedural. The longer run reverses the order. The type-only control emits the same production code yet shows a similar spread. No robust speed winner. The machine was shared and some suite runs overlapped. Duplicate-version warnings come from loading the isolated bundles together. No Bun timing or GPU execution in this benchmark.

## Inventory

TypeScript syntax walk over src excluding wgsir (parser and consumers). Count a tuple once at its construction, including helpers' bodies. Do not expand each helper invocation into another tuple. inventory.json gives file and line for every site. 170 direct tuple sites including the indexed local kind lookup, plus five computed type-kind sites discussed below.

|Family|Sites per kind|
|---|---|
|Expressions|binary 15, builtinCall 12, literal 10, construct 9, index 7, call 6, swizzle 6, member 5, unary 4, addressOf 4, deref 1, rawExpr 1|
|Statements|block 11, assign 7, return 7, use 5, if 3, comment 3, for 2, switch 1, while 1, increment 1, decrement 1, exprStmt 1, rawStmt 1|
|Declarations|param 4, fn 4, rawDecl 2, globalConst 1, globalVar 1, const 1, let 1, shared local let/var/const 1|
|Attributes|interpolate 2, group 2, binding 2, workgroupSize 2, align 1, size 1, location 1, builtin 1|
|Types|vec2 2, vec3 1, vec4 1, array 2, ptr 2, struct 1, atomic 1, buffer 1, intrinsicType 1, one each of texture1d, texture2d, texture2dArray, texture3d, textureCube, textureCubeArray, textureMultisampled2d|

Five dynamic type sites select a matrix (data/matrix), storage texture (data/texture) or vector (data/vector, shared/vertexFormat, consoleLog/serializers). Bare statements are one break, one continue, one discard and four blank lines. Two more break references are comparisons. Deferred locals can become var by mutating the tag. Type and attribute constants used by reference are outside the tuple count. Other fixed tuple kinds have zero matched sites.

68 snip, 48 rsnip, 58 exprOf, 3 withValue, 4 withDataType, 1 withSideEffects. At call sites I counted 9 binaryOp, 2 unaryOp, 9 construct, 3 indexNode, 9 builtinCall (including 3 to the serializer's own helper), 14 infix, 13 pointerBuiltin and 2 variadicBuiltin. The exact std syntax count is 133 string properties, 44 other properties and 1 method. That is 133/178, roughly 75%. These are static sites including factories, not an export count.

For orientation, here are isolated expression groups minified with esbuild and compressed separately. The harness exports an array of the matching expressions with free identifiers intact. The call dispatch and binary signature rows are whole function expressions. These numbers include a small array/export overhead, ignore surrounding dictionary sharing and overlap. Do not add them to estimate bundle savings.

|Shape|Sites|min / Brotli|
|---|---:|---:|
|std records with string codegen|133|26687 / 3402|
|dualImpl GPU dispatch including conversion and folding|1|798 / 416|
|tryConvertSnippet calls|21|1147 / 267|
|builtinCall helper invocations|9|482 / 226|
|builtin call tuples|12|840 / 293|
|binary signature factory including unification|1|685 / 331|
|convertToCommonType invocations|8|476 / 191|
|binaryOp invocations|9|535 / 184|
|binary tuples|15|1199 / 379|
|unary tuples|4|239 / 141|
|literal tuples|10|420 / 128|
|member tuples|5|309 / 152|
|index tuples|7|480 / 208|
|returns|7|213 / 102|

## What actually broke

I reviewed the six review files against the generation, std, cache-key, purity and review-fix journals. Count distinct findings, not test cases or retests. Rounds 1–5 have 14 + 15 + 12 + 12 + 12 = 65 numbered confirmed findings. Round 6 adds four lettered groups including two spelling/order issues.

**Strict structured generator count.** Zero confirmed examples of a producer transposing tuple slots, directly writing a wrong result tag or giving a structured operator the wrong child category. One confirmed conversion bug, R4.5. A changed target list reused a cached choice and returned f32 where i32 was required. The cache needed to compare target members. A single conversion function already existed.

**Including sharing.** Three more reviewed cases reused generated nodes with incompatible context. R1.1 captured per-module binding numbers, R2.8 shared log code across decoding contexts, R4.2 reused a GLSL-specialized function for WGSL. That makes four reviewed producer findings under this broader definition. The separate cache-keys journal adds two reproduced cases, varying locations and a logging lazy reused across roots. Six including those. The lazy returned a cached result referring to a specialized helper. Counting only directly cached declarations would exclude that lazy. Tests reproduce both. Scope here excludes missed replay on otherwise correct nodes, stale name hints, raw token/name binding, malformed text, target printers, and invalid input for which no node was produced (e.g. R1.13). R1.5/R2.3 missed a break inside raw text while pruning, a consumer/control-flow issue. R2.1 is nested emission/numbering, not a second R1.1.

**Keep parser figures separate.** R1.8 lost abstract composite basis, R1.9 rounded literal payloads, R2.11 sent void snippets to expression grammar, R5.12 typed an unresolved sibling as void. R2.9 copied binding keys on cached lowering. R1's parser fix journal also records nested-array inference and pushing a conversion into its input. These justify a shared validator after lowering. They are outside the structured producer count. The gen-expr journal's accidental re-boxing of IR as a JS value and std journal's fixed arrayLength abstractInt in an i32 wrapper are representation hazards. Neither was a confirmed wrong index-1 assignment in a review.

## Fault injection

Each fault is one source change. For builders it is applied before extraction, so the bad input reaches the new emitter. For rows with a single builtin name, fault 10 changes that name or the generated lowering name. I measured ten variants × ten faults plus controls with the TypeScript service on the affected files and an executable test-mode probe. The probe includes scalar and aggregate parameters, indexing, negation, mixed numeric conversion, assignment and a return of a known constant. The reference additionally ran the real package Vitest suite once per fault with first-failure stopping. Only the survivor needed a whole-workspace run. I did not repeat all 100 mutant unit suites.

|#|Fault|v1 TS|First reference test to kill it|Probe on v1|
|---|---|---|---|---|
|1|arithmetic result bool|passes|compileToWasm scalar arithmetic|same WGSL|
|2|unary minus result u32|passes|compileToWasm local arrays|same|
|3|builtin result bool|passes|compileToWasm vector arithmetic|same|
|4|pass original args after conversion|passes|tgsl/typeInference generic arguments|Naga rejects sin(i32)|
|5|member gets containing struct type|passes|compileToWasm nested structs|same|
|6|swap index and base|passes|compileToWasm matrices|Naga rejects indexing a scalar|
|7|return snippet.value directly|TS2322|compileToWasm if/else|printer throws before Naga|
|8|scalar ! gets i32|passes|none, 4,896 passed|same|
|9|use lhs again as rhs|passes|link projections|changed, valid|
|10|lower sin as cos|passes|tgslFn std shadowing|changed, valid|

Base, call, data, ops, generated and bare have the same detection set. Small moves #7 to TS2345. Types catches #4, #7 and #8 statically (TS1360, TS2322, TS2322). Naga adds #6. Both dev and module reject #1–8 before printing, with no #9 or #10 rejection. In the table, all rows include #4, #6 and #7. The suite caught nine, including the two valid semantic substitutions. In particular five bad tags produced identical WGSL. The downstream Wasm tests caught four of those. Neither Naga nor an ordinary structural validator can disambiguate two well-typed choices. Keep semantic goldens and CPU differential tests. A typed overload registry can reduce the places where an error can be made without detecting an error in the registry itself.

## Removing the snippet wrapper

The syntax walk found 64 .origin and 54 .possibleSideEffects reads after excluding texture coordinates and writes. This is a property-use inventory, including copying and forwarding, not a count of decision points. Destructuring in tgsl/conversion around line 604 is additional. The facts have different lifetimes.

- **IR or JS.** Return an Expr or Stmt directly for ordinary shader code. Box JS values, schema objects, callables, deferred values, slots and captures in a distinct class or tagged object. A JS array can look exactly like a tuple. Even a bare kind number can be a JS value. Never guess from shape. Track diagnostics at the producing AST site or in error paths. A reused declaration may have many use sites.
- **Type.** Use node[1] for the actual IR type. Keep expected type on the generation stack. Resolve abstract numeric materialization explicitly at the conversion boundary. Preserve the source schema where JS overloads, loose formats or attributes require it. A reverse lookup from type node to one schema is lossy. Eliminate the two conflicting types at std/array.ts:26 by representing a known fixed length as a boxed comptime number until needed, or keeping the abstract literal and materializing it where required.
- **Origin.** A global carries address space and access. A parameter, local and const have different ownership. Walk a chain of member, dereference, single-component swizzle and index when taking an address. Combine index constness with the base for constant vs runtime immutable. Multi-component swizzles and copies are values. See tgsl/accessIndex:31, swizzle:57, data/ref:76–124, std/codegen:57, tgsl/forOfUtils:18–54 and core/slot/accessor:124. wgslGenerator:1441–1458 checks returning borrowed arguments, :1620–1718 chooses const/let, pointer aliases and origin overrides, :2271–2276 checks mutation. Keep the exceptional source ownership on scope bindings. An unchanged node can be an alias, a copied JS value or a borrowed parameter. The explicit copy path at :1191 and overrides at :1663/:1718 are counterexamples to deriving all facts from the tuple.
- **Effects.** Query possible effects at omission, duplication and reordering sites. The struct order check is at :930–958, select/ternary at :1059, void comparisons at :1249, conversion at conversion:453, argument omission at shellless:44 and iterable checks at forOfUtils:81. std/numeric:945–958 must not erase or duplicate the base of a power with effects. Use a purity bit on builtin descriptors, conservatively mark opaque calls/raw code, propagate through operands and stop at references. Reading a local does not re-execute its initializer. Do not follow a callee body per reference. Cache only expensive summaries if profiling supports it. Effects of generating code such as resource registration and logging probes are separate from effects of running shader code.
- **Measured slice.** Instrumented SnippetImpl and rsnip in test bundles. Direct assignment removed 6/547 boxes on particles (rsnip 320 → 314) and 476/19,712 on procedural (8,536 → 8,060). No assignment boxes remained. Identical WGSL, 68 fewer minified bytes and 29 fewer Brotli bytes in both slice builds. This says little about removing all expression boxes. I did not prototype replacing all JS ownership rules or all source tracking. v1's lean-generation journal estimated all wrappers at about 5.5% allocation and 4% CPU.

## Recommendation for v2

1. Give each expression producer a narrow return type. Keep one spelling for ordinary tuples with a contextual type or `satisfies`. Use a builder when it owns a semantic decision, e.g. overload selection, member lookup by actual field or indexability. Keep raw tuple construction out of public call sites for those decisions. Separate an assignable place from a loaded value, and statement-only forms from expressions. Give assignment its own statement return path.
2. Keep the existing fast conversion loop. Give each statically exported builtin a small descriptor or family factory with name, CPU function, signature rule, effect bit and optional special lowering. Keep names local so unused exports drop out. Use shared restricted, identity, reduction and pointer families. Preserve dependent rules for matrix products, select, texture overloads and atomic returns. Centralize optional-argument compaction, implicit pointers, conversion order, warning policy, abstract materialization and result selection. Return a converted argument list only from that loop. Pass its type to a private emitter. Avoid exposing a separate return-type choice. A handwritten internal lowering still needs validation. No evidence that generating boilerplate or shipping another global signature lookup pays for itself.
3. In wgsir/meta.ts specify tag, arity, optionality, slot category, result-bearing position, declaration identity edges, list and nested record edges, and handling of raw holes. Declare which operands need a place. Keep scalar/vector basis, opaque external types and module-local numbers explicit. Distinguish references from owning edges. Finalize deferred parameters, locals and AutoStructs before validation or publication. Keep construction drafts private. Never patch already published nodes with per-resolve numbers. Key reusable code on target, signature contents and relevant context. Replay recorded dependencies.
4. In tests validate finished modules at generation and after lowering. Visit each declaration definition once, check each use edge in its own scope, and reject illegal cycles while allowing legal identity edges. Check operand types, result relations, legal conversions, bindings, return vs enclosing function and builtin arity from the same semantic rules. Keep Naga for standalone WGSL and an independent CPU or expected-result check for valid but wrong programs. Check the lit surface periodically with both bundlers. Use direct build-time guards or a test-only entry if a shared constant survives minification.

## Hurdles and checks

- pnpm install and the reference package builds succeeded. The sandbox prevented Chromium launching. The first suite attempt had 18 failed files. With local WebGL access the unchanged suite passed. No snapshots updated. The root command used the brief's non-browser selection, excluding individual examples and limiting workers to five.
- Each final row passed package tsc --noEmit and the full reference suite, **301 files, 4,896 passed, 2 skipped**. See ref.test, suite.log, suite2.log and suite3.log. The first builder used an optional trailing boolean as a required argument, phony assignment may omit lhs, and a generic operator helper could not prove binary arity. I fixed those diagnostics and replaced a brittle operator substitution that missed two infix calls. Early failed logs are superseded by reruns.
- The initial eager validator failed 68 tests, recorded in dev.test. resolutionCtx:380 temporarily uses undefined as the type of an inferred entry parameter. Member access precedes completion. Final DEV checks defer that edge, verified in recheck/dev.test. The module check passed directly. Rerunning the corrected DEV bundles gave identical sizes and executable benchmark code (only source path comments differed). Corrected fault checks and formatted sources are under recheck.
- Ran 10 package mutation runs and one surviving mutant through the workspace suite. Ran TypeScript diagnostics and an executable probe for every variant/fault pair with control, and Naga on each produced probe. Rechecked base and DEV after the deferral. No GPU for these probes. Full timing, lit bundle and allocation checks described above. No exhaustive WGSL checker, full-library migration, browser project, individual docs examples or tests of the variants combined.
- Node syntax and oxfmt checks passed for all six scripts. The repository excludes Markdown here from oxfmt, so the README was checked by hand. The repo lint settings skipped this docs directory. A relative config attempt failed URL resolution. Explicit standalone Oxlint defaults checked all six with zero warnings or errors. git diff --check passed.

## Where the brief or plan was wrong

The reference already implements the essential typed call path, most of the std shorthand, operator dispatch and several small builders. Rebuilding them wholesale would target the wrong failure modes. The reviewed producer failures cluster at cache boundaries. Neither a per-kind helper nor a validator catches an internally consistent but contextually stale graph. A finished graph is also a poor place to recover every JS ownership fact. Retain the few source-only facts on bindings. Finally, validation on every allocation is too early for this generator, even with perfectly valid input. A module boundary gives a stronger invariant with less production code.

