# Fix D, places: D05 to D10

Branch `ir-v2-fix-d-places`, final head `6c0895465`. It contains `ir-v2` at `f9585a926` (merged last in `f71edfc54`).
Nothing was pushed. No commit is `SHARED:`: no other task needs these changes.

Commits on the branch, oldest first:

| Commit | What |
| --- | --- |
| `815ed386e` | Capture rule in `Generator.after` (D05, D06, D07), compound assignment and `for` initializer freed |
| `465db8754` | D08: `for...of` over a copy iterates a local copy; the same for a copy passed to a pointer parameter |
| `3f929b97c` | D09 and D10 in `removePointers` |
| `09fd2f1ed`, `15f89080c` | Types, formatting, one lint warning |
| `3a0708753`, `51060de35` | Smaller capture: a place stays a place with its indices captured (needed for the size budget) |
| `6c0895465` | Formatting of the hoisting tests |

The merges are `43ed885f2` and `f71edfc54`. In `f71edfc54`, `after` takes `places` before the variadic arguments that the
speed task added. `ordered` passes 0, as the speed task's note asked.

## The capture rule (D05, D06, D07)

**Cause.** `Generator.after` captured every operand the same way: it copied it into a `let`, or threw for a pointer. An atomic
was copied (D05). A `d.ref` local threw (D07). Assignment had no capture at all: the right side of an assignment to anything
but a plain variable ran under `withoutHoisting`, so any hoist was rejected (D06).

**Rule.** It lives in one place, `Generator.#capture`, and in `docs/ir-generation.md` under "Evaluation order":

- A value no statement can change stays as it is: a literal, `let`, `const`, parameter or override.
- A value that can be copied and isn't written is copied into a `let`. This includes reads of variables.
- Anything else stays a place: an assignment's target, an atomic, a runtime-sized array, a texture, a sampler, a pointer.
  The indices in it are captured by the same rule, and so are the pointers it reads through (`*p`). So `a[f()] = e`
  becomes `let i = f(); … a[i] = e`, and `atomicAdd(&atomics[next()], …)` becomes `let i = next(); … atomicAdd(&atomics[i], …)`.

No address is ever saved in a `let`. My first version saved the address of an unstable place in a pointer `let`, and needed
a special case for vector components, whose address WGSL can't take. Keeping the place and capturing its indices is the same
evaluation order. It is smaller and prints code that reads like the source. It also never gives a pointer `let` a
`local-def` origin, which could have patched it into a `var`.

An assignment's target is captured as a written place before the right side, which is the order JavaScript uses. A compound
assignment `t op= e` passes its target twice: once as the place, once as the old value. When the right side hoists, it becomes
`t = old op e`, with `old` read before the right side's temporaries. When nothing hoists it prints `t op= e` as before.

**Freed by the same reasoning.** The brief asked whether compound assignment and `for` initializers could be freed. They can.
Compound assignment reads its target before the right side, which the second operand covers. A `for` initializer runs once,
so its temporaries go before the loop (`headerStatement` passes the outer `out` as the destination). The loop test and update
still reject a hoist, since they repeat. A hoist inside an index of an access (`a[i]`) is still rejected. That case is out of
this task's scope, and the contract text says so.

**Old behaviour.** D05, D06 and D07 are regressions. The old generator produced valid output for each. The new output keeps
JavaScript's meaning: `atomicAdd(&counter, …)` on the variable itself, `bump(&local, …)`, and `p.a = Pair(a, b).b` after the
temporaries.

**Tests.** `packages/typegpu/tests/fix-d.hoisting.test.ts` has 43 tests. Every shader is checked by Naga. Where JavaScript can
run the function, `compileToJs` must agree with `tgpu.simulate`.

- Atomics: `atomicAdd`, `atomicSub`, `atomicMax`, `atomicExchange`, `atomicStore`, and elements chosen by a variable or by a call.
- Pointers: a `d.ref` local, a forwarded pointer parameter, an implicit pointer alias.
- Strict pointer parameters, checked as shaders: a whole private array, and an element chosen by a variable or by a call.
- A runtime-sized storage array passed to a pointer parameter. This one is checked by output only, because Naga has no
  `unrestricted_pointer_parameters`.
- Textures and samplers (`textureSample`, `textureSampleLevel`, `textureLoad`).
- Struct reads from a function variable, private, workgroup, uniform and read-only storage. Also a whole private array, a
  scalar, a local, and a member whose index has side effects.
