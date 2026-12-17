# Review B: what v2 changed on the string generator

Branch `ir-v2-review-b`, from `252de3cbf`. Head `dd1596a9c`. Three commits, test files only. No product code changed. Not pushed.

I reviewed three merged steps written by other agents: the linker with namespaces removed, the standard library as data, and the raw WGSL front end. I compared them against the base `7036dcd12`.

**Result: 7 reproduced findings, 8 failing tests.**

The default path held up well. Over 1.1 million differential cases, std and constructor calls, operators, textures, GLSL and the CPU side match the base wherever the call has the right number of arguments. The raw front end's differences from base were all intended changes, apart from the Three port's handling of its directives. The defects are in the linker's edges and in how the Three port reads the linker header.

## Findings

Test files:
- `packages/typegpu/tests/review-b.link.test.ts`: findings 1, 2, 3, 4, 7.
- `packages/typegpu/tests/review-b.std.test.ts`: finding 5.
- `packages/typegpu-three/tests/review-b.three.test.ts`: finding 6, two cases.

Every test fails today, and each one fails for the reason it states. I also ran passing controls in the scratch harness (`harness/tests-rb/controls.test.ts`):
- Finding 1: without the failed request, and with a failed request on the same root, describing works.
- Finding 2: each template alone validates with Naga.
- Finding 5: the call with the right number of arguments validates.

| # | Severity | Finding | Survives the IR? |
|---|---|---|---|
| 1 | Crash | A failed request leaves its root in the linker's log generator. Every later request of another root throws. | Survives |
| 2 | Invalid output | The directives of every template and declaration go into every output of the linker. Two templates with different diagnostic severities make every output invalid. | Survives |
| 3 | Cosmetic | The linker header gets a template's directives again on every describe. | Survives |
| 4 | Crash, wrong output | Private-use characters U+E000…U+E001 in user WGSL are read as linker tokens. | Dies |
| 5 | Behaviour change, invalid output | Extra arguments to a std function are printed into the WGSL call. Base dropped them. Nothing reports an error. | Survives |
| 6 | Invalid output (Three) | The Three port drops an `enable` of a declaration unless the directive starts its line. | Survives |
| 7 | Cosmetic | A template that declares a reserved name gets an error saying the name was given to another declaration. | Survives |

### 1. A failed request poisons the log generator with its root

Minimal input:
1. Make a linker.
2. `describe([uniformOfRootA, fnThatThrows])` throws, as it should. It commits nothing (`records` is empty).
3. `describe([uniformOfRootB, fnWithConsoleLog])`.

Expected: step 3 succeeds. The linker has no root yet.

Actual: step 3 throws "Found resources originating from different roots in a single resolve (root 1: second; root 2: indexBuffer, dataBuffer)".

Fault: `link.ts:300`. `describe` calls `#logGeneratorFor(root ?? this.#root)` before generating. `#logGeneratorFor` (`link.ts:260`) creates the linker's single `LogGeneratorImpl` with that request's root and keeps it even if the request fails. `#root` is only set on publish (`link.ts:443`), so the root check passes. The log buffers are then created on the dead request's root.

This breaks the rule "a request that throws commits nothing". It is different from known defect 2, where a helper described without a root loses logging. Fix: create the generator for the root when the request publishes, or drop it when a request that created it fails.

### 2. Directives leak into every output

Minimal input: one linker, two template requests:
- `diagnostic(off, derivative_uniformity);` plus a function.
- `diagnostic(error, derivative_uniformity);` plus a function.

`output(first.roots).code + first.tail` starts with both directives. Naga rejects it: "found conflicting `diagnostic(…)` rule(s)". Each template is valid on its own linker.

Fault: `link.ts:445` and `link.ts:459` append every template's and every record's directives to `#directives`. `get header` (`link.ts:637`) prepends them to every output.

The same mechanism has a milder variant. An `enable f16;` from a declaration that only pipeline A uses goes into pipeline B's module too. B then fails to compile on a device without `shader-f16`. I reproduced the text (`linkProbe.test.ts` P2). I did not compile it on such a device.

