# WGSL acceptance checks

Run from the repository root with Node 24+ and the same Naga version on both sides. Use an empty directory outside the repository for each capture. Run the same tests on both checkouts. Preserve test names and call order.

```sh
tool=packages/typegpu-testing-utility/wgsl-equiv
SHADER_CORPUS=/tmp/old SHADER_CORPUS_CONTINUE=1 timeout 900 pnpm exec vitest run \
  --config "$tool/corpus.config.mts" --project='!browser' --maxWorkers=4 --update=none
```

Repeat on the candidate checkout with `SHADER_CORPUS=/tmp/new`. Check the Vitest failures and run the comparison even if snapshots fail. The larger Node stack handles the regression with 2,999 nested calls to `max`.

```sh
timeout 600 node --stack-size=6144 "$tool/compare.ts" /tmp/old /tmp/new
timeout 600 node --stack-size=6144 "$tool/compare.ts" /tmp/old /tmp/new --file=packages/typegpu/tests/rawFn.test.ts
timeout 300 node "$tool/validate.ts" /tmp/new > /tmp/new-naga.json
timeout 600 node --stack-size=6144 "$tool/prove.ts" /tmp/old
timeout 30 node "$tool/checks.ts"
timeout 30 node "$tool/compare.ts" old.wgsl new.wgsl
```

## Capture

Only the corpus config installs these Vite transforms. It wraps the public exports in `typegpu/src/tgpu.ts` (resolve and resolveWithContext) and `typegpu/src/indexNamedExports.ts` (unstable_link and unstable_linker). It observes `createShaderModule` in the mock device in `typegpu-testing-utility/src/extendedIt.ts` and `gl.shaderSource` in `typegpu-gl/src/tgpuRootWebGL.ts`. If an export or upload site moves, check the transform and the entry counts.

Each JSONL key is the repo-relative test path, full test name and zero-based shader index. The entries include successful public resolves, mock descriptors, WebGL uploads, linker outputs and individual records. A one-shot link contributes its initial records and its combined code on the first successful read. Each explicit output contributes a module, even when the caller uses only the layout. Each successful describe contributes its fresh records. Record IDs are local to a linker within a test. The request number follows completion order so a nested request comes first.

`SHADER_CORPUS_CONTINUE=1` makes shader snapshot assertions and string `toBe` and `toEqual` checks soft. Vitest still records failures, including inside expected-failure tests. The matcher recognizes captured strings from the same test, joined declarations and snapshots containing shader strings. Transformed substrings and other matchers can still stop the test. Omit the variable for normal assertion behavior. Use `--update=none` during capture.

Two diagnostic files can accompany a test's JSONL. The `.describes.ndjson` file lists each request and its fresh IDs, including empty requests. The `.mismatches.ndjson` file contains assertion failures and the number of shader entries captured so far. Neither file adds shader keys. The comparison reads only the JSONL files.

## Interpreting a comparison

The folder command fails on missing or added keys, changed kind or language, remaining syntax differences, changed record dependencies or new Naga rejections. Options are diagnostic. GLSL text is compared byte for byte. The two-file command checks WGSL syntax only.

Use `--file=repo/relative/path.test.ts` for one file's verdict and short reasons. Unknown paths fail. Check the capture for exceptions before refreshing snapshots. Use `--strict` to gate on the original comparison, or `--json` for the summary, verdict and rows.

The strict library functions remain `compare` and `compareRecords`. The module API `compareCanonical` returns the strict result plus `identical`, `equivalent`, `equivalent-canonical` with the rules needed, or `different`. A successful canonical comparison reruns without each rule in turn to remove incidental rewrites. A linker graph is a single proof. Each row in that group receives its result and rule list, so counts refer to entries, including for failed groups.

Strict WGSL comparison preserves entry point names, field names, attributes, directives, literal spelling, explicit types, local scopes, declaration sharing and statement order. It ignores module declaration order, bound names, redundant grouping, comments, whitespace and trailing commas. An annotation change or extra unreferenced declaration fails. A linker output follows the same rules as any module.

For records, the checker parses one declaration or directive per WGSL record and binds references across the same linker. An anonymous empty body, such as a raw declaration containing only directives, is a distinct record with its own dependencies. Check the directives in the output header. It can reorder records within a request and rename bound identifiers consistently. The same one-to-one mapping must preserve each direct dependency set, including edges with no reference in the text. An ID in another run need not have the same number. A record error or mismatch is reported for the affected linker.

