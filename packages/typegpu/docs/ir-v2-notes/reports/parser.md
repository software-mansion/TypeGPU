# WGSL parser and raw lowering

Branch `ir-v2-parser` at `54af28f57f9b6fbcbac95b57a4958387cbb650b4`, based on `f68ea99c72eaa90cbfa98285f314e48b4317ee70`. Four local commits in `<worktree>`. No push or PR. S is the directory above this report.

## Results

- All **2,164 of 2,164** Naga-accepted WGSL entries in `S/corpus-3/base` parsed, passed `assertValidModule`, printed, passed Naga again and reparsed to structurally equal graphs. The source set had 2,727 WGSL entries. Naga rejected 563 originals, including incomplete records. Each entry, including each record, was checked separately.
- The unmodified independent **wgsl-equiv** checker returned **equivalent for 1,707/2,164 (78.88%)**, annotation for 175 and different for 282. The strict acceptance requirement is not met. All 457 mismatches are classified below. None is unexplained. I did not edit the checker or give production code a dependency on it.
- **15,000/15,000** seeded random programs passed validation, print → parse → validate → print → parse → validate and structural comparison. Naga 30.0.1 accepted all 15,000 originals and all 15,000 reprints. I also ran `lowerRaw` directly on every generated graph, checked validation and idempotence by identity, and ran Naga on those 15,000 prints. All passed. Input, round-tripped and directly lowered totals were 31,332,806, 31,211,549 and 31,269,851 UTF-8 bytes.
- The default resolve bundle changed by **0 bytes** with each bundler. All 358 named tsdown tree-shake cases have identical sizes before and after.

### How to use it

Import the optional files directly under `packages/typegpu/src/wgsir`. No top-level TypeGPU exports changed.

```ts
import { parseWgsl, parseFunction, parseFunctionBody, parseExpression } from './parse.ts';
import { lowerRaw } from './lowerRaw.ts';

const twice = parseFunction('fn twice(x: f32) -> f32 { return 2 * x; }');
const scope = new Map([['twice', twice]]);
const expr = parseExpression('twice(1)', scope);
const block = parseFunctionBody('{ return twice(x); }', {
  params: twice[3], returnType: twice[1],
}, scope);
const unit = parseWgsl('fn f() -> f32 { return twice(1); }', scope);
const lowered = lowerRaw(module, scope);
```

All scope arguments are optional and take a `get(name)` lookup for IR nodes. Local names win, then module declarations including forward references, then the supplied scope, then predeclared names. Unbound types and callees are external names. Bare values are external values. `unresolvedType` represents an unavailable result, so consumers can diagnose missing bindings without treating a value as void. Supply typed externals to targets that need closed graphs. A body is braced. The parser binds the actual parameter nodes by their source names and checks the presence of values on returns against the signature.

The parser shares `tokenize.ts` with `rawSource`. The latter owns JS external lookup, namespace traversal, shorthand shell headers and automatic schema aliases. Run that existing front end during generation. The parser takes complete WGSL syntax or typed parts. Calling the schema-aware shell reader here would rescan the header, lose typed holes, and add schema dependencies. I adapted v1's declaration indexing, grammar branches and builtin families. Each top-level declaration is parsed once on demand with its own local scope. There is no temporary AST or back-edge patching. Diagnostics are SyntaxErrors with line, column and expectation.

For the generator, use a WGSL `rawDeclKind` with a `rawSelf` hole at a generated declaration name. Put structured declarations, expressions and type nodes into holes instead of spelling hints. Put zero-width `useKind` dependencies in the parts. A literal multi-declaration fragment needs no self hole. All reachable WGSL declaration fragments are indexed before parsing, including those reachable through uses. Literal names in siblings resolve even when a sibling appears later. No lookup by generated hint. Separate occurrences of an expression snippet inside raw functions see the local parameters and variables at the occurrence. A void expression statement receives a terminator on a fresh line. Raw statements supply their own terminators. Consecutive raw statements can share local declarations.

For GLSL, call `lowerRaw(module)` before discovery. It preserves GLSL text, collects directives, expands declaration fragments and binds structured externals that name literal WGSL declarations. It uses iterative postorder plus `mapChildren` for structured operands. It preserves unchanged node identity and the input binding table. Changed paths are rebuilt. No cross-resolve cache, no writes into input nodes. Re-lowering a fully structured module returns that module. Reuse an already lowered graph when a linker needs stable identity across calls. A fresh call on the same raw input can create new parsed declaration nodes. Use `entryPointOf` on the resulting functions. GLSL still needs its own builtin implementation, stage lowering and policy for unresolved names.

## What changed outside parsing