- D06 targets: a member of a local, a private element, an element chosen by a variable or by a call, a whole element, a vector
  component of an element, and `v[idx]`.
- Compound operators: `*=`, `<<=` on u32, vector `+=`, and swizzle `+=`, plus a compound that hoists nothing (output kept).
- Two `for` initializers, and a `for` update hoist that is still rejected.

## D08: `for...of` over a copy

**Cause.** `forOfStatement` turned the iterable box into a node before it looked at it. The `Copy` marker was lost, and the
element alias pointed into the original array.

**Rule.** When a `Copy` is iterated and its elements are not scalars (an element alias could write it), the copy is first
stored in a local of its own: `var copy = arr; for (…) { let e = &copy[i]; … }`. This is what `const c = std.copy(arr.$)`
followed by the loop does. The local starts as a `let` with origin `local-def` and is patched into a `var` when an element is
written. A copy of a vector, or of anything with scalar elements, needs no local, because the loop variable is already a
value. The same function (`iterated`) serves the unrolled path.

**Same pattern elsewhere.** The brief asked to check other places that call `toNode` before a check that needs the box. One more
was wrong: passing a copy for a strict pointer parameter. `zeroFirst(std.copy(local))` printed `zeroFirst(&local)` and wrote
into the original. A private array gave an invalid-IR error. A copy passed for `ptrPrivate` was accepted without an error. Now
the copy gets a local of its own (`var copy = local; zeroFirst(&copy)`). A copy for a pointer into another address space is
rejected: a function-local copy can't be a private pointer. Both cases share `ownNode` in `tgsl/gen/copy.ts`.

**Old behaviour.** The old generator rejected the loop. Iterating a copy is what the brief preferred, and the hoisting rule
allows it. The output is valid, and it matches JavaScript in the three-way checks.

**Tests.** `packages/typegpu/tests/fix-d.copies.test.ts` has 12 tests:

- `for...of` over `std.copy` of a private array, over a schema-call copy, over a copy of a local, over a copy of a struct
  member, and over a workgroup copy, plus a loop that only reads.
- An unrolled loop over a copy, and a vector copy that needs no local.
- A copy whose expression has side effects, evaluated once before the loop.
- A copy passed for a function pointer parameter, a copy of a private variable passed the same way, and a copy for a private
  pointer (rejected).

## D09 and D10: `removePointers`

**Cause of D09.** `isStable` called every parameter stable. After the pass, a pointer parameter is a by-reference parameter
(GLSL `inout`, JavaScript `.$`), so reading it reads memory that a later statement can change. An alias `const e = arr.$[i.$]`
then read `i` at each use, after `i.$ = 2`.

**Rule for D09.** `isStable` is now a closure inside `removePointers`. A parameter in `byReference` is not stable. The predicate
is asked on rewritten nodes, which are the same parameter objects that `byReference` holds. A computed index (`i + 1`) or a
member read (`index.k`) was already unstable, so it was already saved. Those cases are guard tests.

**Other predicates.** The brief asked about predicates evaluated on a lowered module. I searched `wgsir/passes`, `wgsir/js` and
`packages/typegpu-gl/src/glsl`. There is no other stability or purity predicate. I found two GLSL lowerings that print an
operand twice. Neither is in this task's findings, so neither is fixed:

- `lower.ts:244`: float `%=` becomes `lhs = rem(lhs, rhs)`, which prints `lhs` twice. An effectful index in `lhs` would run
  twice.
- `lower.ts:194–197`: `textureLoad` repeats `level` in a `textureDimensions` call.

**Cause of D10.** Every pointer parameter became by-reference, including a pointer into a uniform. ANGLE rejected
`helper(inout S s)` called with `u`, because a uniform is not an l-value.

**Rule for D10.** A pointer parameter whose access is `read` (uniform, read-only storage) is not added to `byReference`. GLSL
prints it as a plain parameter, which is `in`. JavaScript passes the value, and nothing writes through it.

**Old behaviour.** D09 is now correct in GLSL and JavaScript: `uint idx = i; i = 2u; arr[idx].x = 1.0;`. For D10, the old
generator was invalid in another way. The new output `float helper(S s)` with `return helper(u);` compiles in ANGLE.

**Tests.**

- `packages/typegpu/tests/fix-d.pointers.test.ts` (4 tests). Each runs three ways: direct call, `compileToJs`, `tgpu.simulate`.
  The review's case, a computed index `i.$ + 1`, struct-member indices into a 2D grid, and an index read at each use when
  nothing aliases it.
