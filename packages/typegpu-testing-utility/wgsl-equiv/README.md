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

The folder command fails on missing or added keys, changed kind or language, syntax differences, changed record dependencies or new Naga rejections. Options are diagnostic. GLSL text is compared byte for byte. The two-file command checks WGSL syntax only.

WGSL comparison preserves entry point names, field names, attributes, directives, literal spelling, explicit types, local scopes, declaration sharing and statement order. It ignores module declaration order, bound names, redundant grouping, comments, whitespace and trailing commas. An annotation change or extra unreferenced declaration fails. A linker output follows the same rules as any module.

For records, the checker parses one declaration or directive per WGSL record and binds references across the same linker. An anonymous empty body, such as a raw declaration containing only directives, is a distinct record with its own dependencies. Check the directives in the output header. It can reorder records within a request and rename bound identifiers consistently. The same one-to-one mapping must preserve each direct dependency set, including edges with no reference in the text. An ID in another run need not have the same number. A record error or mismatch is reported for the affected linker.

Naga checks each WGSL entry independently and caches results by source. A record can be invalid alone because it uses another declaration. Some tests also return incomplete functions, analysis fragments or deliberately malformed template text. Inspect the diagnostics before treating a rejection as a regression. The proof checks self-comparison, reverses declaration order, renames bound identifiers other than members and entry points, and reruns Naga on copies of previously valid shaders. It changes up to three sites per mutation kind per distinct valid WGSL string. Parse errors count as proof failures.
