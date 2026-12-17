# Review and fuzz regression checklist

Rows 1–5 follow the 65 numbered findings in the five review files. Round six adds two semantic differences and two spelling differences. K follows cache-keys.md. P covers the parser fuzzer, the numeric follow-up and two cross-target probes in review-fixes-parser.md. F follows the nine triage rows in fuzz-cpu.md, including the secondary observations in F9.

Paths start at packages/typegpu/tests, except glslGenerator and constant, which are in packages/typegpu-gl/tests. Unmarked locations are on ir-v2-tests, with the seven migrated test files and linker contract references updated on ir-v2-tests-linker at 01048976f. “v1” locations refer to ir-linker at 23b827333. Each location has its own result. Expected failure means Vitest executed the test with it.fails. Pending means uncovered here until the named API lands. Dropped means the mechanism is absent by design. Where one finding has multiple repros, the class follows the public repro when one exists. Linker files are inventoried separately in PENDING.md. Raw function, declare and raw snippet locations use ir-v2-raw-reconcile at c8347c05a. Row 2.5 uses the tests from 01048976f checked separately against that code.


## Round 1

| ID | What broke | Class | Test and status | Notes |
|---|---|---|---|---|
| 1.1 | Cached functions reuse another resolution's bind group index | A | **Pass** `declarationNames.test.ts:227` keeps both bindings distinct when a nested request reuses a reached dependency<br>**v1 pending** `resolve.test.ts:1636` numbers bind groups per resolution when functions are reused from a shared namespace<br>**v1 pending** `resolve.test.ts:1671` numbers fixed bindings per resolution when functions are reused from a shared namespace | The completed module agrees with the layout table. The v1 prepass variants still need resolveToIR. |
| 1.2 | Explicit raw WGSL struct signatures fail even with identical types | A | **Pass** `rawFn.test.ts:589` matches structs spelled out by name inside compound header types<br>**Pass** `rawFn.test.ts:762` throws when an external struct in the header is a different struct with the same name |  |
| 1.3 | Folding fixed array length can drop a required user declaration | A | **Pass** `declare.test.ts:400` retains explicit roots but folds away their only call site<br>**Expected failure** `declare.test.ts:110` keeps a declaration whose only user was folded away | The declaration and assertion survive today. The helper is also emitted. |
| 1.4 | An external matching a raw parameter leaks the marker into the signature | A | **Pass** `rawFn.test.ts:775` keeps a parameter that shadows an external and omits the unused external |  |
| 1.5 | Switch pruning strands a raw break outside its switch | A | **Pass** `switch.test.ts:1352` does not strip when raw code in the remaining case may break |  |
| 1.6 | Caching the struct node on the schema freezes its first name and breaks frozen schemas | A | **Pass** `struct.test.ts:733` uses the name given after an earlier resolve<br>**Pass** `struct.test.ts:745` uses the name given to a nested struct after its parent was resolved<br>**Pass** `struct.test.ts:768` resolves frozen structs |  |
| 1.7 | Validation repeatedly walks shared schema subtrees | A | **Pass** `struct.test.ts:704` resolves structs that share nested structs in linear time | The 31-node DAG is a stress check, not a timing bound. |
| 1.8 | Opt-in lowering spells out types that WGSL must infer | B | **v1 pending** `internal/parseWgsl.test.ts:899` retains abstract bases in the graph and infers composite constructors in WGSL<br>**v1 pending** `internal/parseWgsl.test.ts:922` infers intrinsic result structs and materializes their fields in local bindings |  |
| 1.9 | Opt-in lowering silently rounds valid AbstractInt literals | B | **v1 pending** `internal/parseWgsl.test.ts:949` preserves distinct decimal and hexadecimal AbstractInt tokens through lowering<br>**v1 pending** `internal/parseWgsl.test.ts:967` keeps 32-bit boundaries, long decimals and subnormal hex floats |  |
| 1.10 | Failed flattening commits names for declarations never returned | A | **Pass** `declarationNames.test.ts:177` releases the names of a function and its dependency after a failed request | A later item requires f16. Retrying the first item preserves both names. |
| 1.11 | Bare expressions can change the result or merge tokens | D | **v1 dropped** `internal/flattenWgsl.test.ts:1609` get parentheses where they would change the meaning of the tree<br>**v1 dropped** `internal/flattenWgsl.test.ts:1626` never glue to the operator before them | Uncovered. V2 has no bare flag. Check precedence and token separation with the new printer. |
| 1.12 | A wide variadic max now overflows the flattener stack | A | **Pass** `std/numeric/max.test.ts:113` works with thousands of arguments |  |
| 1.13 | Loose schemas lost the vertex attribute format fallback | A | **Pass** `resolve.test.ts:1136` maps loose vertex attributes and their arrays to the format type<br>**Expected failure** `resolve.test.ts:197` should resolve vertex attributes inside loose schemas to the types of their formats<br>**v1 pending** `internal/vertexFormatNode.test.ts:7` agrees with formatToWGSLType for every vertex format | The values pass. The v1 text differs by one blank line. The internal helper is pending. |
| 1.14 | Reusing one local hint leads to cubic naming work | B | **v1 pending** `internal/flattenWgsl.test.ts:1506` names thousands of locals with the same hint in linear time | The 10,001-local case needs the IR printer. It checks suffixes, not a time bound. |