Naga checks each WGSL entry independently and caches results by source. A record can be invalid alone because it uses another declaration. Some tests also return incomplete functions, analysis fragments or deliberately malformed template text. Inspect the diagnostics before treating a rejection as a regression. The proof checks self-comparison, reverses declaration order, renames bound identifiers other than members and entry points, and reruns Naga on copies of previously valid shaders. It changes up to three sites per mutation kind per distinct valid WGSL string. Parse errors count as proof failures.

## Canonical rules

These rules assume well-formed WGSL. The independent parser also accepts test fragments. A match never overrides a new Naga rejection. Section numbers refer to the [WGSL specification](https://www.w3.org/TR/WGSL/).

| Rule | Evidence required |
| --- | --- |
| `annotation` | Same inferred initializer type, including binding identity for nominal types. Known cases include typed literals, concrete constructors, bound references, declared return types and some operations. Only concrete declarations default abstract numbers to i32 or f32. An unsuffixed const may stay abstract. See §§6.1, 7, 8, 17. |
| `numeric` | Same literal type and exact rational value. Ambiguous long significands, overflow and inexact hex floats stay distinct. See §§3.5.2, 15.7.6. |
| `integer-return` | Direct unsuffixed integer literal in range for the declared i32 or u32 result. Preserve arithmetic operands. See §§6.1, 9.4.10. |
| `materialization` | Direct in-range integer index or unannotated let/var defaulting to i32. Direct literals in explicitly typed arrays or vectors, bound function arguments, f32 returns, arithmetic with a concrete peer or compound assignments with a known component type, also through `*p` of a known pointer type. Float literals must be exactly representable in binary32. A bound abstract float may acquire an explicit f32 conversion in these concrete contexts. An abstract integer bound directly to an in-range literal may acquire an i32 conversion. Never use an enclosing result to choose an arithmetic overload. See §§6.1, 8, 9, 17.1. |
| `array-constructor` | Nonempty argument list with the same known concrete type for every argument, matching the explicit element type and literal count. See §17.1.2. |
| `shorthand`, `alias` | Built-in vector and matrix aliases or bound user aliases in type and constructor uses. Preserve distinct structures and match alias declarations as usual. See §§6.2, 6.8. |
| `directives` | Same enable and requires sets separately. Keep diagnostic order. Never coalesce records. See §4. |
| `workgroup-size` | Only trailing literal ones after the first dimension. See §12.15. |
| `entry-input-order` | Direct entry parameters may move with their unique builtins or literal locations. Keep types, attributes and every bound use, including references in the body. Preserve ordinary function and structure order. See §§13.2–13.3.1. |
| `default-case` | Optional colon, default alone or as a selector, or its position within the same clause. Keep other selectors and clause order. See §9.4.2. |
| `empty-statement` | Only empty declarations and standalone empty block statements. Preserve for-loop slots. See §§5, 9. |
| `discarded-call` | A bound value-returning function without `@must_use`, with exactly the same arguments. No unknown calls, built-ins or arbitrary value statements. See §§9.2.3, 9.5, 12.12. |
| `pointer-roundtrip` | `&(*p)` returns the same pointer for a bound identifier of known pointer type: a pointer parameter, or a `let` of the address of a local `var` or of a module-scope `var` in the private, workgroup, uniform or storage space. Preserve the binding, address space and access mode. See §§8.14–8.15. |
| `private-zero` | A private i32 or u32 variable with no initializer has the corresponding typed zero value. Preserve signedness and all other address spaces. See §7.3. |
| `unreachable` | Surplus named declarations on one side of an entry-point module. The matching graph follows all references from every retained declaration. Entry points, overrides and assertions must stay. No export manifest exists for a library, so every declaration is a root there. Every linker record is public. See §§5, 13. |

For a separate rounding experiment, `--nearest-even` allows the additional `nearest-even` rule. It rounds exact rationals once to binary16, binary32 or binary64 at the literal's type, including subnormals. WGSL §15.7.6 allows either adjacent float for inexact conversion. Keep this option off for portable acceptance.

The proof runs with all rules, including nearest-even. Strict mode must detect every original mutation. Some historical deletions remove only an empty statement. Their keys appear under `emptyDeletions`. The proof requires exactly the empty-statement rule for each and checks an additional `discard` insertion at the same site. Focused checks also mutate each rule's positive example.