- `index.ts`, `meta.ts`, `wgsirMeta.test.ts`, `wgsirFlatten.test.ts` — added bare `unresolvedType = 265` for incomplete external signatures. Generation-only `unknownType` still fails validation. Added `subgroupSizeKind = 528`, layout `v`, for the [subgroup size attribute](https://www.w3.org/TR/WGSL/#subgroup-size-attribute). Both new kinds are excluded from the Naga every-kind fixture. Explicit tests cover them.
- `BlockNode` has optional trailing attributes (layout `SA`), and `SwitchNode` has optional trailing body attributes (`eKA`). Old tuples still work. Moving a diagnostic from a switch body onto the whole switch affects the selector. An extra nested block inside `continuing` can move `break if` out of its legal position. Printer and validator support both tails. See [WGSL continuing](https://www.w3.org/TR/WGSL/#continuing-statement).
- `BufferTypeNode[1]` is a number or expression (layout `v`), just like an array count. The new [buffer view grammar](https://www.w3.org/TR/WGSL/#buffer-view-builtin-functions) allows symbolic sizes. `layout.ts` uses its existing constant reader. Symbolic expressions still need evaluation before CPU layout. `AtomicTypeNode[1]` also accepts vec2u for [atomic store min/max](https://www.w3.org/TR/WGSL/#atomic-store-min-max). Validation, equality, eight-byte size and alignment updated.
- `meta.ts` now rejects abstract integers outside signed 64 bits and finite f16/f32 payloads outside the printer's range. New negative cases cover all three.
- `typing.ts`, `wgsirTyping.test.ts` — abstract shifts retain their left basis under [WGSL shift rules](https://www.w3.org/TR/WGSL/#bit-expr). Constructor arity checks only compare an array's length numerically when the count is a number. Common argument and component inference reuse ranked conversions. Added default access and address-of typing. The latter follows nested pointer accesses while retaining the selected field's type. Concretization now handles abstract frexp/modf structs.
- `builtinTypes.ts` is a shared node-based WGSL result lookup. std's schema signatures have JS coercions, descriptor-specific argument transforms and no complete reverse lookup by emitted WGSL name. Numeric families reuse shared type rules. Vectors and matrices go through the existing interners. This covers result typing, not every validation rule of every overload.
- `flatten/wgsl.ts` reuses shared `typesEqual`, omits impossible inferred annotations on intrinsic results, prints expression-sized buffers, reconstructs bufferView and bufferArrayView template arguments from the pointer result, accepts zero-width use holes and prints body attributes and subgroup sizes. `flatten/shared.ts` derives subgroup_size_control. The default resolve path still uses the string generator.
- `docs/ir.md` records node and API decisions. `tests/internal/wgsir/roundTrip.ts` contains the single structural comparator. It reads LAYOUT, preserves sharing with a bijection on declarations, compares values with Object.is and treats struct members and attribute lists explicitly. Root order follows emitted declarations and name hints may change. Directives are sets. Unit tests check that all original declarations were emitted, and that binding an expression to the wrong parameter fails comparison.

## Independent checker differences

[All 457 keys and their categories](classification.json), [originals, outputs and raw diagnostics](corpus.json), [run](corpus-final.log), [classification totals](class.log). These are checker coverage gaps for this use of the oracle. The checker deliberately treats syntax as significant. No parser, printer, typing or IR defect remains identified by these comparisons. This is a classification after review, not a proof of semantic equivalence.

| Cause | Entries, overlapping |
|---|---:|
| Explicit versus inferred declaration annotation | 236 |
| Numeric spelling or rounding to the literal's declared precision | 156 |
| Trailing workgroup dimensions equal to one | 90 |
| Default case spelling | 22 |
| Explicit versus inferred array constructor parameters | 13 |
| Empty statements, including commented-out logging | 12 |
| Duplicate, grouped or ordered enable directives | 7 |
| Vector type shorthand | 2 |
| Alias expanded to its underlying type | 2 |
| Discarding a non-must-use call with a phony assignment versus calling it bare | 1 |

[common.ts](common.ts) uses the checker only as an oracle. [classify.ts](classify.ts) reruns comparison on temporary text after diagnostic normalizations and removes unnecessary steps. Every mismatch then compares as equivalent or annotation. This does not change the strict pass rate. I used the parser's numeric values in this triage step and checked every distinct numeric rewrite independently with Naga, **217/217** [constant assertions](numeric.wgsl). The typed graph check separately covers constructors and annotations. The original source and the actual print always go to Naga unmodified.

### Size and time

Minified browser ESM / Brotli bytes. Node 26.15.1, esbuild 0.25.12, Rolldown 1.0.0-beta.45, default Brotli quality 11. [Measurement script](measure.mjs), [results](measure-final.log).

| Entry | esbuild | Rolldown |
|---|---:|---:|
| parse.ts, all four functions | 31,613 / 10,552 | 31,027 / 10,357 |
| lowerRaw.ts alone, including its parser | 36,582 / 12,262 | 35,964 / 12,040 |
| Both | 37,082 / 12,430 | 36,467 / 12,149 |
| Default resolve before and after | 304,358 / 75,802 | 180,757 / 46,141 |

Ran `node S/bench/bundle-size.mjs "$PWD" --label parser-before` and `--label parser` under timeout on the starting commit and final head. [Before](../bench/results/bundle-parser-before.json) and [after](../bench/results/bundle-parser.json) match in all three repetitions for resolve, data and all exports. Unbundled package JS is larger by 5 files, 57,790 bytes raw and 13,469 bytes summed Brotli. Generated tree-shake fixtures and compared [before](before.json) and [after](after.json) for `node runTests.ts named --tsdown`. All 358 match, zero parser diagnostic strings found. I did not test namespace or webpack variants.

Milliseconds per parse, median (min–max) of ten 20-parse batches. Four warm-up batches per bundle. Bundles ran in alternating order in one Node process on a shared Apple M5 Pro. Timing excludes printing, validation and imports. Naga also accepted all three timing inputs.

| Text | esbuild | Rolldown |
|---|---:|---:|
| S/bench/procedural.wgsl, 255 functions, 118,928 B | 3.56 (3.27–3.93) | 3.94 (3.64–4.57) |
| The same 255 functions printed by v2, 70,202 B | 3.07 (3.01–3.26) | 3.22 (3.05–3.29) |
| Flattener fixture, 255 tree functions plus wrapper, 142,514 B | 8.83 (7.91–9.56) | 10.30 (9.25–12.34) |

## Checks and reproducibility

Run from the branch's worktree, set P to this report's directory. Scratch scripts use absolute paths to this worktree. Every run had a timeout.

- `pnpm exec tsc --noEmit -p packages/typegpu` clean. Type-aware oxlint with zero warnings and oxfmt check passed on all 16 changed TS files. Markdown is excluded by this repo's formatter. No snapshots updated.
- Focused typing, meta, flatten and parser tests passed. Final parser file has 63 passing tests, including the Naga pair test and a 6,000-call structured chain. [Full non-browser suite](unit-final.log) with four workers, individual examples excluded and updates disabled, 296 files, 4,723 passed, 15 expected failures, 2 skipped, 1 todo, zero unexpected failures. No browser, GPU execution, built-package test suite or cross-target runtime tests.
- `timeout 240 node --stack-size=6144 "$P/common.ts" corpus`, then `timeout 90 node --stack-size=6144 "$P/classify.ts"`. Naga 30.0.1 on PATH. The corpus run includes individual example shaders. [Input diagnostics](diag.json) preserve the original rejection list in corpus order.
- `timeout 750 node --stack-size=6144 "$P/common.ts" fuzz 15000` ran Naga separately on each side. [First run](fuzz.log). Final [bulk.ts](bulk.ts) run with `timeout 360 node --stack-size=6144 "$P/bulk.ts"` additionally checks lowering, runs the in-repo round-trip helper and uses Naga bulk validation in groups of 300 files. [Log](bulk.log). Seeds 0–14,999 using the flattener's randomModule. Additional [lowering smoke test](rawcheck.log) covered the every-kind module and 1,000 seeds.
- [Malformed input probe](malformed.ts) truncated, deleted tokens and inserted semicolons throughout the every-kind source. 3,994 positional SyntaxErrors, 446 parsed graphs passing shape validation, zero other exceptions. Semantic validity is a separate compiler check.

## Hurdles

- The fresh worktree needed the locked dependencies. The offline store lacked @types/bun. Normal frozen installation succeeded. Git metadata and the tree-shake generator's tsx pipe needed sandbox approval.
- The shared forbidden-name set also reserves sampler, storage and uniform for generated names. Initially this rejected 665 valid entries. They are legal tokens in WGSL. A further four entries exposed address-of returning the enclosing pointer's store type instead of the selected field. Both fixed and rerun.
- A long decimal in an example, 1.0899999737739563f, demonstrates that converting through a JS number and then Math.fround can double-round. Naga agrees with direct rational rounding. Hex subnormals can underflow if the exponent is scaled separately. Typed decimal and hexadecimal floats use exact integer arithmetic before one rounding step.
- Early tests accidentally omitted enable f16 and used a reserved function name. Corrected the inputs. A lint warning on mutating sort was fixed. No external checker source changes.
- Remaining limits include recursive source parsing and forward-reference depth, no full semantic validation or constant evaluator, and no reuse of changed declarations across distinct raw-lowering calls. Targets should pass typed bindings or diagnose unresolvedType. The per-block textual scope of raw statement fragments does not turn structured name hints into bindings. Use explicit node holes for structured dependencies.

## Where the brief or the plan was wrong

The syntax oracle is valuable, but strict syntax equality cannot be the success criterion for all of the planned canonicalizations. Both explicit and inferred annotations occur in this corpus. Both one- and three-argument workgroup sizes occur. The IR intentionally gives each pair one representation. Adding spelling flags would undo that decision. Keep the unmodified strict result visible, then classify differences with separate graph checks and compiler checks. Also, statement and body diagnostics can cover different code. The earlier recommendation to hoist body attributes loses scope. Optional body attribute lists let existing producers keep their tuples.
