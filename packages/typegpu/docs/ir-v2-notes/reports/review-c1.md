# Review C1 · functions, control flow and entry IO

Branch `ir-v2-review-c1` at `e3994c0622fefd5f93087137fc3a341d00db3df1`. Product source reviewed at `3c45b5426`. The two commits add only five test files. No product edits or snapshot changes.

**48 failing public API tests.** These are 48 observable cases, with related causes grouped below. The old generator at `f68ea99c7` passes 21 assertions and fails 27. That count measures the assertions, not correctness of the old output. For example, the old generator kept F07's call but emitted an illegal expression statement. F04 and F05 used to keep calls in the loop, which also fails the new contract's rejection tests.

## Fix first

1. **F04** can turn a terminating loop into a nonterminating shader. Disable hoisting across repeated evaluations for both loop kinds. F05 also references the loop variable outside its scope.
2. **F01** lets a caller's declaration escape into a memoized function. A second request can lose the declarations completely. Give each function its own expression context, including a prologue destination and a reset expected type (F02).
3. **F11** silently writes to the wrong storage. Preserve the copy marker until binding or conversion consumes it. Using the source spelling of the callee to reconstruct ownership also causes F45.

## Reading the evidence

Paths below start in `packages/typegpu/src`. `fn`, `stmt` and `gen` mean `tgsl/gen/functions.ts`, `statements.ts` and `generator.ts` in that folder. `loop` means `tgsl/forOfUtils.ts`. Lines refer to the product commit. Each ID begins a test in `packages/typegpu/tests/review-c1.<area>.test.ts`. Each row gives the source, expected behavior, observed behavior and evidence from the old version.

**Naga** is 30.0.1. ✓ means validation succeeded, × means Naga rejected the module, and — means resolution threw. The pair is **new / old**. A check mark says nothing about runtime meaning. “Crash” includes uncaught resolution errors on supported inputs. “Missing error” covers disallowed inputs accepted without a diagnostic. In several cases a legal lowering would also work. The tests use the documented restriction or prior error when one exists.

## Evaluation, memo and defaults · evaluation

| ID | Severity | Minimal case | Expected and observed | Naga | Fault |
|---|---|---|---|---|---|
| F01 | invalid output | `loadPair(p=Pair({b:tick(),a:tick()}))` from two linker callers | Evaluate both expressions per invocation in the callee. First caller owns both locals. Replayed callee still reads `Pair(a,b)` with neither name defined. Direct cold resolve of the helper alone throws the hoisting error. Old kept calls inside the helper. | × / ✓ | fn:49–65,134, gen:121–129 |
| F02 | crash | `expand` builds a pair then returns a triple to a typed caller | The pair infers length 2. Cold generation inherits length 3 from the caller and throws. Describing `expand` first makes exactly the same caller pass on both generators. | — / — cold, ✓ / ✓ warm | resolutionCtx.ts:173,203–210,308–316, fn:49 |
| F03 | wrong program | `state.$ + Pair({b:tick(),a:0}).b` | Read state before tick. New calls tick before reading state, yielding 2 instead of 1 from zero. Old reads first. | ✓ / ✓ | gen:121–129, no sequencing of prior operands |
| F04 | wrong program | `while (Pair({b:tick(),a:0}).b < 3)` | Reevaluate every test or reject as promised by `hoist`. New freezes b at 1 before the loop. Old calls tick every time. | ✓ / ✓ | stmt:705–709 |
| F05 | invalid output | `for (let i=0; Pair({b:i,a:tick()}).a<3; i++)` | Keep i in scope or reject the hoist. New emits `let b = i` before the loop. Old keeps i inside. | × / ✓ | stmt:694–699 |
| F06 | missing error | `v[next()] **= 2` | The project's lint rule and old generator reject this operator. New calls next once on each side of `=`, reading a different lane. | ✓ / — | stmt:516–521 |
| F07 | wrong program | `std.copy(values.$[tick()]); return state.$` | Evaluate tick once. The entire boxed expression is dropped. Old kept tick in an invalid bare expression. | ✓ / × | stmt:952–960 |
| F08 | invalid output | `return touch()` with a void helper | Emit the call followed by a void return as needed. Both emit `return touch();`. | × / × | fn:210–245, stmt:618–623 |
| F41 | invalid output | `main(x=touch())` with a void helper | Old rejects a void initializer. New emits `let x = touch();`. | × / — | fn:148–169 |
| F45 | wrong program | `const v=ns.clone(source.$)` with a getter supplying `std.copy` | Getter runs once in JS and on old. It runs twice during new generation. The second lookup is used to infer ownership. | ✓ / ✓ | stmt:251–266,277,332 |