## Round 2

| ID | What broke | Class | Test and status | Notes |
|---|---|---|---|---|
| 2.1 | Nested resolves can still assign the same binding to two live uniforms | A | **Pass** `declarationNames.test.ts:227` keeps both bindings distinct when a nested request reuses a reached dependency<br>**Pass** `declarationNames.test.ts:235` keeps automatic bindings distinct across a nested request | Each complete output has distinct coordinates. Removed both partial v1 outputs that expected collisions. |
| 2.2 | Raw entry points lose inputs referenced through snippets | A | **Pass** `tgsl/rawCodeSnippet.test.ts:155` keeps the inputs of raw entry functions that only a snippet uses |  |
| 2.3 | A break wrapped by another snippet still escapes a pruned switch | A | **Pass** `switch.test.ts:1383` does not strip when a snippet used by raw code in the remaining case may break |  |
| 2.4 | Folded helpers place directives after their first use | A | **Pass** `declare.test.ts:400` retains explicit roots but folds away their only call site<br>**Expected failure** `declare.test.ts:194` puts directives first, even when the function using them was folded away<br>**Pass** `declare.test.ts:312` puts directives first when the function using them is called after other code | The folded case also checks for removal of the helper. |
| 2.5 | A compact raw header can rename the return type alone | A | **Pass (probe)** `rawFn.test.ts:615` renames a struct spelled out in a compact header in the body too<br>**Pass (probe)** `rawFn.test.ts:625` links a compact header and constructor when the struct name is %s ×2 | Passed in a temporary merge probe with Naga. Remove the two expected-failure markers after combining branches. See raw-reconcile/after-merge.patch. |
| 2.6 | A generation-only cache hit skips struct name refresh | B | **v1 pending** `resolveToIR.test.ts:62` reads the names of structs used by cached code again |  |
| 2.7 | A cached immediate loses its registration and bypasses conflict detection | B | **v1 pending** `immediates.test.ts:26` registers an immediate used by cached code |  |
| 2.8 | Cached log code and decoding metadata disagree | A | **Expected failure** `tgsl/consoleLog.test.ts:330` generates logs for a pipeline after describing its helper without a root<br>**v1 pending** `tgsl/consoleLog.test.ts:329` Returns the logs of cached code | A rootless helper keeps the fallback comment when a pipeline needs its log site. The prepass variant needs resolveToIR. |
| 2.9 | Reusing a lowered declaration breaks standalone flattening | B | **v1 pending** `wgslFunctions.test.ts:55` keeps binding indices when reusing and re-lowering a mixed graph |  |
| 2.10 | Lowering a raw parameter that matches an external still fails | B | **v1 pending** `wgslFunctions.test.ts:293` binds a parameter substituted by an external to the argument at every use |  |
| 2.11 | Lowering parses a void break as an expression | B | **v1 pending** `wgslFunctions.test.ts:315` lowers a void break snippet as a switch statement with one semicolon |  |
| 2.12 | Optional lowering still overflows on wide min/max | B | **v1 pending** `internal/parseWgsl.test.ts:739` lowers deep %s chains even with a raw innermost operand ×2 |  |
| 2.13 | Shared namespaces retain short-lived shell-less closures on both branches | A | **Expected failure** `garbageCollection.test.ts:131` collects shell-less functions described by a linker that outlives them | The live linker retains the closure. Its layout must stay available for output. |
| 2.14 | A cached specialization masks recursion on both branches | A | **Expected failure** `tgslFn.test.ts:1025` detects recursion in a specialization after another one was cached | A prior nonrecursive specialization masks recursion. The second request overflows the stack. |
| 2.15 | Explicit duplicate group indices overwrite a layout on both branches | A | **Expected failure** `bindGroupLayout.test.ts:202` rejects two layouts with the same explicit group index in one shader |  |

