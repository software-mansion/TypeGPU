# Independent review A of the v2 IR foundation

Branch `ir-v2-review-a`, head `fba58439a29aed610904cfc2a9949b0788eb2af5`, based on `252de3cbf1b0fb7aeeaaaafc4689e1b6ecda31a8`. Five local commits. No push. Only five new test files under `packages/typegpu/tests/internal/review-a.*.test.ts`. Product code is unchanged.

**81 reproduced cases** in five files. All 81 fail on this head. There are 9 printer cases, 7 state and record cases, 5 integration cases, 30 typing cases and 30 validator cases. Several share a cause. These are counts of failing scenarios, not a count of independent fixes. The 257 existing IR tests pass.

**Before building on this** I would fix shared-local discovery (P09, S06), transaction isolation (S01), and template and comment boundaries (P01–P04, I03). Then settle how the generator and linker consume S03–S05. Keep WGSL overloads separate from calls that insert TypeGPU casts. Decide who verifies types and scope before treating a validated module as ready to print.

P09 is the most dangerous. I changed the shadowing local in the test from i32 to u32 in a control. Naga then accepted the output below. The IR initializer refers by identity to the global 1u. Function b returns 0u.

```wgsl
const rate = 1u;
fn a() { let value = rate; }
fn b() -> u32 {
  let rate = 0u;
  let value = rate;
  return value;
}
```

## Reading the evidence

Each ID is the prefix of one test title. Paths below are relative to `packages/typegpu/src/wgsir/`. W means `flatten/wgsl.ts`, D means `flatten/shared.ts`, S means `flatten/state.ts`, T means `typing.ts`, L means `layout.ts`, M means `meta.ts`. Lines refer to the unchanged starting code. Severity **accepted malformed input** includes gaps outside the validator's documented shape-only remit. **Wrong program** also covers an incorrect inferred type, transaction result or linker record. I did not run a GPU or a generator on these nodes.

## Printer and names

All nine P tests validate the module, compile a corrected WGSL control with Naga 30.0.1 and then compile the printed result. All controls pass. Every rejection is from the final compile.

| ID | Severity | Minimal case | Expected and observed | Fault |
|---|---|---|---|---|
| P01 | invalid output | Alias with count `4u >> 1u` | Need `array<i32, (4u >> 1u)>`. Bare shift ends the template early. | W161 |
| P02 | invalid output | `vec2<bool>(raw(x < y), x > y)` | Wrap the first argument. The printer exposes the comparison and Naga reads a template. | W376–395 |
| P03 | invalid output | Raw `0.0-` followed by f32 −2147483648 | Need parentheses around the negative operand. The special case for minimum i32 also classifies this f32 as primary, producing `--`. | W344,444 |
| P04 | invalid output | Comment text `note\rreturn 1i;` in a void function | Both lines should stay comments. The second becomes a return statement. A CR is a WGSL line ending. | W752 |
| P05 | invalid output | Void raw expression containing a function hole and `()` | Print `proc();`. Got `_ = proc();` with no value. | W629–638,660 |
| P06 | invalid output | Raw `fn 𝒙() {}` and same generated hint | Reserve the entire Unicode identifier. UTF-16 halves both fail the identifier test and the name is declared twice. | D171,207–213 |
| P07 | invalid output | Raw `// note\rfn fixed() {}` and hint fixed | Reserve fixed. The scanner skips to LF or EOF and allows a duplicate declaration. | D172–175 |
| P08 | invalid output | Raw `1u+0xe+tax`, external u32 tax and local i32 tax | Rename the local. The scanner consumes `+tax` as part of the hex number because it checks the start of the entire snippet for 0x. Naga sees mixed integer types. | D194–203 |
| P09 | wrong program | Two functions share `let value = rate`. Second has a local rate. | Reserve the global in both functions. The second binds to the local. Different types expose the error to Naga. Equal types silently change the value. | D230,269,293–297,562–566 |