## Ownership, arguments and writes · ownership

| ID | Severity | Minimal case | Expected and observed | Naga | Fault |
|---|---|---|---|---|---|
| F09 | crash | Typed vector function returns `std.copy(x)` | The explicit copy is legal. The typed path loses the box and reports an argument reference. Old accepts. Also reproduced with `Pair(x)`. | — / ✓ | fn:205–216,223–229 |
| F10 | missing error | `const alias=source.$; return alias.v` | Reject returning a non-scalar member of external storage. New accepts `(*alias).v` because the dereference stops reference detection. Old rejects. | ✓ / — | fn:231–238,249–258 |
| F11 | wrong program | `const v=flag.$ ? std.copy(source.$) : d.vec2f(); v.x=2` | The selected copy owns its storage. New writes through `&source`. Old emits a separate variable. | ✓ / ✓ | stmt:307–315,332–335,368–374 |
| F12 | wrong program | `let current=vec(1); const original=current; current=vec(2)` | JS execution in the test returns 1. Both shaders return 2 because the alias points at the reassigned variable. Preserve the original value or diagnose escaping aliases. | ✓ / ✓ | stmt:368–374,427–430,473–485 |
| F13 | invalid output | `const alias=p` for a `d.ref<d.v2f>` parameter | Alias the pointer as old did. New takes `&p` then dereferences twice. | × / ✓ | stmt:339–344,368–374, tgsl/gen/facts.ts:157–167 |
| F14 | crash | `({xy}:d.v4f)=>xy.x` | Destructure the swizzle as in old. New accepts only one letter. | — / ✓ | fn:101–112 |
| F15 | invalid output | `counter.$++` on f32 | Lower as an addition. Both emit integer-only `++`. | × / × | stmt:541–549 |
| F16 | invalid output | `v.xy=d.vec2f(2)` | This permutation is writable in TypeGPU. WGSL needs component stores or a reconstructed vector. Both assign to the swizzle. | × / × | stmt:84–92,473–485 |
| F39 | crash | `tgpu.fn([d.ptrFn(Pair)],d.i32)(({a})=>a)` | Old destructures through `(*arg).a`. New searches the pointer type for a member. | — / ✓ | fn:94–107 |
| F40 | invalid output | `const x=d.ref(1); const y=x; y.$=2` | Old rejects rebinding a stored reference. New emits `&(&x)` and `*y = &2`. | × / — | stmt:324–329,339–344,368–374 |
| F43 | invalid output | Destructure z from vec2f | Reject out-of-range components. Both print `item.z`. This intentionally exercises JS runtime validation with a local TypeScript error suppression. | × / × | fn:109–110 |
| F48 | invalid output | `const value=d.vec2f(); return d.ref(value)` | Reject a pointer to a function-local variable, as old did. New returns `&value` as `ptr<function,vec2f>`. | × / — | fn:222–245,249–258,298 |

## Iteration · iteration

