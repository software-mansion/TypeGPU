# What should replace TypeGPU resolution namespaces?

**Recommendation** — Make the unit of reuse a generated module with explicit exports and resource requirements. Link modules into an ordered declaration table. For Three, intern those records incrementally and let the builder install them on demand (D2). For pipelines, link the whole program once and select outputs from the finished plan (D1). Both use the same linker. Keep an append-only API as an optional view for consumers that really concatenate chunks.

**Evidence and scope** — Local observations below are from checkout `23df8e109` and the installed Three 0.181.2. External observations refer to the specific documents or source revisions linked in their rows. “Batch” describes the cited interface, without claiming that no other interface exists. I inspected sources, with no benchmark or runtime validation of my own. All designs, scores, risk estimates and proposed contracts below are judgments or hypotheses, not existing APIs or measured results. I rely on no memory-only implementation claims. Explicit unknowns are marked **unverified**.

## What the branch actually needs

* [The IR](<repo>/packages/typegpu/docs/ir.md), [port contract](<repo>/packages/typegpu/docs/ir-port.md) and [report, Architecture through Steps 3–4 and Hurdles/Open problems](<repo>/packages/typegpu/docs/ir-report.html:432) separate generation from printing. A reference is the declaration node. A schema node can change its name hint on a later read. [Module](<repo>/packages/typegpu/src/wgsir/index.ts:832) also has optional `fixedNames`. [resolveToIR](<repo>/packages/typegpu/src/core/resolve/tgpuResolve.ts:317) returns only the module, possibly already lowered. [Root collection](<repo>/packages/typegpu/src/core/resolve/moduleRoots.ts:40) and [array input](<repo>/packages/typegpu/src/core/resolve/tgpuResolve.ts:257) do not provide a one-to-one item → export manifest. A layout can expand to several roots. A template can refer to an item without listing it as an ordinary root.
* [Public docs](<repo>/apps/typegpu-docs/src/content/docs/apis/utils.mdx) promise ordered chunks, collision avoidance and omission of prior declarations. [Namespace](<repo>/packages/typegpu/src/core/resolve/namespace.ts:10) combines specialization caches, lazy results, logging, shell-less function identity and [flatten state](<repo>/packages/typegpu/src/wgsir/target.ts:25). [Generation](<repo>/packages/typegpu/src/resolutionCtx.ts:1467) pushes a claim, re-reads schemas, collects probes, allocates groups and automatic bindings afresh, then lowers. [Nested tests](<repo>/packages/typegpu/tests/resolve.test.ts:443) make emission depend on which objects an ancestor reached before reentry. [Binding tests](<repo>/packages/typegpu/tests/resolve.test.ts:1613) cover a non-emitting prepass followed by a fresh allocation. That does not make two already printed group-0 declarations safe to concatenate.
* **Pipelines already batch here.** [Render](<repo>/packages/typegpu/src/core/pipeline/renderPipeline.ts:861) resolves vertex then fragment under the same varying assignment, with auto-fragment inputs derived from vertex output. [Initialization](<repo>/packages/typegpu/src/core/pipeline/renderPipeline.ts:987) calls `resolve(this, …)` once, then supplies one shader module to both stages. [GLSL](<repo>/packages/typegpu-gl/src/glsl/stages.ts:106) already shares a naming pass across two complete outputs. Its [flattener](<repo>/packages/typegpu-gl/src/glsl/flattener.ts:149) records dependencies for reuse per output. Separate stage generation below is an additional capability. Preserve the existing batched fast path.
* **Three needs synchronous inspection and deferred installation.** [getNodeType](<repo>/packages/typegpu-three/src/typegpu-node.ts:207) can reach the generate-stage data before `generate`. It resolves, resolves an identifier template, then searches accumulated declarations for the parser. The object called `priorCode` actually receives **all** new code, including the requested function when new. The parsed function supplies type information. [generate](<repo>/packages/typegpu-three/src/typegpu-node.ts:316) builds dependencies and this code node, writes bridge assignments via another template, then returns the identifier or call. Do not separately install a function twice. Conversely, first inspecting A must not deprive B of their shared helper if A never builds. That last failure mode is a test hypothesis, **unverified** on this branch.
* [Accessor reads](<repo>/packages/typegpu-three/src/typegpu-node.ts:502) traverse TSL during analysis, then really call `node.build` during generation, sometimes reentering TypeGPU. Direct reads can embed builder-specific strings. A bridge needs a private variable and a use-site assignment. [Tests](<repo>/packages/typegpu-three/tests/typegpu-node.test.ts:75) include nested traversal and caught inner errors. Rejecting all nested calls would break this consumer. A dependency first seen transitively must still be inspectable later. The same applies to the host dependencies of a cached helper.

## Prior art

Each row identifies the composition unit, duplicate rule, timing of name choice, extent of incremental operation and final-name channel. Links point to the evidence for that row.