- `packages/typegpu-gl/tests/fix-d.places.test.ts` (7 tests):
  - D09: a computed index saved, struct-member indices saved, a value parameter's index left as it is.
  - D10: a uniform passed by value; a uniform next to an `inout` parameter; function and private pointer parameters stay
    `inout`.

## The new tests on the head without the fix

I ran the four new test files on `ir-v2` at `f9585a926`, which lacks the fix: 46 of 66 fail. The 20 that pass are guards for
behaviour that was already right:

- plain value copies before a hoist
- a compound that hoists nothing
- the `for` update rejection
- the vector copy without a local
- D09 cases with computed or member indices
- the D10 `inout` cases

## Checks

All of the following ran on the final head `6c0895465` or its parent merge `f71edfc54`. The last commit only reformats a test file.

| Check | Result |
| --- | --- |
| `vitest run --project='!browser'` | 405 files, 5250 passed, 1 expected fail, 2 skipped, 1 todo, 0 failures |
| `tsc --noEmit -p packages/typegpu` and `-p packages/typegpu-gl` | clean |
| `oxlint` and `oxfmt --check` on touched files | clean |
| `pnpm run test:style` | exit 0 |
| `pnpm run test:circular-deps` | no circular dependency |
| Naga on the new tests' WGSL (`validate.ts`) | 54 of 55 valid. The invalid one is the storage pointer parameter test: Naga lacks `unrestricted_pointer_parameters`, as the test says |
| ANGLE on the new tests' GLSL | 50 of 50 programs compile |
| JS three-way libraries harness (`js-target/jsLibraries.test.ts`) | 74 functions, 2226 cases, identical to the same harness run on the head without the fix |
| Function isolation property test (`tests/gen/evaluation.test.ts`), fix-f3 hoisting tests, review-c1 tests | pass (in the full suite) |

Notes on two of the checks:

- **ANGLE.** The harness is `ir-v2-gen-gl/validate-glsl.mjs`, with each GLSL program wrapped as a GLSL ES 3.00 fragment
  shader. Ten tests have no GLSL because they use workgroup or storage variables, which GLSL lacks. Two tests first used
  arrays of arrays, which GLSL ES 3.00 lacks. I changed their inputs to arrays of structs.
- **JS harness.** `perlin2d.computeJunctionGradient` and `perlin3d.computeJunctionGradient` exceed the 2e-5 tolerance on
  both heads, so they are not caused by this change.

## Corpus proof

- Capture: `corpus-final`, made from `f71edfc54`.
- `compare.ts` against `corpus-3/base`, then `check.py`: exit 0, no new ledger rows.
- Counts: 744 accepted (the same as before), 379 added (62 of them new tests), 900 equivalent, 416 equivalent-canonical,
  1238 identical.

Diff against a capture of the start head (`corpus-merged`, `7d6ec24c5`, made the same way): 78 entries differ. 62 are the new
tests. The other 16:

- 6 review-D entries:
  - D05, D06 and D07 now resolve (before: error).
  - D08 iterates `var copy = arr`.
  - D09 GLSL saves `uint idx = i`.
  - D10 GLSL prints `float helper(S s)`.
- 9 `rawFn.test.ts` entries and 1 `targetOptions.test.ts` entry. These use `names: 'random'`. Each is identical to the start
  head once identifiers are renamed in order of appearance.

No other printed output changed.

## Size

Bench: `size-speed/bench/bundle-size.mjs`. The numbers are bytes, with brotli in brackets.

| | esbuild resolve | esbuild data | Rolldown resolve | Rolldown data |
| --- | --- | --- | --- | --- |
| `e8c1bee0d` (start, via `7d6ec24c5`) | 335,151 (90,208) | 43,563 (11,271) | 214,027 (59,853) | 41,753 (10,590) |
| `f9585a926` (merged `ir-v2`, no fix) | 335,327 (90,325) | 43,563 (11,271) | 214,183 (59,964) | 41,753 (10,590) |
| `f71edfc54` (this task) | 335,871 (90,589) | 43,563 (11,271) | 214,689 (60,246) | 41,753 (10,590) |

- This task against the head it merged (`f9585a926`): resolve **+264 B brotli** (esbuild) and **+282 B brotli** (Rolldown),
  +544 and +506 raw bytes. Data +0. Both are under the 300 B budget.
- Against `e8c1bee0d`: +381 and +393 B brotli. That includes +117 and +111 B from the speed task, which `ir-v2` gained after
  `e8c1bee0d`.