| ID | Severity | Minimal case | Expected and observed | Naga | Fault |
|---|---|---|---|---|---|
| F17 | wrong program | `tgpu.unroll(Cells())` for a two-element array | Two iterations as in old. New counts constructor arguments and emits zero iterations. | ✓ / ✓ | loop:245–248 |
| F18 | wrong program | Unroll `[a,a]` with a initially 1, increment a before adding each element | Snapshot both when constructing the literal. JS adds 2 in total, both shaders add 5. | ✓ / ✓ | loop:282–288,336–342 |
| F19 | wrong program | Unroll a zeroed named array, set `a[0]=1` before reading x | Snapshot each scalar on entry to that iteration. Both re-read the changed first element and add 1 instead of 0. | ✓ / ✓ | loop:259–261,341 |
| F20 | wrong program | `for (const x of rows[row])`, set row to 1 in the body | Select row 0 once. Both read `rows[row][i]` each time and add 9 instead of 0. | ✓ / ✓ | loop:184–198 |
| F21 | crash | A runtime switch with a trailing case break in an unrolled loop | Break exits the switch. Both reject it as a loop break. Continue must still target the loop. | — / — | stmt:723–727,855–862,889–892 |
| F22 | crash | `tgpu.unroll(a)` with `d.ptrFn(Cells)` | Old indexes the pointee. New handles only implicit pointers here, though ordinary iteration works on this explicit pointer. | — / ✓ | loop:184–186,243–257 |
| F23 | wrong program | Unroll `[std.copy(source.$)]` and write x | Reject in-place composite values per existing unroll rules or preserve the copy. New mutates source. Old rejects. | ✓ / — | loop:282–287,297–303,341 |
| F24 | wrong program | Unroll `[std.copy(values.$[tick()])]`, read x and y | Old rejects effectful elements. New skips the boxed value check and calls tick twice. | ✓ / — | loop:282–287,341 |
| F44 | wrong program | `std.range(4294967294,4294967295,2)` | JS takes one step. Both emit a u32 induction variable that wraps to zero and never reaches the odd bound. Reject overflow or use the known iteration count. | ✓ / ✓ | loop:124–138 |

## Switches and returns · control

| ID | Severity | Minimal case | Expected and observed | Naga | Fault |
|---|---|---|---|---|---|
| F25 | wrong program | Case 1 contains only `if(false)return 1` before case 2 | Fall into case 2 or keep the old nontrivial-fallthrough error. New leaves an empty block and returns 3. Also reproduced with a runtime selector. | ✓ / — | stmt:802–811,868–876,888–893 |
| F26 | crash | Case ends in `if (enabled) return 1; else return 2` | Both branches exit. Both generators report fallthrough. | — / — | stmt:557–571,868–876 |
| F27 | crash | In a case, `if (enabled.$) return 1; return vec2f()` with true slot | Stop after the folded return. Both include the dead vector in return inference. | — / — | stmt:855–862 |
| F28 | crash | `switch(1){case 1:return 1;} return vec2f()` | Stop at the pruned block's unconditional return. Both infer incompatible return types. | — / — | stmt:597–600,903–905 |
| F29 | invalid output | Runtime cases `1` and `2-1` | Diagnose duplicates or honor the first match. Both emit two selectors equal to 1. | × / × | stmt:826–851,881–895 |
| F30 | invalid output | Only `if(state.$>0)return d.f32(2)` | Reject a reachable implicit void return alongside a value. Both emit a nonvoid function missing a return path. | × / × | fn:65–66,282–298, gen:213–223 |
| F46 | crash | Literal match before `case absent.$` | JS never evaluates subsequent selectors. Both eagerly read the unbound slot. | — / — | stmt:779–795 |

## Entry points · entries