## Round 3

| ID | What broke | Class | Test and status | Notes |
|---|---|---|---|---|
| 3.1 | A cached wrapper leaves its dependencies unclaimed | A | **Pass** `declarationNames.test.ts:231` restores a wrapper and its bindings after a failed request<br>**v1 pending** `resolve.test.ts:773` emits the dependencies of a cached function in the nested resolve (%s) ×3 | A later item fails after the wrapper is generated. The retry includes the wrapper and its layouts. |
| 3.2 | A folded helper named by a nested resolve disappears on replay | A | **Pass** `declarationNames.test.ts:282` restores a folded helper named by %s after failure ×2<br>**Pass** `resolve.test.ts:498` includes a folded helper and its dependencies when a nested template names it | The nested template names the folded helper. Both the nested and outer outputs include its dependencies. |
| 3.3 | A comment hides a directive from hoisting | A | **Pass** `declare.test.ts:400` retains explicit roots but folds away their only call site<br>**Expected failure** `declare.test.ts:222` moves comments with directives reached through a folded call |  |
| 3.4 | Earlier fragments and resources first reached inside a nested resolve can collide (inherited) | A | **Pass** `link.test.ts:329` keeps group numbers when a later entry reaches a new layout first (V24)<br>**Pass** `link.test.ts:654` commits the numbers of a nested describe first | Removed the duplicate sequential and nested-first cases. The linker contract covers both orders. |
| 3.5 | The recursion guard rejects an acyclic call to a completed specialization | A | **Pass** `tgslFn.test.ts:1067` allows a specialization to call another specialization of the same function (base first)<br>**Expected failure** `tgslFn.test.ts:1072` allows a specialization to call another specialization of the same function (step first) |  |
| 3.6 | A compact raw header still loses the constructor inside a snippet | A | **Pass** `rawFn.test.ts:635` binds constructors in shared snippets separately for each raw function |  |
| 3.7 | Textual struct binding rewrites value references and can silently choose the wrong schema | A | **Pass** `rawFn.test.ts:708` keeps parameters and local values that shadow the name of a type<br>**Pass** `rawFn.test.ts:721` binds array and pointer element types without rewriting comparisons or call arguments<br>**Pass** `rawFn.test.ts:734` rejects a constructor call shadowed by a parameter<br>**Pass** `rawFn.test.ts:740` distinguishes constructors from member accesses across comments and whitespace<br>**Pass** `rawFn.test.ts:752` rejects different structs claiming the same spelled type name in one signature |  |
| 3.8 | A long-lived logging entry retains every disposed root | A | **Pass** `garbageCollection.test.ts:150` collects roots whose pipelines logged %s from a function that outlives them ×2 | Each root has its own linker. The shared entry outlives five roots and real log buffers. No explicit destroy(). |
| 3.9 | Cached lowering loses or repeats enables | B | **v1 pending** `wgslFunctions.test.ts:151` replays %s for standalone modules and emits it once per namespace ×3<br>**v1 pending** `wgslFunctions.test.ts:169` distinguishes previously emitted raw enables from caller-supplied extensions<br>**v1 pending** `wgslFunctions.test.ts:179` does not repeat an enable from another lowered fragment after a declaration |  |
| 3.10 | Switching between raw and lowered WGSL breaks anonymous declarations under random naming | B | **v1 pending** `wgslFunctions.test.ts:93` shares a multi-declaration fragment with lowering first = %s ×2<br>**v1 pending** `wgslFunctions.test.ts:188` keeps literal names in nested fragments with inner lowering = %s ×2<br>**v1 pending** `wgslFunctions.test.ts:216` keeps lowered declaration names visible to a later raw template |  |
| 3.11 | Template directives and mixed raw fragments can land after declarations (inherited) | A | **Pass** `declare.test.ts:245` moves only leading directives from mixed declarations<br>**Pass** `declare.test.ts:261` hoists template directives before dependencies without rewriting repeated enables<br>**Pass** `declare.test.ts:306` preserves comments when only some of the extensions were enabled before | Preserves repeated extensions and comments. The mixed list uses clip_distances because Naga lacks subgroups. |
| 3.12 | A parameter hole wrapped in a snippet still fails lowering | B | **v1 pending** `wgslFunctions.test.ts:302` binds a %s snippet as a parameter ×3 |  |

