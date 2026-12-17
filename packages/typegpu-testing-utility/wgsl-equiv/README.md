# WGSL acceptance checks

Run from the repository root with Node 24+ and Naga on PATH. Use the same Naga version for both corpora. Each capture needs an empty output directory outside the repository.

```sh
tool=packages/typegpu-testing-utility/wgsl-equiv
SHADER_CORPUS=/tmp/old timeout 900 pnpm exec vitest run --config "$tool/corpus.config.mts" --project='!browser' --maxWorkers=4
timeout 300 node "$tool/validate.ts" /tmp/old > /tmp/old-naga.json
timeout 600 node "$tool/prove.ts" /tmp/old
timeout 30 node "$tool/checks.ts"
```

Repeat the capture on the candidate checkout with `SHADER_CORPUS=/tmp/new`. Keep test names and call order stable. The capture config instruments source modules in Vite. Ordinary runs do not load the instrumentation. A changed instrumentation site can require a corresponding edit in `corpus.config.mts`. A failed assertion still stops that test, so check the Vitest results and investigate missing calls.

```sh
timeout 600 node "$tool/compare.ts" /tmp/old /tmp/new
timeout 30 node "$tool/compare.ts" old.wgsl new.wgsl
```

The folder command groups results by repo-relative test path, full name and zero-based call index. It lists missing or added calls, kind or language changes, shader differences and new Naga failures. Naga results are cached by exact source within the process. Validation changes are counted separately from syntax differences. Options are recorded for diagnosis. GLSL is compared byte for byte.

Both commands exit nonzero on any difference, including annotation changes and extra unreferenced declarations. The two-file command performs only the syntax comparison. The checker preserves entry point names, field names, attributes, directives, literal spelling, explicit types, local scopes, declaration sharing and statement order. It ignores module declaration order, bound names, redundant grouping, comments, whitespace and trailing commas. It also recognizes fragments emitted by the tests, including incomplete function stubs and missing Three.js operands. Use Naga to establish validity.

The proof reverses declaration order and renames all bound names except entry points and members. It reruns Naga on copies of previously valid modules. It then changes up to three sites per mutation kind per distinct valid WGSL module. Parse errors count as proof failures.