| ID | Severity | Minimal case | Expected and observed | Naga | Fault |
|---|---|---|---|---|---|
| F31 | wrong program | Destructure `$position` and `$primitiveIndex`, use the latter only in a pruned branch | Only position should survive. New also requires `enable primitive_index` and its builtin. Old prunes them. | ✓ / ✓ | fn:412–435,457–462, data/autoStruct.ts:86–99 |
| F32 | wrong program | First return orders a,b. Second reads b from counter before calling bump for a. | Capture b before bump. New hoists only bump, then reads the changed counter. Old also reorders the read. | ✓ / ✓ | fn:577–588,601–610 |
| F33 | invalid output | Add field a only on the second vertex return | Diagnose inconsistent return shapes. The first constructor supplies one argument to a now two-member struct. Old silently omitted a. | × / ✓ | fn:551–568,577–588,449 |
| F34 | crash | Auto vertex varying `toString` | Treat it as a new field. Inherited Object properties are mistaken for schemas and locations. Both throw internal TypeErrors. | — / — | data/autoStruct.ts:92–99,166 |
| F35 | invalid output | Two live `localInvocationIndex` inputs | Reject duplicates or share the parameter. Both emit the builtin twice. | × / × | fn:391–400,457–462 |
| F36 | invalid output | Typed vertex output contains only color | Require position. Both check only for an empty record and emit an entry without position. | × / × | core/function/tgpuVertexFn.ts:126–130, fn:437–455 |
| F37 | invalid output | `workgroupSize:[0]` | Reject zero. Both emit `@workgroup_size(0)`. | × / × | fn:499–505 |
| F38 | missing error | `workgroupSize:[1,1,1,2]` | Reject four dimensions. New silently drops the fourth. Old prints an invalid attribute. | ✓ / × | fn:499–505 |
| F42 | crash | Auto vertex and fragment agree on `my$key` | Keep the JS key for stage matching. The member becomes `mykey` and the fragment cannot find the original. Both fail. | — / — | data/autoStruct.ts:113–129, fn:415–428, core/pipeline/renderPipeline.ts:877–880 |
| F47 | wrong program | Destructure vertex attributes a and b from different layouts, use b only on a dead path | Mock GPU descriptor should require one buffer. New requires two and emits b in the shader. Old requires one. Same eager allocation as F31. | ✓ / ✓ | fn:424–435,457–462, data/autoStruct.ts:86–99 |

## Verification and what held up

- Ran `timeout 90 pnpm exec vitest run --project='!browser' packages/typegpu/tests/review-c1.*.test.ts` on the five files. All 48 fail on v2, without import or not-ported errors. `confirmed.log` has the failures. The same files on the detached old checkout gave 21 passes and 27 failures in `base-tests.log`. The old passes were F01, F03, F06, F07, F09–11, F13, F14, F17, F22–25, F31, F39–41, F45, F47 and F48. Removed the temporary checkout after the comparison.
- Kept the shaders, thrown errors, Naga diagnostics and capture logs in `final-new` and `final-old` here. Instrumented copies in the test directory recorded the resolve result, F01 linker output, both F02 paths and the shader sent to the F47 mock. Ran `timeout 10 naga file.wgsl` on each emitted file. For the 48 main cases v2 gave **20 valid, 16 rejected, 12 throws**. Old gave **21 valid, 11 rejected, 16 throws**. The extra warm F02 file validates on both. F01, F05, F13 and F33 went from accepted WGSL to rejected WGSL. F40, F41 and F48 went from a generation error to rejected WGSL. The final edits to F06 and F12 changed only the assertions and one lint comment after capture.
- Initial exploratory runs are in `probe-*`, `two-*`, `three-*` and `four-*`. They also cover JS-only default values, explicit undefined, scalar copies, alias chains, pointers, nested slots, stage selection, nested defaults, and mixed entry shells. The staged helper gave 1 for vertex and 2 for compute in both request orders. A lazy reading a slot specialized to 7 and 13. A nested provider stayed at 7 while its sibling changed from 1 to 2. A shelled vertex sending a at 3 and b at 0 matched an auto fragment destructuring b first. Nested loops and shadowed locals kept separate names in the probes.
- Ran 26 focused existing tests from `link.review`, `pipeline-resolution`, `tgslFn`, `tgsl/consoleLog`, `declare` and `gen/functions` with a name filter. 25 passed, including cached recursion, acyclic specialization order, varying location assignments, nested bindings, logs, explicit roots, immediate, directives and extension options. Simple recursion was detected too, but the trace included one extra `increment(u32, u32)` frame, the snapshot mismatch already reported by gen-stmt. See `controls.log`. No snapshot updates.
- The seeded differential sample (`fuzz.test.ts` here, LCG seed 1911) generated 48 helpers with locals, defaults, calls, branches and loops. For each generator, two fresh linkers described two callers in opposite orders, twice per order. All 384 WGSL outputs validated. Running `timeout 60 node compare.mts` on those outputs through `wgsl-equiv` gave 144/144 equivalent replay and order comparisons per version. Comparing the first output across versions gave 13 equivalent and 35 different. A diagnostic pass ignoring integer suffixes and identity `i32(n)` casts left 11 differences, all from reordered pair construction with a local x that tick cannot write. See `compare.log` and `normalize.log`. That relaxed pass was only for triage. Changing the local read to a shared global exposed F03.
- `timeout 110 pnpm exec tsc --noEmit -p packages/typegpu` reports the six existing errors in `calls.ts`, `expressions.ts`, `generationHelpers.test.ts`, `switch.test.ts` and `shellless.test.ts`, none in review files. `pnpm exec oxfmt` on the five files and `timeout 60 pnpm exec oxlint` on them finished cleanly. The unsupported syntax rule is suppressed only at F06 to test runtime validation. `git diff --check` passed.
- Read the contract, spec, port constraints, three author reports and pinned checklist. The regression pack already covers simple stored ref returns. F48 instead returns the address of an existing local directly. F10 crosses both a pointer dereference and a member. No pinned checklist issue was counted as a new defect.