## Round 4

| ID | What broke | Class | Test and status | Notes |
|---|---|---|---|---|
| 4.1 | External array lengths break otherwise valid WGSL headers | A | **Pass** `rawFn.test.ts:470` checks external array lengths in parameter and return types<br>**Pass** `rawFn.test.ts:486` checks nested type snippets without losing struct identity<br>**Pass** `rawFn.test.ts:511` ignores comments wrapping holes inside a type snippet |  |
| 4.2 | A prepass for another language silently changes WGSL behavior | B | **v1 pending** `glslGenerator.test.ts:66` generates code that checks the language again for another language in a shared namespace (%s) ×3 |  |
| 4.3 | Replaying a claimed helper without the original sibling loses its resources | A | **Pass** `declarationNames.test.ts:261` restores the uniform of a sibling named in a nested request after failure<br>**v1 pending** `resolve.test.ts:1002` emits a helper with its resources in the nested resolve that refers to it (%s) ×4 | The nested template returns a call to the sibling. Retrying the caller alone brings back the binding. |
| 4.4 | A cached lazy loses the helper named by its nested resolve | A | **Pass** `declarationNames.test.ts:282` restores a folded helper named by %s after failure ×2<br>**Pass** `link.review.test.ts:176` replays a nested name lookup from a cached lazy | The retry covers failed requests. The linker review test covers a committed lazy. |
| 4.5 | An in-place change to a conversion target list can generate an invalid return | A | **Pass** `tgsl/conversion.test.ts:270` follows a list of target types that was changed in place | Uses the existing dualImpl extension hook from ~internal. |
| 4.6 | A hole splits comment and constructor tokenization | A | **Pass** `rawFn.test.ts:651` keeps comments open across external holes when binding constructors<br>**Pass** `rawFn.test.ts:662` sees a constructor across inline snippets and holes in comments |  |
| 4.7 | Ordinary spaced signatures bypass the new struct binder (inherited) | A | **Pass** `rawFn.test.ts:671` binds automatic argument and return aliases inside snippets and leaves fields alone<br>**Pass** `rawFn.test.ts:689` preserves explicit struct references in namespaces alongside automatic aliases |  |
| 4.8 | A struct called array or ptr captures the generic type constructor | A | **Pass** `rawFn.test.ts:695` keeps template heads distinct from struct names |  |
| 4.9 | Standalone lowerRaw flattening loses literal names needed by the template | B | **v1 pending** `wgslFunctions.test.ts:224` keeps literal template names in a fresh state (cached = %s) ×2<br>**v1 pending** `wgslFunctions.test.ts:248` keeps a raw template bound when lowering without a namespace<br>**v1 pending** `wgslFunctions.test.ts:255` keeps names when replaying a declaration and a later raw template into one fresh state |  |
| 4.10 | The first nested logging resolve can lose its cache partition | A | **Pass** `resolve.test.ts:527` reuses the logs of a pipeline that a nested request generated first | The combined module has both log IDs. A replay of the inner pipeline has only the original ID. |
| 4.11 | The default template scanner deletes arbitrary text beginning with enable | A | **Pass** `declare.test.ts:287` leaves text that only starts like a directive untouched |  |
| 4.12 | A directive from the template appears in declarations | A | **Pass** `declare.test.ts:429` excludes a leading directive from declarations in a template with no dependencies<br>**Pass** `declare.test.ts:274` excludes template directives from the list of generated declarations |  |

## Round 5