The interface documents `header` as cumulative. It also documents `output` as "exactly the closure of `roots`". Records already carry their own `directives`, so an output could take the directives of the records it contains. Template directives have no record, and that is the gap.

### 3. The header grows on every describe

Describing `requires packed_4x8_integer_dot_product;\nhelper` three times gives that directive three times in `linker.header`. Repeated directives are valid WGSL, so this is cosmetic. It does contradict "describe is idempotent". Fault: `link.ts:445`, with no deduplication.

### 4. Private-use characters in user WGSL are linker tokens

Name, group and binding placeholders are spelled `<index>`, and `tokenPattern` (`linkCapture.ts:22`) matches them in any text, including user comments. With `/* N */` in a raw function's comment:
- An index past the token table makes `describe` throw `TypeError: Cannot read properties of undefined (reading 'kind')` (`linkCapture.ts:493`). This is the test.
- Index 0 rewrites the comment to the name of another declaration. It also makes the output of the raw function include that declaration, its variable and its bind group layout, through the declarer inference in `prepare`.
- A group token's index puts an unrelated layout into `usedBindGroupLayouts`.

These inputs are unlikely, but icon fonts live in that Unicode range. The whole token mechanism dies with the IR.

### 5. Extra std arguments are printed

```ts
tgpu.fn([d.f32, d.f32], d.f32)((a, b) => { 'use gpu'; return std.sin(a, b); })
```

- Base: `sin(a)`, valid. Base's hand-written emitters printed only the arguments they knew.
- Head: `sin(a, b)`. Naga rejects it, and no error is raised.

TypeScript rejects the call, so only untyped JavaScript, or code with a cast, reaches it.

The corpus has 8,699 cases with too many arguments that are valid on base and invalid on head. They cover 50 functions and arities 2 to 3. Examples: every one-argument float builtin, the derivatives, the bit counts, and `pow`, `step`, `dot`, `distance`, `atan2`, `reflect`, `cross` with a third argument.

Fault: `std/signatures.ts` (`unifyRestrictedSignature`, `returns`) accepts any number of arguments. `convertArguments` (`callArguments.ts:21`) converts all of them, and `emitBuiltin` (`dualImpl.ts:136`) prints all of them.

This survives the IR: a `builtinCall` built from the same converted list carries the extra operands. A descriptor knows its arity, so the fix is to check it there.

The opposite case is not a regression:
- With too few arguments, base printed `clamp(p0, , )`, which is invalid. Head prints `clamp(p0)`, also invalid, or throws an internal `TypeError` for `and`/`or`.
- In about 400 cases with too many arguments, head now folds a call that base rejected (`length(3, 3)` gives `3f`).

### 6. The Three port drops indented or commented `enable`s

```ts
declare('\n  enable f16;')
declare('/* half */ enable f16;')
```

`toTSL(f).build(builder)` emits `1h` and leaves `builder.getDirectives('fragment')` empty. A plain `tgpu.resolve` keeps the directive. Template literals are indented by habit, so the first form is the common one.

Fault: `typegpu-three/src/typegpu-node.ts:328` matches the header with `/^enable\s+([^;]+);/gm`. `requires` and `diagnostic` directives are never forwarded either. Fix: read the directives with the shared tokenizer (`directiveEnd` in `rawSource.ts` already does this), or have the linker expose the extension names.

### 7. Misleading error for a reserved name

`unstable_linker({ reservedNames: ['host'] }).describe([], { template: 'fn host() {}', externals: {} })` throws "The template declares 'host', which this linker already gave to another declaration." The name was reserved by the host, not given to a declaration. Fault: `link.ts:291`.

## What held up

All differential runs used one vitest process per side: head through `typegpu`, base through a worktree of `7036dcd12`. Each case resolved in its own `tgpu.resolve`, and errors and warnings were compared as text. I ran Naga 30.0.1 on every output that differed.