## Hurdles

The cold default initializer looked like a generic hoisting error until the second caller reproduced an out-of-scope declaration. The module validator accepts that graph. Naga catches the missing name. Naga also accepts all the wrong-but-well-typed reads and stores, including the potentially infinite loops. I inspected the WGSL against JS evaluation order and did not dispatch these shaders. A temporary capture test needed an output directory and was removed before the final test runs. A reserved WGSL name in the first version of F01 obscured the assertion, so I renamed the helper and checked the actual callee body. The offline install lacked one package. The locked install succeeded, then the old worktree installed from cache.

## Where the decisions or the contract are wrong

- Decision 6 leaves two implicit inputs unaccounted for. The surrounding statement destination and expected type must be isolated at a function boundary. Putting either caller's data in a cached declaration would preserve the bug. A prologue must own its temporaries even on a direct resolve. The effect table also omits `shaderStageSlot`, though the code tracks it correctly in the stage probe.
- Decision 11 needs a rule for earlier reads, prior operands, nested expressions and evaluation frequency. A pure read can observe a write by a later member. Hoisting just the calls fails F32. Hoisting a prefix of one constructor still fails F03. A repeated condition cannot borrow the enclosing statement destination.
- Decision 7 also needs an ownership check for local references after a function closes. I found a reference escaping into a cached function in F01. I did not see a memo-held `let` or return node change after publication. F33 is a different hazard. An open output struct can invalidate previously built constructors before it closes.
- The blanket “no state outside ctx” rule conflicts with `tgsl/gen/facts.ts:206`, a process-wide mutable set of builtin names populated by `core/function/callArguments.ts:67–69`. I found no public pair of conflicting builtin descriptors that changed the output. Treat this as a contract audit note. Likewise `stmt:146–165`, `fn:249–274` and `facts.ts:168–193` follow selected operands recursively by hand. Distinguish semantic access-path queries from generic child walks or enforce the ban consistently. These source-level observations have no separate claimed behavioral failure.
- The docs promise JS let starts as WGSL var. In practice both JS declaration kinds may start as let and be patched. The missing distinction in F12 is rebinding a JS variable versus overwriting the storage an alias points into. Also, `calleeOf` assumes re-reading a property is pure. F45 disproves that assumption.

## Seen outside scope

- A typed vertex with explicit a at location 2 and automatic b prints b at 0 but the descriptor binds b at 3 on both versions. See `four-new/attrMismatch.wgsl` and `four-new/desc2`, `core/vertexLayout/connectAttributesToShader.ts`.
- `std.copy(source.$).v` loses the copy while unwrapping a member in `tgsl/accessProp.ts` and writes through to source. See `two-new/nestedCopy.wgsl`.
- Runtime ternary of two fresh structs becomes an illegal WGSL `select` in `gen/expressions.ts`. See `three-new/copySelect.wgsl`.

## Not checked

No browser or physical GPU runs, full monorepo suite, full corpus, non-WGSL target, bundle or performance measurements. No general review of raw code, expression lowering, std descriptors, pipeline connectors or linker internals. I checked public effects and request order, not every extension or target permutation. Nested function literals inside loops are rejected by the upstream tinyest transpiler (`packages/tinyest-for-wgsl/src/transpilers.ts:25–26`), so I tested nested helper calls and loop bindings instead. The fuzzer is a bounded sample. I did not build a WGSL interpreter or prove that arbitrary memo subgraphs are free of aliasing.