- The first version of the fix was +383 and +345 B over `e8c1bee0d`. I made it smaller by keeping places as places,
  removing `isFixedPlace` and the vector special case.
- Brotli moves by up to ±90 B when only a few raw bytes change, because the minifier renames identifiers. A one-line change
  that removed 4 bytes added 182 B of esbuild brotli once, so I reverted it.

Results files: `size-speed/bench/results/bundle-fix-d-places-{base-e8c1bee0d,base-f9585a926,after}.json`.

## Timing

`buildwl.mjs` built `places` (this head) and `placesbase` (`f9585a926`, no fix). Then `inter3.mjs places base head0 placesbase places`
ran on Node. Paired median against `base`:

| Workload | `head0` | `placesbase` | `places` |
| --- | --- | --- | --- |
| particles | −26.7% | −34.7% | −34.5% |
| procedural | −42.4% | −43.2% | −43.9% |

This change doesn't move resolve time. In the interleaved run, `places` allocated 0.56 MB per particles resolve against 0.54 MB
for `placesbase`. A separate run of 15 samples per variant gives the same median for both (555 KB). On the path where nothing
hoists, there is no closure or array per operand. Each assignment statement allocates one small array of operands.

## Left failing or not fixed

Nothing in the suite fails. These are known and left alone:

- `tgpu['~unstable'].simulate` evaluates the index of a compound assignment's target twice. After `arr.$[next()]! *= …`,
  `simulate` gives 2103 where JavaScript gives 1203. The `*=` test pins the JavaScript value 1203 and says why. This is a
  defect of `simulate`, not of the generator.
- GLSL float `%=` and `textureLoad` repeat an operand (see D09 above).
- A hoist inside the index of an access is still rejected, as before.
- Naga rejects a storage pointer parameter. The generator prints valid WGSL with `unrestricted_pointer_parameters`, which
  Naga doesn't implement.

## Hurdles

- The checkout had no `node_modules`. `pnpm install --frozen-lockfile --prefer-offline` fixed it.
- `ir-v2` moved twice during the task. The second merge conflicted in `Generator.after` (the speed task's variadic
  arguments).
- `tgpu.simulate` needs private variables with initial values, or it reads `undefined`.
- JavaScript can't pass a plain value to a strict pointer parameter. Those tests check the shader only. Their TypeScript needs
  `as never`.
- The flattener renames a hoisted `target` to `target_1`, so the regexes use `target\w*`.
- `simulate`'s double evaluation of a compound target hid the right answer at first.
- The bundle budget. Brotli noise made small trims unreliable, so I made a structural cut.

## Where the brief was wrong or imprecise

- "Those are in the contract's reject list": compound assignment and `for` header slots are named in
  `ir-v2-notes/reports/fix-f3.md` (line 62). `docs/ir-generation.md` only said "across an address evaluation that cannot
  safely be saved as a value". I rewrote the reject list in `docs/ir-generation.md` and left the fix-f3 report as history.
- "A place that becomes an argument by reference has its address taken": that is one way to do it, and my first version did
  it. Keeping the place and capturing only its indices is the same evaluation order. It needs no pointer `let` and no vector
  special case.
- Textures and samplers can't be held in a `let`. The IR validator rejects one, so the rule keeps them as places.
- `isStable` in `removePointers` is asked about rewritten nodes. The by-reference test must use the rewritten parameter
  objects, which `byReference` already holds.
- The brief names D10's fix "`in` (or `const in`)". A plain GLSL parameter is `in`, so no keyword is printed.

## Summary

- **Fixed:**
  - D05, D06 and D07: one capture rule. Compound assignment and `for` initializers are freed too.
  - D08: a copy is iterated as a local copy. A copy passed for a pointer parameter is also no longer dropped.
  - D09: by-reference parameters are unstable in `removePointers`.
  - D10: read-only pointers are passed by value.
- **Not fixed (outside the findings):**
  - `simulate` evaluates a compound target's index twice.
  - GLSL float `%=` and `textureLoad` repeat an operand.
  - A hoist inside the index of an access is still rejected.
- **Checks:**
  - Full suite: 0 failures.
  - tsc, oxlint, oxfmt, `test:style` and `test:circular-deps`: clean.
  - Corpus gate: exit 0, no new rows. Every difference from the start head is explained.
  - Naga: 54 of 55. The rejected one is a known Naga limit.
  - ANGLE: 50 of 50.
  - JS libraries harness: unchanged.
  - Size: +264 and +282 B brotli on resolve against the merged `ir-v2`, under budget.
  - Timing: unchanged.