| ID | What broke | Class | Test and status | Notes |
|---|---|---|---|---|
| 5.1 | A body-only struct external captures an unrelated call inside a snippet | A | **Pass** `rawFn.test.ts:822` keeps a body-only struct external out of a snippet with its own declaration<br>**Pass** `rawFn.test.ts:835` lets a snippet use a declared alias even when the caller uses that spelling in its header<br>**Pass** `rawFn.test.ts:849` does not declare a snippet result type just because the snippet was pasted |  |
| 5.2 | A later declaration in a template takes an earlier external's name | A | **Pass** `resolve.test.ts:1067` names template references before declarations they bring along | The two generated names both avoid the template parameter size_1. |
| 5.3 | An anonymous return struct loses its first inferred name | A | **Pass** `resolve.test.ts:1102` names an anonymous struct after the header on the first resolve |  |
| 5.4 | Directive hoisting can comment out a function or an entry point | A | **Pass** `declare.test.ts:340` keeps a line boundary after dependencies made of comments and directives<br>**Pass** `declare.test.ts:354` keeps the line break of hoisted template directives | Both forms keep a newline after the dependency. The second fixture now uses a valid constant declaration. |
| 5.5 | Automatic struct aliases containing a dollar sign fail | A | **Pass** `rawFn.test.ts:843` accepts the automatic struct alias %s ×3<br>**Pass** `rawFn.test.ts:859` keeps shadowing locals distinct when one already has a struct name suffix<br>**Pass** `rawFn.test.ts:867` leaves parameter names, local values and comments alone when binding type aliases |  |
| 5.6 | Injecting a typed parameter as a snippet duplicates the type | A | **Pass** `rawFn.test.ts:875` expands snippets before reading the signature in %s ×5<br>**Pass** `rawFn.test.ts:932` associates annotations with their own parameter in a partial header | The split block comment and partial header both pass. |
| 5.7 | A declaration that prints no inline text still interrupts header and body tokens | A | **Pass** `rawFn.test.ts:899` keeps declarations as dependencies without adding tokens to the header<br>**Pass** `rawFn.test.ts:905` binds constructors across declarations in the body |  |
| 5.8 | Large flat raw bodies overflow the JS argument limit | A | **Pass** `rawFn.test.ts:912` handles large flat bodies with holes before and after a struct constructor |  |
| 5.9 | Marker-shaped text in a valid comment crashes resolution | A | **Pass** `rawFn.test.ts:925` preserves marker-shaped text in comments with and without real holes |  |
| 5.10 | A lowered parent repeats an already emitted raw dependency | B | **v1 pending** `wgslFunctions.test.ts:107` emits an imported declaration once with lowering first = %s ×2 |  |
| 5.11 | Standalone lowering can rename a global without renaming its use in a sibling | B | **v1 pending** `wgslFunctions.test.ts:117` links a sibling constant in standalone lowering (forward = %s) ×2 |  |
| 5.12 | Inference from a sibling raw constant tries to print a void type | B | **v1 pending** `wgslFunctions.test.ts:129` infers the type of a sibling constant (forward = %s) ×2<br>**v1 pending** `wgslFunctions.test.ts:139` resolves a literal name in an imported fragment back to its parent<br>**v1 pending** `wgslFunctions.test.ts:145` still rejects a void initializer from a sibling function |  |

## Sixth pass

| ID | What broke | Class | Test and status | Notes |
|---|---|---|---|---|
| 6.A | A template's leading directive that main comments out is hoisted and activated | A | **Pass** `declare.test.ts:373` keeps %s active after a declaration ending in a line comment ×2 | V1 and the front end keep the directive active. Main swallowed it in a comment. |
| 6.B | Boundary: an entry parameter that shares its name with a constant external is dropped | A | **Pass** `tgsl/rawCodeSnippet.test.ts:180` uses the external when its generated name matches a raw entry input | V1 and the front end give the explicit external priority. Main read the invocation index. |
| 6.C | A declared directive moves above earlier comment-only declarations | A | **Pass** `declare.test.ts:388` moves a declared directive before a comment-only declaration | Only comment placement changed. |
| 6.D | Repeated `enable` from separate declares is deduplicated | A | **Pass** `declare.test.ts:393` preserves repeated enables from separate declarations and their comments | V1 deduplicated. The front end preserves complete raw directives and comments. Naga accepts both enables. |

## Cache keys

| ID | What broke | Class | Test and status | Notes |
|---|---|---|---|---|
| K1 | A cached vertex stage reused the previous fragment’s varying locations | A | **Expected failure** `pipeline-resolution.test.ts:152` generates the vertex function again for another assignment (custom location %s) ×2<br>**Pass** `pipeline-resolution.test.ts:177` reuses the vertex function for the same assignment | Both request orders reuse the first vertex locations. Equal assignments correctly share a vertex record. |
| K2 | A cached lazy replayed a different root’s log IDs | A | **Pass** `resolve.test.ts:556` rejects another root before replaying a lazy that described a logging pipeline | A linker accepts one root. It rejects the second root and keeps the original metadata for same-root replay. |