[WGSL lexical rules](https://www.w3.org/TR/WGSL/#textual-structure) and [template lists](https://www.w3.org/TR/WGSL/#template-lists) apply at the point fragments join. The repo already has a separate lexer in `tokenize.ts:15–43` that handles the line endings, Unicode and numeric tokens implicated here.

## State and linker records

| ID | Severity | Minimal case | Expected and observed | Fault |
|---|---|---|---|---|
| S01 | invalid output | Inside a printer callback flatten another constant hinted item on the same state | Serialize, isolate or reject reentry. Both successful calls commit item. Naga rejects the two declarations together. | D484,506–513,571,611 and S40–52 |
| S02 | wrong program | Begin parent then child, set child data, commit parent then child | Reject the stale commit. It succeeds but writes only into the closed parent. The root never gets the data. | S40–52 |
| S03 | wrong program | `use` an unnamed raw prelude declaring n, return external n | The function needs the prelude in its linker closure. It gets emitted but deps is empty. | `index.ts:314–317`, D301–303,539–541,577 and W753 |
| S04 | wrong program | Emit a constant, splice its returned name as raw text in a second function | The second record directly spells the earlier name and should depend on its declaration. Got no deps. | D491–496,532–541 and W437–438 |
| S05 | cosmetic | Constants x and y, then `diff = x - y` | First-reference order is x then y. Got y then x because the printer computes the right string first. The emitted expression itself is correct. | W472–476 and D540,577 |
| S06 | wrong program | Two functions reuse the same f16 parameter tuple | Each record needs f16. Only the first reports it. Combined output masks the missing enable. | D230,293–297,339–341 |
| S07 | crash | 200,000 copies of one named root | Deduplicate to one declaration. Spreading the sorted run into splice exceeds the engine argument limit. | D428 |

S03 is a contract mismatch. The current record comment at D26–29 limits deps to what code spells. The use node explicitly expresses a dependency with no spelling. If this distinction is deliberate, the linker needs a second set of edges. S04 follows the meaning given to prior generated names at D491–493. S05 is an ordering observation relative to discovery at D113. The public record does not explicitly promise ordering. S01 reproduces a synchronous nested call via the exported printer API. Ordinary sequential calls and deliberate nesting through a live request layer work.

## Integration

| ID | Severity | Minimal case | Expected and observed | Fault |
|---|---|---|---|---|
| I01 | crash | `let x = frexp(1f)` with freshly allocated but equal intrinsic result types | Typing says equal. The printer compares the wrapped structs by identity, tries to annotate x and throws. The unannotated control compiles. | W579–598,611–613 versus T171–175 |
| I02 | crash | `let x = frexp(1.0)`, initializer abstract and binding concrete | WGSL infers the concrete result in a let. The printer insists on spelling the unspellable destination and throws. Naga accepts the inferred form. | W605–613,177 |
| I03 | invalid output | Raw return expression `1i // one` | End the comment before the semicolon. Instead the semicolon disappears into the comment. Naga accepts a newline before it. | W436–451,496,746 |
| I04 | invalid output | First request sets derivative_uniformity off, second sets it to error | Reject the conflict before commit. Both directives enter the stream. Naga accepts them individually and rejects the pair. | D586–592, S93–99 |
| I05 | crash | 10,000 functions in an acyclic call chain | Discovery emits all 10,000. Validation of the same graph overflows the JS call stack. | M457,529,535,566 |

The two directive tests use the [WGSL diagnostic conflict rule](https://www.w3.org/TR/WGSL/#diagnostics). I04 deals with two calls and V27 with one module.

## Typing and layout

These are direct signature or type queries. For a row expecting rejection the assertion requires `SignatureError` unless another outcome is stated. The tests exercise `binarySignature` as documented at T711–716. Separate std helpers may deliberately choose JS conventions.

The reference is the WGSL tables for [logical](https://www.w3.org/TR/WGSL/#logical-expr), [arithmetic](https://www.w3.org/TR/WGSL/#arithmetic-expr), [comparison](https://www.w3.org/TR/WGSL/#comparison-expr) and [bit operations](https://www.w3.org/TR/WGSL/#bit-expr). In particular only & and | have an eager boolean overload. Abstract shifts have a separate overload. Naga accepts unary matrix minus, but the specification's unary minus list excludes matrices.

| ID | Severity | Minimal case | Expected and observed | Fault |
|---|---|---|---|---|
| T01 | wrong program | AbstractInt shifted left by u32 | Left and result stay AbstractInt in a constant expression. Both become i32. Naga accepts `const x = 1 << 40u;`. | T731–738 |
| T02 | accepted malformed input | `true ^ true` | Reject. Got bool. | T752–756 |
| T03 | accepted malformed input | Two vec2<bool> added | Reject. Got vec2<bool>. | T571–574,720 |
| T04 | accepted malformed input | mat2x2f plus f32 | Reject. Got mat2x2f. Only multiplication mixes scalar and matrix. | T577–590,720 |
| T05 | accepted malformed input | Negate mat2x2f | Reject. Got the input matrix type. | T678–687 |
| T06 | accepted malformed input | Multiply two atomic<u32> operands | Reject. Got atomic<u32> through the scalar path. | T556–560,722 |
| T07 | accepted malformed input | Compare two instances of the same struct for equality | Reject. Got bool even though componentOf is undefined. | T749–764 |
| T08 | accepted malformed input | i32 plus u32 via the WGSL API | Reject absent an explicit cast. Both operands become i32 through TypeGPU fallback. | T557,486,469–470 |
| T09 | accepted malformed input | `f32(vec2f())` | Reject. Any one argument passes the scalar arity check. | T824–826 |
| T10 | accepted malformed input | Construct vec3f from vec2i and f32 | Reject. The vec2i survives as a parameter. A single whole-vector conversion is different. | T848,865–875 |
| T11 | accepted malformed input | Construct mat2x2f from vec2i and vec2f | Reject. Width alone suffices and the integer column survives. | T848,861–863 |
| T12 | accepted malformed input | Zero construct runtime array<u32> | Reject. Got the runtime array as a value. | T835–840 |
| T13 | accepted malformed input | Zero construct array<u32,n> with override n | Reject. Got a value with pipeline-dependent footprint. | T835–840 |
| T14 | crash | Count is literal node 2u, supply two f32 args | Accept. Throws because argument length is compared directly to a tuple. | T836–838 |
| T15 | accepted malformed input | Zero construct struct containing atomic<u32> | Reject. Got the struct type without checking member constructibility. | T828–833 |
| T16 | wrong program | Count 2 versus literal node 2u | Fixed counts of equal value must compare equal. Got false. | T164,260 and W594 |
| T17 | wrong program | Two distinct array types sharing one `n * 2u` count node with override n | A non-identifier override expression cannot establish equivalence between the two occurrences. Got true. | T164,260 and W593–594 |
| T18 | wrong program | Abstract modf result to f32 and f16 result types | Ranks 1 and 2. Got infinity twice. | T268–269 |
| T19 | wrong program | Concretize abstract frexp result | Need __frexp_result_f32. Got the abstract wrapper unchanged. | T505–519 |
| T20 | wrong program | length of AbstractFloat | Return AbstractFloat. Got f32. | T789–794 |
| T21 | wrong program | distance of vec2<AbstractFloat> and vec2h | Both orders should give f16. Abstract first gives f32, reversed gives f16. | T488,789–794 |
| T22 | accepted malformed input | Variadic min/max family on vec2i and vec3f | Reject. Falls back to the original arguments and chooses vec2i. | T772–774 |
| T23 | wrong program | u32 against candidates [f16, f16, u32] | Winning index in supplied list is 2. Reports index 1, which names f16 there. | T418–427,467–470 |
| T24 | wrong program | 33 operands, pointers at 0 and 32, mask 1, target i32 | Only operand 0 may dereference. Got a successful conversion for both because JS masks shift counts. | T358,375 |
| T25 | wrong program | Implicit ptr to struct A{x:f32} as B{y:u32} | No single valid action. Got rank 0 dereference alone, which still produces A. | T252–255,276–278 |
| T26 | accepted malformed input | Storage read buffer<16> as read_write buffer<8> | Must preserve access. bufferViewAccepts returns true on size and space alone. | L113–120 |
| T27 | crash | Size of array<f32,count> with const count = 2u | Expect 8 bytes. Throws an override-size error for a creation-time constant. | L29–34,84 |
| T28 | wrong program | alignOf(sampler) | No memory layout. Expected rejection as for a sampled texture tuple. Got 4. | L39–41,70–72 |
| T29 | accepted malformed input | AbstractInt zero constructor | Reject. Returns a signature for a scalar that cannot be named or inferred from zero operands. | T824–826 and W404–405 |
| T30 | accepted malformed input | Inferred array of two AbstractInt values from two bool arguments | Reject. Reports two AbstractInt parameters with no possible conversion from bool. | T835–840 |

See [constructible types](https://www.w3.org/TR/WGSL/#constructible-types), [constructors](https://www.w3.org/TR/WGSL/#constructor-builtin-functions), [array equivalence](https://www.w3.org/TR/WGSL/#array-types), [conversion ranks and concretization](https://www.w3.org/TR/WGSL/#conversion-rank), [length](https://www.w3.org/TR/WGSL/#length-builtin) and [memory layout](https://www.w3.org/TR/WGSL/#memory-layouts). T16 and T17 expose a disagreement with the documented IR equality convention itself. T26 tests the TypeGPU helper with two actual buffer pointers. WGSL's buffer size conversions preserve the access mode. T27 is a missing constant-evaluation capability. It does not imply the IR has to grow a full evaluator if the producer normalizes such counts.

## Validator

All V tests expect a validation error. Every one returned normally. Every row below therefore has severity **accepted malformed input**. V03 is a mismatch between the deliberately broad RawParts union and the printer. V06 and V07 are late failures already caught by the printer. V13–V30 are semantic checks the current shape walker largely does not attempt. They can live in a separate DEV pass.

| ID | Minimal input | Expected rejection reason and actual behavior | Fault |
|---|---|---|---|
| V01 | Struct S with a member of type S | Cyclic graph. The seen set accepts the active ancestor. | M479–482 |
| V02 | Function parameter list of length one with a hole | Missing parameter. forEach skips sparse entries. | M535 |
| V03 | Raw statement containing a return node hole | Unprintable kind. Any node passes as a part. | M556–559, W441–448 |
| V04 | interpolate(flat, 42) | Numeric sampling is outside the union. Only the first field is checked. | M409–410 |
| V05 | Index-less binding mapped to NaN | Require a nonnegative integer as for inline indices. Only undefined fails. | M606–609 |
| V06 | AbstractInt 2^63 as bigint | Beyond signed maximum. Only small bigints are rejected. | M320–325 |
| V07 | f16 65536 | Outside finite half range. Only JS finiteness is checked. | M335–336 |
| V08 | Struct field named if | Reserved keyword. Any string is accepted and printed literally. | M538, W781–782 |
| V09 | Two fields named x | Duplicate member. Members are checked independently. | M537–554 |
| V10 | ptr<uniform,f32,read_write> | Uniform access must be read. The access token passes and the printer drops it. | M390–395, W168–170 |
| V11 | var<storage,write> of u32 | Storage buffer requires read or read_write. All access tokens pass. | M385–388 |
| V12 | Storage texture format bogus | Unknown texel format. Any string passes. | M396–402 |
| V13 | bool-typed `1i + 2i` in bool const | Result must be i32. A type tag suffices and the printer omits the annotation. | M342–343,526–529 and W611 |
| V14 | bool function returning 0i | Return mismatch. Only expression shape is checked. | M124,529 |
| V15 | b returns a let declared only in a | Out of scope. Shared seen set accepts a previous visit. | M479–482,585,604 |
| V16 | Use x then declare x in same block | Use before declaration. Reference traversal doubles as declaration traversal. | M529,535–566 |
| V17 | break in a function body | No enclosing loop or switch. Bare statement accepted without context. | M467–477 |
| V18 | break if followed by another continuing statement | Must be last. No position check. | M118,122,535–566 |
| V19 | for initialized with return | Invalid header category. Optional statement accepts every statement. | M119,262, W642–667 |
| V20 | Two switch cases both including default | Need exactly one default. Only individual selectors are checked. | M411–415 |
| V21 | vec2f().w | Component out of range. Regex accepts w without consulting width. | M370–373 |
| V22 | Address of v.x on a vec2f variable | Vector components cannot be addressed. Unary check only tests the token. | M340–341 |
| V23 | vec2f()[0f] | Index must be integer. Any expression passes. | M102,525–529 |
| V24 | Assign to let x | Value is immutable. Left child only needs to be an expression. | M114,344–347 |
| V25 | No arguments to a function taking u32 | Arity mismatch. Callee and list are checked independently. | M98,269–275,562–566 |
| V26 | workgroup_size(true,1,1) | Size must be integer. Expression slots skip the numeric check. | M516–529 |
| V27 | Global diagnostic off and error for derivative_uniformity | Conflicting severities. Key includes severity and misses the conflict. | M594–598 |
| V28 | private array sized by override | Only allowed as workgroup memory. Space and count are checked separately. | M380–388,516–529 |
| V29 | Runtime array then another field | Unsized array must be last. No member position check. | M537–554 |
| V30 | compute and fragment attributes together | A function has one stage. Both pass and entryPointOf takes the first. | M134,562–566 and `entryIo.ts:52` |

Relevant rules include [address spaces](https://www.w3.org/TR/WGSL/#address-spaces), [address-of](https://www.w3.org/TR/WGSL/#address-of-expr), [statements](https://www.w3.org/TR/WGSL/#statements) and [functions](https://www.w3.org/TR/WGSL/#functions).

## Checks run and what held up

All test and probe commands had a timeout. Run from the worktree root. Logs are beside this report.

- `timeout 240 pnpm exec vitest run --project='!browser' packages/typegpu/tests/internal/review-a.*.test.ts` exited 1 as intended. Five files, 81 failures, no skips. See `review.log`. Earlier runs of individual files reproduced 9/9 P, 7/7 S, 30/30 T, 30/30 V and 5/5 I failures. The final run includes the simplified conflict assertion in I04. Naga was installed and all compiler controls ran. The 12 invalid-output or capture witnesses P01–P09, S01, I03 and I04 reached Naga. I01 and I02 throw before compiling the result.
- `timeout 300 pnpm exec vitest run --project='!browser' packages/typegpu/tests/internal/wgsir*.test.ts packages/typegpu/tests/wgsirTyping.test.ts` passed 257/257 in six files. See `base.log`. This includes the every-kind fixture, random test, operator grammar cases and literals. Sampled, depth, external and storage texture dimensions and both samplers passed in the fixture. The mixed default switch, continuing with break-if, aliases, atomics, const_assert and expression attributes also passed there. The structured comparisons and negative unary cases already covered stayed green. The suite already exercises the ends of the i32, u32 and bigint ranges, signed float zero and f16/f32 maxima.
- `timeout 240 pnpm exec tsc --noEmit -p packages/typegpu` passed, also after adding integration tests. `timeout 120 pnpm exec oxlint -c oxlint.config.ts --type-aware --max-warnings=0 packages/typegpu/tests/internal/review-a.*.test.ts` passed twice on all five files. Formatted only the new files and ran `timeout 60 pnpm exec oxfmt --check packages/typegpu/tests/internal/review-a.*.test.ts`, clean. `git diff --check 252de3cbf` clean.
- `timeout 90 node <report folder>/controls.mjs` passed, including a second run with pointer and capture checks added. See `controls.log`. A memoized rewrite changed a leaf in a local used through raw parts. The copied local and reference agreed by identity, both sources survived and the other module still printed 2i. A no-op preserved identity. mapChildren is one level deep. The caller needs a memo when recursively rebuilding shared declarations.
- Those controls rejected an open struct, unknown type, break in an expression slot and missing side-table indices. Entry IO found the correct closed struct member and parameter. Throwing during a declaration or directive left counters, fixed names, names and directives unchanged. Dropping a layer preserved prior target data. A second call emitted no old declaration or duplicate enable. Reversed ordinary distinct hints gave byte-identical code. Keyword, alias, builtin, reserved and template enumerant hints compiled. 20,001 equal hints ended at v_20000.
- Controls found the expected dependency edges for a named constant in a size attribute, raw node hole, override initializer, workgroup count and workgroup size. Naga accepted pointer aliases for function, private, workgroup, uniform, storage read and read_write, and immediate. Checked all 2–4 matrix dimensions in both f16 and f32, both vector product directions and all compatible matrix products. AbstractInt scalar, vector and nested fixed array ranks matched 3–7. Float remainder and boolean vector equality gave the expected types.
- Standalone Naga probes through the repo helper distinguished grammar failures from oracle behavior. Naga accepted parenthesized shifts and comparisons, Unicode names in isolation, the frexp controls, inferred arrays, `*&p` assignment and increment, 5e-324 and maximum abstract float, maximum f32 and f16 and tiny typed float spellings. Acceptance alone says nothing about rounding. It rejected the bare template cases, joined minus tokens, comment leakage, duplicate names, void phony assignment, conflicting diagnostics, invalid mixed-component constructors, bool XOR, mixed signedness addition and a keyword field. It also accepted unary matrix minus, as noted under T05.
- Compared the documented rules in the four author reports and IR docs to the implementation and the public [WGSL specification](https://www.w3.org/TR/WGSL/). No project material was submitted to a compiler service.

## Hurdles

- The fresh worktree had no dependencies. The offline install lacked the @types/bun archive. Installing from the frozen lockfile with scripts disabled succeeded and left tracked files untouched. A Bun shim tried to resolve a package manager and failed before executing probes. Node ran the same probes locally. Git metadata needed permission outside the worktree.
- Most obvious name tests passed. To make the scanner miss a name after hex e, I had to start the snippet with something other than 0x. Seeing an already declared local again usually works. Sharing it across two functions exposes the lifetime of the visited set.
- A green compile conceals name capture. A deliberately different local type makes that failure visible to Naga. The same-type control demonstrates why it matters. The compiler also accepts at least one operation excluded by the current WGSL tables. For that reason operator tests target the signature rules directly.
- A cycle in an expression can be dangerous to feed to an unguarded walk. V01 stops after validation. The stack probes use finite acyclic inputs.

## Where the brief or the plan was wrong

- Validation is currently a category and data check. Acceptance does not establish a well-typed program. Some of the requested malformed cases need contextual checks, and raw text cannot be fully checked by the kind table. Keep that distinction explicit if generator tests will rely on it.
- Treating every expression count as identity loses constant equivalence and accidentally grants equivalence to a shared override expression. Only bare references to the same override get that exception. A second type comparator in the printer also disagrees with typing on intrinsic structs.
- Existing parity tests lock in a concrete result for an abstract shift and allow mixed concrete constructor components. A schema comparison cannot settle WGSL behavior. Keep the intentional JS and std adjustments distinct from the signatures the parser and printer rely on.
- The intended single tokenizer is already split between `tokenize.ts` and D166–223. A targeted set of token-boundary cases finds failures missed by well-typed random modules. The fallback assumption that every dependency goes through a name lookup also misses raw text and explicit use edges.

## Limits and uncounted questions

- I did not run tgpu.resolve, the full monorepo, browser, GPU, Dawn/Tint, corpus equivalence, bundle or timing benchmarks. I did not rerun the author's external 20,000 seeds. The tests concern the isolated IR. No product fixes or snapshot updates.
- I did not exhaust all storage formats, builtin signatures, immediate feature interactions, vendor diagnostics, unrestricted pointers, buffer view lowering, subgroup capabilities or GLSL. I did not test a pointer to a handle as a valid case. WGSL disallows taking that address.
- Uncounted questions include mutable objects stored in target data, behavior when previously emitted bindings are assigned different numbers, and how the linker should distinguish a prior fixed-name reference from a raw redeclaration. The state contract asks targets to replace data rather than mutate it. I did not treat a caller violating that instruction as a rollback bug.
- There is no test here asserting that an arbitrary reordered set of equally hinted roots must give byte-identical code. The implemented stable sort intentionally preserves ties and barriers. The S07 threshold depends on the JS engine.