| Corpus | Cases | Identical to base | Differences at the right arity |
|---|---:|---:|---:|
| Std, WGSL. Every std export, arity 0–4. Arguments from 47 shapes: abstract int and float literals, negative, above i32; i32, u32, f32, f16, bool as parameter, cast of a known value and private var; ten vector types and three matrix types as parameter, known instance and var; arrays; atomics in workgroup vars. Expression and statement form. | 378,529 | 347,042 | 0 |
| Std, GLSL through `glOptions()` | 378,519 | 348,663 | 0 |
| Schema constructors (`d.f32` … `d.vec4b`, `mat2x2f`–`mat4x4f`), WGSL | 44,865 | 44,865 | 0 |
| Operators: 21 binary, 11 compound, 4 unary, all argument kinds, WGSL | 131,328 | 131,328 | 0 |
| Operators, GLSL | 131,328 | 131,328 | 0 |
| Texture functions: 19 texture and storage-texture types, both samplers, 1–7 arguments | 59,655 | 59,655 | 0 |
| CPU calls of every std function: 27 values, arity 0–3, results and error messages | 459,198 | 459,198 | 0 |
| CPU calls of constructors | 54,441 | 54,441 | 0 |
| 41 targeted cases: `**` with effectful bases, `select`, `mix`, `mul`, shifts, bitcast, `arrayLength` fixed and runtime, atomics, `workgroupUniformLoad`, `frexp`/`modf`, `refract` f16, `copy`, unused effectful calls | 41 | 41 | 0 |

About 78,000 std, 58,000 operator, 18,000 constructor and 32,000 texture cases resolve without error, so "identical" is not "identical errors". Every difference in the std corpus is a call with the wrong number of arguments.

Other checks:

- **Effect flags.** Base marks 17 sites side-effecting. Head marks the same functions: barriers, atomics, `workgroupUniformLoad`, `textureStore`, `discard`. No pure function writes. No effectful one only reads.
- **Raw front end, 92 hand-written adversarial cases** (`harness/tests-rb/rawCases.ts`, results in `results/raw-report.txt`). They cover:
  - key prefixes, keyword-like keys, keys named like builtins and types;
  - nested and numeric keys;
  - externals in template arguments, array lengths, `@workgroup_size`, `@location`, `@group`/`@binding`, `@builtin` and `@interpolate`;
  - members after `.`, over a comment and a newline;
  - constructors against calls of the same name;
  - shadowing through `for` initializers, switch cases with and without colons, nested blocks, `loop`/`continuing`, parameters, typed `var<function>`, use before a declaration, module declarations after use;
  - comments in headers, nested, unterminated, between path parts;
  - multi-line headers with attributes, template return types, struct aliases in `array<>`/`ptr<>`, a parameter named like its alias type;
  - entry functions with builtins named like externals, mentioned in a comment, shadowed by a local, used as a member;
  - directives after a comment, repeated, in the middle, `diagnostic`, `requires`, a trailing comma, mixed declarations;
  - declarations taking names a generated declaration wants;
  - Unicode and `$` keys, `$` replacement patterns.

  Head produced valid WGSL wherever base did. Every difference matches a row of the raw report's table or is a fix: in 15 cases base was invalid and head is valid.
- **The author's raw differential with a new seed:** `rawDifferential.mjs 6000 987654321` found 0 failures, with 10,836 modules sent to Naga.
- **Linker order fuzzer** (`harness/tests-rb/linkFuzz.test.ts`). 150 random programs, each with:
  - three layouts, one sometimes pinned;
  - two fixed bindings and two constants, all with colliding names;
  - a slot with specializations;
  - eight helpers in a DAG and four entries;
  - `groupsPer` `'item'` or `'link'`, and `reservedNames` on or off.

  The fuzzer describes them in random chunks and orders. After every describe it outputs every item so far, in random order. Each output was:
  - equivalent to a plain `tgpu.resolve`, under `wgsl-equiv` with group and binding numbers masked;
  - valid under Naga;
  - stable, with no variable changing its `@group`/`@binding`;
  - consistent with `usedBindGroupLayouts`, both ways.

  Zero failures. The only throws were documented pin conflicts. See "Where the plan was wrong".
- **Linker probes:**
  - two linkers sharing items, in both orders;
  - one item under two slot values;
  - a reserved name against a local in generated code;
  - a committed global name against a later local;
  - raw struct aliases across requests;
  - repeated template bodies without declarations.

  All correct.