## Parser fuzzing and related probes

| ID | What broke | Class | Test and status | Notes |
|---|---|---|---|---|
| P1 | An inferred private initializer gained a cast on the second parse | B | **v1 pending** `internal/parseWgsl.test.ts:1022` keeps inferred private initializers stable when the printed type becomes explicit |  |
| P2 | Removing a local array annotation changed a shared abstract reference | B | **v1 pending** `internal/parseWgsl.test.ts:982` preserves local array annotations when materializing a shared abstract reference |  |
| P3 | Nested arrays took only the first subarray’s numeric basis | B | **v1 pending** `internal/parseWgsl.test.ts:1012` infers a common basis recursively for nested array elements |  |
| P4 | An integer vector conversion propagated into its floating input | B | **v1 pending** `internal/parseWgsl.test.ts:1017` does not push an explicit integer conversion into a floating vector constructor |  |
| P5 | Decimal to exponential reprinting changed literal metadata | B | **v1 pending** `internal/parseWgsl.test.ts:992` keeps canonical decimal and exponential float spellings structurally equivalent |  |
| P6 | Wasm assigned floating lanes to abstract integer vectors inside arrays | B | **v1 pending** `internal/parseWgsl.test.ts:996` uses integer lanes for abstract vectors nested in arrays on CPU targets |  |
| P7 | GLSL forced all global abstract vectors to integer vectors | B | **v1 pending** `constant.test.ts:7` lowered global vectors retain their inferred integer or float basis |  |

## CPU differential fuzzing

| ID | What broke | Class | Test and status | Notes |
|---|---|---|---|---|
| F1 | Early materialization changed division, bitwise operations, wide shifts and abstract float precision | B | **v1 pending** `internal/flattenWasm.test.ts:596` materializes abstract arithmetic only after evaluating the expression<br>**v1 pending** `internal/flattenWasm.test.ts:606` uses integer opcodes for abstract builtin results and signed shifts<br>**v1 pending** `internal/flattenJs.test.ts:660` keeps abstract shifts wider than 32 bits until conversion |  |
| F2 | JS out-of-bounds reads selected another element and writes grew arrays | B | **v1 pending** `internal/flattenJs.test.ts:648` traps out-of-bounds indices before reading or writing a different element |  |
| F3 | Wasm squared scalar length and distance and overflowed or underflowed | B | **v1 pending** `internal/flattenWasm.test.ts:591` uses absolute value for scalar lengths and distances without squaring |  |
| F4 | JS converted NaN to false | B | **v1 pending** `internal/flattenJs.test.ts:533` matches Wasm for signed zero and non-finite numeric inputs |  |
| F5 | JS multiplied degrees and radians by unrounded factors | B | **v1 pending** `internal/flattenJs.test.ts:525` rounds angle factors and the unfused fma product to f32 |  |
| F6 | JS rounded fma only after a double intermediate | B | **v1 pending** `internal/flattenJs.test.ts:525` rounds angle factors and the unfused fma product to f32 |  |
| F7 | round lost negative zero, sign disagreed on zero or NaN, modf forced a sign | B | **v1 pending** `internal/flattenJs.test.ts:533` matches Wasm for signed zero and non-finite numeric inputs<br>**v1 pending** `internal/flattenWasm.test.ts:736` handles multi-field numeric builtins and signed packed integer dot products |  |
| F8 | frexp disagreed on non-finites and subnormals, ldexp could multiply zero by infinity | B | **v1 pending** `internal/flattenJs.test.ts:541` supports intrinsic result structs<br>**v1 pending** `internal/flattenWasm.test.ts:736` handles multi-field numeric builtins and signed packed integer dot products<br>**v1 pending** `internal/flattenJs.test.ts:533` matches Wasm for signed zero and non-finite numeric inputs |  |
| F9 | Nested arithmetic and bitcasts exposed earlier signed-zero differences | B | **v1 pending** `internal/flattenJs.test.ts:533` matches Wasm for signed zero and non-finite numeric inputs<br>**v1 pending** `internal/flattenWasm.test.ts:736` handles multi-field numeric builtins and signed packed integer dot products | Uncovered as a separate composition. The linked tests exercise the signed-zero causes. The fuzzer also inspected their integer bits. |