| System and unit | Duplicate rule and timing | Incremental behavior | How callers refer to the result |
|---|---|---|---|
| Classic [ELF symbols](https://gabi.xinuos.com/elf/05-symtab.html), [relocations](https://gabi.xinuos.com/elf/06-reloc.html), [groups](https://gabi.xinuos.com/v42/elf/03-sheader.html) | Object-local symbols can repeat. External spellings exist before link. Strong definitions normally conflict, a global beats a weak definition, COMDAT chooses a group by signature, without proving byte equality. Relocations identify the symbol and patch site. | The linker resolves locations after collecting inputs. [MSVC incremental linking](https://learn.microsoft.com/en-us/cpp/build/reference/incremental-link-incrementally) keeps an .ilk database and room for changes, can patch or relink the image. This is a separate implementation example. | Code references a symbol via relocation. Inspect retained names with [nm](https://sourceware.org/binutils/docs/binutils/nm.html). No need to know a private helper’s address when creating the object. |
| LLVM [Module and Linker](https://llvm.org/doxygen/classllvm_1_1Linker.html), [selection](https://llvm.org/doxygen/LinkModules_8cpp_source.html), [IRMover](https://github.com/llvm/llvm-project/blob/main/llvm/lib/Linker/IRMover.cpp#L458) | Within IR, references are values. Across modules, nonlocal globals match by name, linkage and COMDAT rules. Colliding locals can be renamed while preserving external names. | `Linker(Dest).linkInModule(std::move(src))` repeatedly updates one destination. Failure can leave it modified. No string delta. | Look up a surviving export in the [destination module](https://llvm.org/doxygen/classllvm_1_1Module.html) with `getNamedValue` and read its name. The API returns error status, no source-to-destination private name table. |
| [ThinLTO](https://clang.llvm.org/docs/ThinLTO.html), bitcode plus summaries | Combined summary index drives selective cross-module importing. Promoted locals can have [module-derived suffixes](https://reviews.llvm.org/D128863). The summary index is distinct from a cache of compiled objects. | Optional backend cache for incremental rebuilds, still a new link. | External symbols survive according to link visibility, private promoted spellings are compiler details. |
| [SPIRV-Tools linker](https://github.com/KhronosGroup/SPIRV-Tools/blob/main/source/link/linker.cpp), binary modules | Shift result IDs, merge, [deduplicate types, capabilities and decorations](https://github.com/KhronosGroup/SPIRV-Tools/blob/main/source/opt/remove_duplicates_pass.cpp), match `LinkageAttributes` imports/exports by string and check compatibility. Default rejects duplicate strong exports. `LinkOnceODR` has separate selection. Entry conflict key includes execution model and name. | [Library and partial linkage](https://github.com/KhronosGroup/SPIRV-Tools/blob/main/tools/link/linker.cpp) allow subsequent links with preserved exports or unresolved imports. Output IDs can be compacted. | Use the entry name/model in `OpEntryPoint` or a retained library export. [Link](https://github.com/KhronosGroup/SPIRV-Tools/blob/main/include/spirv-tools/linker.hpp) yields a binary, with no stable input-ID contract. |
| [Naga Module](https://docs.rs/naga/latest/naga/ir/struct.Module.html) and [WGSL writer](https://github.com/gfx-rs/wgpu/blob/trunk/naga/src/back/wgsl/writer.rs) | Arena handles within one module, unique arena for types, ordinary arena for functions. The writer resets a `NameKey` table and [Namer](https://docs.rs/naga/latest/naga/proc/struct.Namer.html), sanitizes and suffixes conflicts. | Build IR and then write a module. Handles are scoped to their arena. | [WGSL write_string](https://docs.rs/naga/latest/naga/back/wgsl/fn.write_string.html) gives text. [GLSL ReflectionInfo](https://docs.rs/naga/latest/naga/back/glsl/struct.ReflectionInfo.html) exposes selected mappings such as global handle → uniform name. |
| [naga_oil Composer](https://docs.rs/naga_oil/latest/naga_oil/compose/struct.Composer.html), [composition](https://github.com/bevyengine/naga_oil/blob/master/src/compose/mod.rs), [derived module](https://github.com/bevyengine/naga_oil/blob/master/src/derive.rs#L925) | Register importable modules by name. Imported items get a decoration containing Base32 of the module name. Function import reuses a handle by decorated name. Module variants key on effective shader definitions. | Register dependencies first, reuse variants, compose final Naga IR. [Bevy 0.16.1](https://github.com/bevyengine/bevy/blob/v0.16.1/crates/bevy_render/src/render_resource/pipeline_cache.rs#L192) uses this path. [Bevy main](https://github.com/bevyengine/bevy/blob/main/crates/bevy_shader/src/shader_cache.rs) also warrants checking by version, the inspected source calls `wesl::compile`. | `Composer::decorated_name` computes the IR spelling. A subsequent backend naming pass still matters. |
| [WESL imports](https://wesl-lang.dev/spec/Imports), [conditions](https://wesl-lang.dev/spec/ConditionalTranslation), JS `wesl@0.7.31` [binding](https://unpkg.com/wesl@0.7.31/src/BindIdents.ts) and [manglers](https://unpkg.com/wesl@0.7.31/src/Mangler.ts) | Conditions filter eligible declarations. Bind references to declaration objects, track known declarations and global names per link. Keep valid root spellings. Imported names default to minimal suffixing, or choose underscore-count path encoding, length-prefixed components or a custom callback. | [Runtime link](https://wesl-lang.dev/docs/JavaScript-Runtime-Linking) accepts sources or a resolver, libraries and conditions. [Linker](https://unpkg.com/wesl@0.7.31/src/Linker.ts) can reuse parsed modules but produces a complete result for each configuration. | `(await link({weslSrc, rootModuleName, conditions, mangler})).dest` gives text with [source map on the result](https://unpkg.com/wesl@0.7.31/src/LinkedWesl.ts). Record choices in the mangler or inspect `bindings.mangled` in a transform. [Rust result](https://docs.rs/wesl/latest/wesl/struct.CompileResult.html) also exposes used items. |
| [wgsl-linker 0.5.0-d1](https://unpkg.com/wgsl-linker@0.5.0-d1/src/Linker.ts), imported elements | [Traversal](https://unpkg.com/wgsl-linker@0.5.0-d1/src/TraverseRefs.ts) uses a seen set over module path, element name and import arguments. Choose a free suffix, rewrite definitions and references. | [Registry](https://unpkg.com/wgsl-linker@0.5.0-d1/src/ModuleRegistry.ts) accepts modules over time. `link(moduleName, params)` returns one string. | Root code uses local import names. Internal reference renames drive rewriting. The string API does not expose a rename map. |
| [wgsl_reflect](https://github.com/brendan-duncan/wgsl_reflect#readme), finished WGSL | Reads spellings from the input. No conflict resolution or cross-module symbol identity in this reflection operation. | Inspect or update from source, no emission delta. | `entry`, `functions`, `getFunctionInfo(name)`, `FunctionInfo.calls`. Useful for testing the result. Parsing text cannot recover which of two identically hinted JS objects supplied it. |
| [Slang modules, entry points and components](https://docs.shader-slang.org/en/latest/compilation-api.html), [IR linker](https://github.com/shader-slang/slang/blob/master/source/slang/ir-passes/slang-ir-link.cpp#L1339) | Candidate IR definitions grouped by mangled linkage name. Target capabilities influence selection, then export over import and definition over declaration. Compose, specialize and satisfy requirements before final target code. | A session caches modules and target output. Define configurations constrain reuse. Link a composite, request code per entry/target. | [API](https://github.com/shader-slang/slang/blob/master/include/slang.h) has `findEntryPointByName`, `renameEntryPoint`, entry reflection with `getNameOverride`, and indexed `getEntryPointCode`. [Layout reflection](https://docs.shader-slang.org/en/stable/external/slang/docs/user-guide/09-reflection.html) gives bindings. Private helper spelling need not be public. |
| Three r181 [Node](https://github.com/mrdoob/three.js/blob/r181/src/nodes/core/Node.js), [NodeBuilder](https://github.com/mrdoob/three.js/blob/r181/src/nodes/core/NodeBuilder.js), [CodeNode](https://github.com/mrdoob/three.js/blob/r181/src/nodes/code/CodeNode.js), [FunctionNode](https://github.com/mrdoob/three.js/blob/r181/src/nodes/code/FunctionNode.js) | Default node hash is UUID. `getDataFromNode` selects a cache, stage and possible sub-build. Global code nodes use the builder’s global cache. `getCodeFromNode` creates one `nodeCodeN` slot in that data. Fresh `code(s)` or `wgslFn(s)` objects with identical strings have no content dedup guarantee. | Includes build first. Native-function includes are converted to their function nodes. Setup, analyze, generate and final assembly. `getCodes(stage)` concatenates recorded slots. Keep a canonical include node for each declaration. | `FunctionNode` caches parsing, uses an explicit parsed name if present, otherwise the slot name, calls `getPropertyName` and renders the function using that spelling. Property output returns the spelling. Equal explicit names on different nodes are hazardous. |
| [Babylon NodeMaterialBuildState](https://github.com/BabylonJS/Babylon.js/blob/master/packages/dev/core/src/Materials/Node/nodeMaterialBuildState.ts#L518), blocks and includes | `_getFreeVariableName` uses shared per-prefix counters. `_emitFunction` stores first code by name. Include key combines include name, store key and optional define. | Blocks contribute strings during build. Final assembly walks stored functions. | Block keeps the allocated string or specified function name. Distinct substitutions need distinct keys. |
| [Use.GPU shader](https://usegpu.live/docs/reference-library-%40use-gpu-shader), `@use-gpu/shader@0.21.0` [bundle](https://unpkg.com/@use-gpu/shader@0.21.0/mjs/util/bundle.mjs), [bind](https://unpkg.com/@use-gpu/shader@0.21.0/mjs/util/bind.mjs), [link](https://unpkg.com/@use-gpu/shader@0.21.0/mjs/util/link.mjs) | Graph of parsed modules, libraries and dynamic links. Visited by bundle key, which can fall back to hash. Binding mixes keys/hashes of dependencies and definitions. At link, non-main non-global symbols get allocated prefixes, with preassigned virtual namespaces respected. AST rewrite applies renames and shaking. | Parse cache and bindable bundles support reuse. `linkBundle(main, links, defines)` returns the linked string. | Main names and designated globals stay accessible. Import/link references rewritten internally. The module hash is **not** the emitted prefix. |
| Shady [module](https://github.com/shady-gang/shady/blob/54f58648f055a2262adfe825837d430c19071f98/src/shady/ir/module.c#L109), [C](https://github.com/shady-gang/shady/blob/54f58648f055a2262adfe825837d430c19071f98/src/backend/c/emit_c.c#L233) and [SPIR-V](https://github.com/shady-gang/shady/blob/54f58648f055a2262adfe825837d430c19071f98/src/backend/spirv/emit_spv.c#L167) emitters | Named exports reject conflicting nodes by assertion. Backend dictionaries map IR nodes to emitted terms/types or IDs. C function naming prefers exported names, otherwise uses a node-ID suffix and legalizes the result. | Demand emission and lookup during **one** backend invocation. Cross-invocation append support **unverified**. | `shd_get_exported_name` for interface names. Emitter looks up terms or IDs for internal references. |
| [Emscripten dynamic linking](https://emscripten.org/docs/compiling/Dynamic-Linking.html), main and side Wasm modules | [Loader](https://github.com/emscripten-core/emscripten/blob/main/src/lib/libdylink.js) tracks loaded libraries by name and handle. Global symbol resolution and [GOT entries](https://github.com/WebAssembly/tool-conventions/blob/main/DynamicLinking.md) use symbol strings. | Load at startup or later with `dlopen`. Additional table slots can be installed while running. This requires indirection unavailable in a previously returned WGSL string. | `dlsym(handle, name)` resolves an exported symbol at runtime. |
| Rollup scope hoisting, [module loader](https://github.com/rollup/rollup/blob/master/src/ModuleLoader.ts#L440), [chunk](https://github.com/rollup/rollup/blob/master/src/Chunk.ts), [deconfliction](https://github.com/rollup/rollup/blob/master/src/utils/deconflictChunk.ts) | Resolved module ID indexes modules. Variables represent bindings. Included top-level bindings from many modules share a chunk. Choose safe render names against used and forbidden names, handle imports per format, then deconflict nested scopes. | [Reuse build cache](https://rollupjs.org/configuration-options/#cache), generate fresh output chunks. Names can change when composition changes. | [Chunk exports and per-module renderedExports](https://rollupjs.org/javascript-api/) describe published names. Internal variable render names may differ. The closest model for link-time naming with independent public handles. |

**Transferable choices.** Export handles, specialization identity, final spelling and placement in an output are four separate facts. A host that needs private names can ask for handles to those declarations explicitly. No hash or prefix tells an independent producer whether someone else installed a definition. If A and B independently print every dependency, their shared H appears twice. If both omit H, either alone fails. Exactly-once output needs a shared sink, a predetermined owner with an import contract, or a later link.

## Proposed common contract

These rules apply to the sketches unless a row explicitly trades one away. `compile`, `link` and friends below are illustrative TypeScript, not proposed stable exports. A “piece” means a generated module plus the metadata needed to link it.

1. **Identity.** A short-lived generation context interns a completed specialization by item, shell/argument types and observed slot values, including stage, language and varying assignments when read. Pin root/log generator, generator configuration and host environment per context. Use the same context to generate pieces intended to share definitions. Two unrelated contexts may have different function nodes for the same JS object. Link by node identity within a context, explicit shared import/export tokens across contexts. Distinct nodes with identical text remain distinct unless deliberately interned. Reject ambiguous duplicate export keys. A stable key must include specialization and resource identity. Keep a reference from each requested export to its actual declaration through lowering, including a sub-key for a raw fragment that splits. Reject ambiguous requests for a single name. Anonymous declarations remain reachable.
2. **Generation results carry requirements.** Retain explicit roots, ordered template parts, enables, external/fixed names, logical layout IDs, pinned indices, resource and access descriptions, stage uses, immediate, logging and host dependencies. Recompute graph-derived facts by walking the final closures. Effects of folded nodes, `declare`, lazies, host reads or a log site can fall outside ordinary reachability. Preserve those explicitly on the owning piece or specialization, even on a hit. Decide and test the folded-helper policy before deleting probes. No linking design makes arbitrary effectful JS memoizable. Capture hints at planning time, then freeze spellings. A prepass does not reserve them.
3. **Plan across the program.** Compute varying locations before stage-sensitive generation. Union layout requirements by identity, reject incompatible pinned slots or resource types, reserve explicit groups first, allocate one automatic catch-all group if needed, number distinct automatic bindings, then allocate remaining layouts deterministically. Union visibility by actual stage, preserve unrestricted cases, validate one immediate and compatible root/log resources. Produce both the attribute → number table and matching host layout/resource metadata. See [bindingUse](<repo>/packages/typegpu/src/core/resolve/bindingUse.ts:12). A pair of independently numbered `Module.bindings` maps lacks pinning, resource and visibility facts. Never merge by integer or overwrite shared IR. Prelinked objects with only physical bindings must declare a fixed ABI or be rejected. For streams, pin all committed numbers, allocate new free ones, fail a late conflicting pin before mutation, finalize host layouts only when complete.
4. **Plan names once per target and interface.** Reserve keywords, builtins, host names, fixed external identifiers and known raw identifiers first. Snapshot a stable order of roots and dependencies, use per-hint counters, avoid shadowing referenced globals in locals. Strict output reproducible for identical ordered inputs. Order independence requires stable tie-break keys, including for indistinguishable anonymous roots. Random mode is opt-in. Late fixed collisions in streams fail, never silently rename earlier references. Keep opaque raw fragments atomic unless parsed, require explicit reservations for opaque host names. Use one lowering policy per link, no mixed raw/parsed state. Preserve GLSL-only helpers, combined samplers, stage wrappers and legal names. Share the discovery and naming algorithm across targets, not a literal identifier table across WGSL and GLSL.
5. **Install per destination.** A joined WGSL shader gets one declaration closure. Independent vertex and fragment strings each include shared definitions using one agreed naming and layout plan. Keep directives in a separate preamble. [WGSL requires directives before declarations](https://www.w3.org/TR/WGSL/#directives). A late `enable` needs a header sink or an error. Ordered template tails are returned for each request even when its declaration delta is empty. Expose a full record on repeat. A record's dependencies alone do not capture extra module roots, so retain a per-request closure including those roots. Only publish validated records after successful printing. Host mutations made inside arbitrary callbacks cannot be rolled back by TypeGPU.
6. **Reentrancy.** Generate each independent child to completion before entering a synchronous, callback-free link commit. The outer link reads the latest committed table only after generation returns. In particular, if the outer generation has completed H and then asks for a child using H, the child may immediately link H and own its first installation. A later outer use refers to that same record. If H is still in progress, that edge is a cycle. A nested completed child may commit first, remains valid on outer failure, and contributes nothing on its own failure. Never pull incomplete ancestor declarations from a cache. Same active specialization is diagnosed as a cycle. Distinct completed children can share interned nodes. If a parent needs a child symbol, keep a handle or explicit module edge through printing. A nested string snapshot without that edge belongs to a separate scope. Reject reentry during a mutable commit. Immutable snapshot APIs instead fork and merge explicitly. This intentionally drops the old rule based on which ancestor happened to touch H first.

## Twelve designs

Sketch notation: `g` is the explicit generation context above, `f` a wrapped function, `V` and `F` separately generated stage pieces under a common varying assignment, `t` the target. `pair` requests two complete stage views of one interface. `parse` parses just the selected record, with the current void adapter on WGSL. `mount` builds canonical includes for a request's dependency closure, including the selected definition exactly once. `deliver` parses and mounts at their respective lifecycle points. Helpers stand for adapter code, not additional existing TypeGPU APIs.

### D1 · First-class modules and one final link

```ts
const A = g.module({ shade: f }), B = g.module({ tint })
const p = link([A, B], { target: t })
deliver(p.export(A.exports.shade))                 // Three after collection
const stages = link([V, F], { target: t }).pair(V, F)
```

Immutable pieces hold exports and symbolic requirements. One transient plan holds names, bindings and order. Generate at different times, link once per scope. Link again for a new snapshot. Three must collect first or supply type/signature metadata before closing the graph. Good library boundary.

### D2 · A declaration table with host-owned installation

```ts
const catalog = declarations({ target: t, generation: g })  // per stage
const r = catalog.describe(f)                               // full closure
parse(r.entry.code)                                         // even on reuse
mount(r, builder)                                           // only at generate
const stages = declarations({ target: t }).plan([V, F]).pair(V, F)
```

Append completed records `{id, node, name?, code, deps}` to a catalog with stable names and layout allocations. No global emitted bit. `describe` returns entry, extra roots, host uses and directives even when unchanged. Canonical Three code nodes own placement. Repeated description is safe. For a sealed pipeline the table is built in batch. Track target-generated helpers as records too.

### D3 · Explicit delta emitter

```ts
const out = emitter({ target: t, generation: g })
const x = out.add(f)                          // { entry, delta, header, uses }
parse(x.entry.code); installNow(x.delta)
const plan = planInterface([V, F], t)
const v = plan.emitter().add(V), frag = plan.emitter().add(F)
```

One object owns committed records, emitted set, assignments and preamble. `add` commits a dependency-first delta atomically, repeats return the original entry and empty body. Needs a guaranteed sink at add time. Three must use non-consuming inspection or install immediately into a persistent stage sink, as type queries may not build. Independent stage emitters inherit a common plan. One emitter suffices for concatenation. Separate generation from the commit lock.

### D4 · Stateless deterministic names and keyed fragments

```ts
const id = stablePathOrDigest
const x = encode(g.piece(f), { id, abi, target: t })
parse(x.entry.code); stage.putOnce(x.fragments)
const v = encode(V, { id, abi, target: t }), frag = encode(F, { id, abi, target: t })
```

No persistent naming state. Require globally stable qualified paths plus variant keys, or hash canonical structure and transitive captures. Host owns fragment union and predetermined layout ABI. Check full equality on digest collision and reject unequal payloads or conflicting identities. Distinct mutable globals must keep distinct IDs. Good for distribution, poor for anonymous closures.

### D5 · User-owned prefixes and library ownership

```ts
const lib = publish("common", [helper, Struct], abi)
const x = scoped("water", g.piece(f), { imports: [lib], target: t })
deliverTogether(lib, x)
const stages = [scoped("vs", V, { imports: [lib], target: t }), scoped("fs", F, { imports: [lib], target: t })]
```

Caller allocates disjoint, sanitized prefixes, assigns shared declarations to a common library and provides bindings. `deliverTogether` includes each provider once and exposes export names. Each stage includes its required library. Unlisted common state risks duplication. Detect collisions after escaping. Nested scopes derive child prefixes explicitly.

### D6 · Host-provided symbol allocator

```ts
const host = stageSymbols(builder, stage)
deliver(render(g.piece(f), { target: t, name: host.intern, layout: host.layout }))
const shared = pipelineSymbols([V, F], t)
const stages = [V, F].map(m => render(m, shared))
```

Host owns identity → spelling, reservations, binding plan and installed records. Renderer validates returned identifiers and uniqueness. Use a staged allocator with commit/abort and no recursive rendering from the callback. A callback returning a spelling alone cannot establish that the code was installed. Three needs an adapter, its native node slot API is not a general symbol allocator.

### D7 · Global name-free generation cache, fresh naming per build

```ts
const a = cachedIR(f, env)                      // weak cache, no names
deliver(link([...stage.pieces, a], { target: t }).export(a.fn))
const stages = link([cachedIR(vertex, ve), cachedIR(fragment, fe)], { target: t }).pair()
```

Global cache for provably pure specializations only. The host retains input pieces, relinks a closed set and replaces prior snapshots. Three must delay installation or pin published names. Key every semantic input, isolate impure lazies and builder reads, return facts on hits. Root-bound log code needs partitioning or symbolic lowering. This is an optimization orthogonal to composition, deliberately scored as a complete cache-plus-relink strategy.

### D8 · Explicit extern manifests and functional extension

```ts
const x = extend(manifest, g.piece(f), { target: t })
manifest = x.next; parse(x.entry.code); installNow(x.delta)
const base = interfaceManifest([V, F], t)       // names and ABI only
const stages = [extend(base, V), extend(base, F)]
```

Caller passes immutable definitions already provided, names, ABI, header requirements, record lookup and revision. A preassigned name alone never suppresses a declaration. A supplied definition needs validated target, identity and signature. Keep source records for later Three parsing. Siblings extending the same base must rebase before concatenation. An empty provided set per stage prevents missing shared definitions.

### D9 · Lazy per-declaration printing

```ts
const scope = plan(allPieces, t)
const h = scope.handle(f)
parse(h.print()); mountLazy(h, builder)
const stages = [scope.materialize(V), scope.materialize(F)]
```

Plan names and bindings eagerly, memoize declaration printers by plan, then visit only demanded closures per destination. A type query can print one record. Host retains a visited set. Nested print is a pure lookup or a cycle error. Late inputs require a new plan. Saves unused formatting at the cost of retaining IR and postponing errors.

### D10 · Three owns the graph until final assembly

```ts
const h = builderGraph.register(g.piece(f))     // analyze or setup
builderGraph.call(h, args)                      // symbolic host expression
builderGraph.finish(t)                         // flatten before final strings
const stages = pipelineGraph(V, F).finish(t)
```

A builder plugin retains handles, signature metadata and call sites. One finalization chooses all spellings, emits includes and fills host expressions. Nested calls just add edges until sealing. Requires a reliable hook and symbolic calls or preassigned export names. **Unverified** that stock Three offers a sufficient hook with no builder changes. Pipeline version needs no host plugin.

### D11 · Relocatable text objects

```ts
const obj = printObject(g.piece(f), t)           // chunks plus typed holes
const image = relocate([obj, ...libs], abi)
deliver(image.export(obj.fn))
const stages = relocate([printObject(V, t), printObject(F, t)], abi).pair()
```

Persist literal spans and symbolic holes for names, attributes and target helpers. Linker owns symbol selection, validation and patching. Keep local-capture constraints or reserve distinct local and global alphabets. Never replace by regex. Nested objects can be prepared independently. Requires collection or a stable ABI before Three receives text. Enables reusable preprinted libraries.

### D12 · Explicit collection transaction with typed tickets

```ts
const tx = collect(t)
const h = tx.request(f)                         // nested requests enqueue too
const result = tx.finish()
deliver(result.get(h))
const stages = collect(t).requestStages(V, F).finish().pair()
```

Transaction owns work queue, root tickets, generation cache and temporary graph. No observable names inside the transaction. An inner request returns a ticket and failures abort the whole transaction. An independent nested transaction gets an independent scope. Simpler lifetime than persistent modules, but a synchronous Three callback cannot consume a pending name. Requires precollection or a signature-only query.

## Evaluation

Scores from **1** (poor or requires redesign) through **3** (usable with constraints) to **5** (natural fit). Higher is better, including cost. **S** sequential and nested semantics, **O** visible ownership, **T** stock Three including early inspection, analyze/generate, both backends and exactly-once placement, **P** separately generated stages with shared names and layout, **D** determinism, **B** small bundle, **R** runtime and memory, **X** net machinery removed, **M** migration from `names: ns`, **F** future reuse. B/R are qualitative estimates relative to the branch. Scores assume valid inputs and the contracts above. T and P are separate gating criteria, so a summed score would obscure failures.

| Design | S | O | T | P | D | B | R | X | M | F | Decisive cost or benefit |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|---|
| D1 modules + link |5|5|3|5|4|4|5|5|3|5|One walk and output projections. Three needs a collection boundary. Natural precompilation unit.|
| D2 catalog + host |5|5|5|5|4|4|4|4|4|5|Stable direct lookup, no missed include after a type-only query. Retains code/edges and host nodes per build.|
| D3 emitter |4|5|3|4|4|4|5|3|5|3|Only new records printed. Early delivery commits too soon without a separate sink. Late ABI conflicts.|
| D4 stable IDs |4|4|3|3|5|2|2|3|2|5|Strong reproducibility given stable input IDs. Hashing, collision checks and resource ABI cost. Portable artifacts.|
| D5 prefixes |4|5|2|3|4|5|4|4|2|3|Little runtime logic. Requires manual ownership, explicit shared library and layout coordination.|
| D6 callback |3|4|4|4|3|4|4|3|3|4|Fits hosts with allocators. Callback order and rollback become host concerns.|
| D7 global cache |3|2|2|4|3|2|3|2|3|5|Potential generation wins offset by invalidation, retained contexts and repeated linking.|
| D8 extern manifests |4|5|3|4|4|3|3|3|4|5|Good across compilation boundaries. Copying, stale manifests and branch reconciliation add work.|
| D9 lazy printing |4|5|4|5|4|3|3|4|3|4|Inspection is cheap after planning. Closures retain graph, late input invalidates the plan.|
| D10 host graph |4|5|2|5|4|2|4|4|1|5|Host can optimize across nodes. Needs deep builder integration and a finalization point.|
| D11 relocatable text |4|5|3|5|4|2|3|3|2|5|Portable preprinted objects and cheap patching. Must maintain relocation data for every target.|
| D12 tickets |5|5|2|5|4|4|4|5|2|3|No observable partial state. Deferred names conflict with synchronous caller needs.|

**Cost model.** For N declarations, E distinct dependency edges and L output bytes, aim for O(N + E + L) batch work with bounded-average table operations and monotonic suffix counters. D2/D3 should format each record once per target and plan. Re-expanding every transitive closure per root can be quadratic on a chain. Store direct edges and let the sink stop at installed dependencies. D7 can also become quadratic by relinking after every arrival. Avoid making a WGSL-only user import the raw parser, structural hash library, reflection or host adapter. [The branch report](<repo>/packages/typegpu/docs/ir-report.html:573) reports a 255-function linker prototype at 1.00 ms vs 1.02 ms and generation at 75–90% of a resolve. These measurements motivate retaining scoped generation reuse. They do not measure D1–D12.

### What can actually be deleted

| Current machinery | Proposed boundary and deletion condition |
|---|---|
| `ClaimedDecls`, `ClaimedNames`, ancestor claim stack, claim-only `CachedResolve.deps`, nested `addRoot` forwarding | All twelve can drop the ancestor rule **if** nested outputs are explicitly independent, linked by graph edges or deferred tickets. Ordinary dependency edges and explicit roots stay. D2/D3/D6 need commit isolation. D8 needs version checks. |
| Reserved-but-unemitted names and raw aliases | D1/9/10/11/12 have a complete plan. D2 has one named record and a separate host installation set. D3/6/8 explicitly track delivery. D4/5 still need destination deduplication. No dangling reservations from a failed ancestor. Fixing one lowering policy removes cross-policy aliases, while raw-to-multiple-record provenance stays. |
| Cache hit effects, probes on items and lazies | Changing the printer alone deletes none of these. Replace claim replay first. For pure IR, derive reachable uses from the graph, aggregate remaining explicit facts once per request. Preserve slot dependency propagation, stage transforms, schema refresh until hints are snapshotted, immediate validation, folded `declare` and logging. D7 demands the strictest context validation. |
| Generation recursion guards | Keep active-specialization checks in every design. Replace the ancestor-emission bookkeeping independently. A completed graph cycle check cannot stop JS recursion before it creates a node. **Unverified** whether keying active calls on full effective bindings is affordable or resolves all late slot reads. |
| `loggingResolves`, `loggingLazy` and per-root log generators | Root-scoped generation with one logger per cache can remove the separate partitions. A truly shared cache must exclude logging pieces, retain partitions or lower symbolic log sites to root buffers and IDs later. A name-free function can still retain the wrong buffer. |
| Three’s identifier template, linear declaration search and bridge template | Direct record and bridge handles remove these in D2. Parse the individual function once, install the closure separately. Keep accessor analysis, host-use tracking, any required void adaptation, and bridge assignment at its flow site. |

### Two recommendations and falsifiable experiments

**1. D2 for Three, implemented as a thin adapter around the linker.** The key distinction is `describe(f)` versus `install(request)`. For example, describing A → H → S and then B → H yields records S, H, A, B. Building only B installs S, H, B. Building H directly afterward returns H’s record and installs nothing. Building A last adds A. Start from the [GLSL record map](<repo>/packages/typegpu-gl/src/glsl/flattener.ts:357) and extend [FlattenedDeclaration](<repo>/packages/typegpu/src/wgsir/target.ts:11) internally with identity and direct dependencies. Keep a catalog per builder, generation environment, stage and backend. Analysis uses its own context to discover accessors, never a published declaration catalog. A query before analysis finishes can use a disposable signature probe. Seal or revalidate its return type against the actual generation environment. Cache generated host reads with their complete accessor set. Capture a nested child's exported identifier together with the include edge when embedding a TSL string. Retain the current scoped context restoration.

```ts
// Illustrative adapter. One shared CodeNode per record within an output.
function include(d: RecordDecl): THREE.Node {
  let n = nodes.get(d.id)
  if (!n) {
    n = TSL.code(d.code, d.deps.map(include))
    nodes.set(d.id, n)
  }
  return n
}
const r = catalog.describe(impl)              // done after host-dependent generation
const signature = parse(r.entry.code)         // WGSL void adaptation for parsing only
// During generate, after building accessor dependencies
for (const ext of r.enables) wgslBuilder.enableDirective(ext, stage) // WGSL only
for (const root of r.roots) include(root).build(builder)
for (const b of r.bridges) assignInFlow(b.record.name, b.value.build(builder))
return property ? r.entry.name : r.entry.name + "()"
```

`r.roots` includes the entry and explicit extra roots. Use an iterative closure walk in production. For GLSL use the stage-less target and include its synthetic dependencies. On WGSL route enables via [the builder’s directive set](https://github.com/mrdoob/three.js/blob/r181/src/renderers/webgpu/nodes/WGSLNodeBuilder.js). **Unverified** for other supported Three versions. Host-provided direct resources remain host-owned. A fresh TypeGPU-managed binding requires an integration with the host layout allocator or an explicit unsupported diagnostic. Never silently allocate over host bindings.

**Riskiest unknown** — Do early type queries, sub-build caches and reentrant host access leave a canonical include and all required bridge uses in the actual final stage? **Experiment** — Extend the [two builder fixtures](<repo>/packages/typegpu-three/tests/typegpu-node.test.ts:52) in a future prototype. A and B share H → S and one accessor. Inspect A only, build B, then expose H directly, build B twice and repeat with A/B reversed, two sub-builds, a second shader stage and a second builder. Include a caught nested failure, a successful child followed by parent failure, direct texture/sampler access, a bridge, void return and late enable. Assert one definition per required record **in the final builder strings**, no unused A, matching parsed/called identifiers, correct bridge flow, no dummy analysis code and no stale host uses. Compile WGSL and link vertex/fragment GLSL in real backends. If sub-builds duplicate definitions, retain D2 records and use one adapter-owned per-stage installation set with a single persistent code sink. If signatures depend on generation, delay publication until the real pass.

**2. D1 for pipelines and reusable libraries.** Generate both entries in one context as today, or collect stage pieces separately under the agreed interface. Preserve the resolved handles. Plan union bindings and names once, project into one WGSL module or two complete stage views. Output handles avoid depending on declaration order. Keep modules in memory initially. Serialization would need a versioned node table, symbolic imports and resource rebinding, plus target and specialization fingerprints. Raw JS identities, device objects and live closures are not portable.

**Riskiest unknown** — Can separated pieces retain exactly the same specialization identity, resource requirements and host metadata as joint generation? **Experiment** — Differentially compare the current batched render path with separately generated V/F, both generation orders and fixed link order. Include one shared struct, two colliding private hints, stage-dependent helper, pinned group 0, unpinned layouts, shared and distinct automatic resources, explicit varyings, one log helper, explicit folded root, template-only references, raw lowering, schema rename and cold/warm lazy hits. Assert consistent attribute numbers, catch-all resources, merged visibility, varying locations, unique declarations in each destination and equivalent compiler reflection. Require incompatible pins, second immediate and mixed roots to fail before publication. Compare CPU, peak retention and compressed bundle size on one-shot WGSL, repeated Three nodes and two-stage programs. If the manifest cannot preserve semantics economically, retain one batched generation per pipeline and ship just the record/projection API first.

### Migration and acceptance

* Preserve `tgpu.resolve(items, { names: 'strict' })` and random mode as one-shot wrappers. Keep the public declaration array a delta for the compatibility path. Expose full records under a separate lookup. Do not silently change the meaning of repeated templates.
* For old chunk users offer D3 over D2 with a scoped generator and one output sink. Replace `resolve([f], {names: ns})` with `stream.add(f)`, read `entry.name` directly, and assemble `header + chunks.map(c => c.body + c.tail).join('')` in request order. For true write-only streams freeze the header first. For separate self-contained results use D1 stage views. Replace speculative resolves with generation or inspection.
* Deprecate the unstable namespace. During transition isolate legacy nested behavior behind the old entry point or give an explicit migration diagnostic. Existing [nested snapshots](<repo>/packages/typegpu/tests/resolve.test.ts:638) encode behavior these designs intentionally change. Do not claim compatibility until the old path is retired. Test [failed reservations](<repo>/packages/typegpu/tests/namespace.test.ts:170), greedy collision suffixes, helper-first reuse, repeated templates, prepasses and cache hits independently. Removing the legacy implementation is what realizes the machinery savings.