- **Full suite:** `timeout 900 pnpm exec vitest run --project='!browser' --exclude '**/individual-example-tests/**'` gave 4,654 passed, 15 expected failures, 2 skipped and 1 todo. Exactly the 8 new tests fail (`suite.log`).
- **Static checks:** `tsc --noEmit` passes for `typegpu` and `typegpu-three`. `oxlint` with the repo config, `--type-aware` and zero warnings passes on the three files, as does `oxfmt --check`.

Pre-existing behaviour, the same on base and head, not counted:
- Pure calls as statements print `sin(x);`, which Naga rejects (`@must_use`).
- `discard;;`.
- A `vec4<f32>` return type against a `vec4f` shell is a type mismatch.
- GLSL raw bodies do not track local scopes, as before.

## What I did not look at

- Whole programs through pipelines (vertex and fragment IO, automatic locations) were not diffed by me. I relied on the unchanged snapshots and the 76 example tests the linker report ran.
- Nested describes in the fuzzer, and describes started from getters of template externals.
- GLSL templates on a linker, apart from the existing tests.
- The Three port in unusual build and analyse orders, beyond the directive finding. The existing installation tests cover several orders.
- No GPU execution, no browser project, no compilation on a device without f16.
- Bundle size and timing.
- The IR modules (`wgsir/*`) beyond the tokenizer.

## Hurdles

- **Autonaming.** Loading two TypeGPU copies in one vitest file breaks autonaming. Each copy overwrites `globalThis.__TYPEGPU_AUTONAME__`, and the second copy's `$internal` symbol rejects the first copy's objects. I ran base and head in separate test files, one worker each.
- **Silenced logs.** `console.log` and `console.error` from passing tests are silenced by the test setup. Probes write to files instead.
- **My own misuse.** My first raw cases misused `declare`: its key must appear in the text, and a declare resolves to nothing at its use site. I discarded those results instead of reporting them.
- **Shell and Naga.** The Naga runner failed at first on `xargs` line length because of the long scratch path. Running it inside the folder fixed that.
- **Over-arity noise.** Most "differences" in the corpus were calls with the wrong number of arguments. Filtering by each function's real arity reduced 31,000 differing cases to the single finding 5.

## Where the plan or the reports were wrong

- **Pins on an incremental linker are order-dependent.** The rules say "a pin that moves an already numbered layout throws". In practice an incremental linker also throws when a new pinned layout wants an index that an earlier unpinned layout or the catch-all already took. This holds in `'link'` mode too, where a one-shot `unstable_link` of the same items succeeds, because it numbers pins first. 21 of 150 fuzz seeds hit this. The message for `'link'` mode ("are both used by the shader … (set with '.$idx()')") does not say that the order of describes caused it. This is inherent to "numbers never change". It deserves a sentence in the docs rather than a fix.
- **The linker report's claim that "describe is idempotent"** does not hold for the header (finding 3). Template requests that declare names cannot be repeated at all; that is by design (V28).
- **The std report's "no std file constructs shader text … ordinary calls only print a name"** is true, but printing every converted argument is what made finding 5. The old hand-written emitters bounded the arity implicitly. A descriptor should carry its arity for the IR's `builtinCall`.
- **The Three port's header regex** (finding 6) is exactly what the raw step set out to remove: one tokenizer for user WGSL. It was written after that tokenizer existed.

## Files

- `REPORT.md`: this file.
- `harness/`: the generators (`genFactories.mjs`, `genOps.mjs`, `genTex.mjs`) and the test-side runners and probes (`tests-rb/`).
  - These are scratch tools. They import base by an absolute path that no longer exists, since the worktree was removed.
  - To rerun, put them in `packages/typegpu/tests/rb/`, recreate the base worktree, and update `B` in the shard files.
- `compare.mjs`, `naga.mjs`, `rawshow.mjs`: comparison and Naga classification.
- `comparisons.txt`: per-corpus summaries.
- `results/`: raw cases and targeted cases for both sides with reports, and the raw differential log.
- `suite.log`: the full suite run.

The base worktree under `review-b/base` was removed and the large outputs deleted.
