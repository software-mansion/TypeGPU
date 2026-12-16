# WGSL lowering review fixes 8 and 9

Work was done in the shared typegpu-ir-scaffold checkout. The orchestrator has been checkpointing changes throughout. The scripts and output logs are under SCRATCH/review-parser. No dependencies were installed and no snapshots were updated.

## 8. Inferred declarations

The parser removed the vector or matrix basis and tracked abstract floats in a WeakSet. Copies lost the distinction between AbstractInt and AbstractFloat. Module constants omitted annotations only for abstract scalars. Arrays always called the explicit type printer, including for unspellable elements. Intrinsic result structs were already represented by intrinsicTypeKind and their actual members, but the printer tried to name the struct.

- packages/typegpu/src/wgsir/index.ts lines 277–301 and parse/types.ts lines 15–24, 34–57, 63–86 carry the basis in the tuple. A missing basis still works for generator shorthand. Abstract constants keep their types and concrete bindings materialize recursively. The existing intrinsic result representation in parse/builtins.ts is reused. No strings or side tables stand in for types.
- flattenWgsl.ts lines 128–145, 795–807, 954–965, 1302–1309 omit impossible annotations, print inferred vector, matrix and array constructors, and keep the concrete annotation needed to materialize an abstract array reference. The expression path now uses the concurrent flattener engineer's iterative call traversal.
- Integration tests in tests/internal/parseWgsl.test.ts starting at 867 cover global and local constants, let and var, frexp and modf members, nested constructors and subsequent uses. They lower a template through lowerWgsl, compare strict graph structure after reparsing, and check the second print byte for byte. repro.cjs also checks the reviewer's public tgpu.resolve path.

## 9. Wide integers and floating-point tokens

The lexer converted all numeric tokens to JS Number. Distinct AbstractInt values could collide. Even a representable large integer can print as a different shortest decimal integer. The literal tuple now optionally retains the unsigned WGSL token including any suffix in slot 3. Slot 2 remains number or boolean. The lexer preserves unsafe integers and noncanonical long float spellings, and handles exact subnormal hex floats by scaling in two steps. The parser leaves such literals in their original type instead of retagging them and discarding the token. The WGSL target uses the token verbatim. See index.ts lines 542–562, parse/lexer.ts lines 171–197, parse/types.ts line 69, flattenWgsl.ts lines 260 and 1147.

Tests at parseWgsl.test.ts lines 917, 935, 960 and 974 cover adjacent integers above 2^53, hex and decimal equality, the largest positive signed 64-bit integer, a contextual f32, u32 max, i32 min, long decimal floats near a rounding boundary, hex subnormals, maximum finite double, canonical decimal vs exponential reprinting, and CPU diagnostics. Ordinary generated literals still have three slots. The optional fourth slot is only authoritative for the original token. Arithmetic on the number field does not provide full 64-bit constant evaluation.

### Isolated esbuild measurements

esbuild 0.25.12 bundled minified production ESM, default Node Brotli. ab.cjs overlays the changes on a saved, fixed source snapshot so unrelated concurrent edits are absent. bench.cjs builds the standalone parseWgsl.ts and a plain app importing tgpu and d from typegpu and resolving a raw fn that doubles an f32. It runs each plain app and checks contributing modules via the metafile. All plain bundles contain zero parser files. Each alternative includes the same float fixes. Reject and BigInt are sizing prototypes for these two bundles only, without a complete port of other targets.

| Implementation | Parser B | Brotli B | Plain resolve B | Brotli B |
| --- | ---: | ---: | ---: | ---: |
| Initial snapshot | 25981 | 8712 | 321042 | 79127 |
| After composite and parser fixes, before literal work | 26087 | 8747 | 321496 | 79149 |
| Reject unsafe integers | 26397 | 8906 | 321508 | 79182 |
| BigInt payload | 26421 | 8898 | 321547 | 79179 |
| Optional token, selected | 26369 | 8906 | 321508 | 79182 |

The selected literal change adds 282 minified parser bytes and 12 plain bytes, or 159 and 33 Brotli bytes. BigInt would require widening the literal value type and auditing number conversions, arithmetic, JSON serialization and every non-WGSL backend. A parser error would reject valid input even on WGSL. The optional token keeps exact WGSL spelling, allows existing number-based generator code to keep working and lets the other targets issue an explicit diagnostic for parsed unsafe integers.

## Differential fuzzing and validation

Run node "$SCRATCH/review-parser/fuzz.cjs" 15000 145871 from the checkout. The seeded generator uses recursive expressions, constructors, declarations, array and matrix indexing, numeric boundaries, switches, control flow, loops and runtime intrinsic calls. It checks both source and output with Naga 30.0.1 in batches, compares the complete parsed graphs with Node isDeepStrictEqual and compares both printed strings. The first 4000 candidates exposed four problems.

1. An inferred private initializer gained a redundant cast on the second parse. Only local bindings require the whole-expression conversion in parse/parser.ts line 354. Test at line 990.
2. Dropping the local array annotation changed the type of a shared abstract reference. Keep the concrete annotation when necessary in flattenWgsl.ts line 954. Test at line 950.
3. Nested array inference selected the first subarray even when later elements required floating-point materialization. Merge their bases recursively in parse/types.ts line 89. Test at line 980.
4. An explicit vector conversion pushed an integer type into its floating-point input. Keep same-shape conversions on the outside in parse/parser.ts line 651. Test at line 985.

A follow-up run accepted 9874 of 10000 candidates with no mismatches. Naga rejected some input combinations with private array indexing. The final generator avoids those combinations. All 15000 final programs passed Naga on input and output with zero parse, structural, print or validation failures. extra.cjs checked another 120 numeric forms and caught a difference in optional token metadata when a decimal reprinted in exponential notation. Both canonical forms are now recognized and all 120 round-trip. Naga cannot evaluate frexp in constant expressions on this machine and reports the same unimplemented operation on the reviewer's original and flattened examples. Global frexp is checked structurally and runtime frexp is covered by Naga.

## Other targets

targets.cjs probes nine expressions at module scope and local const, let and var scope. JS and Wasm each returned the expected values for 32 ordinary probes and each rejected all four unsafe comparisons with the new diagnostic. JS layout already handles explicit abstract bases. Wasm previously defaulted abstract vectors to float in array layouts, producing an invalid Wasm return type. wasm/layout.ts line 11 now uses the stored basis. See the regression at parseWgsl.test.ts line 964. JS, Wasm and GLSL literal expression paths use literalValue in flattenJs.ts line 369, wasm/compile.ts line 359 and packages/typegpu-gl/src/glsl/flattener.ts line 1098.

GLSL uses ivec for abstract integer vectors, vec for floating vectors, native matrices and typed arrays. Its global constant path forced all abstract vectors to integer. glsl/flattener.ts line 616 now considers the vector basis, tested in packages/typegpu-gl/tests/constant.test.ts line 7. Intrinsics generate helper structs. A remaining GLSL-specific limitation is that local let/var receiving frexp or modf on an abstract value may use a concrete result struct while the helper returns a distinct abstract result struct. Global constants also use helper calls whose constant-expression legality needs GLSL-specific handling. Left these to the GL owner. Target probes inspect GLSL text and execute both CPU targets.

## Checks

- TypeGPU non-browser Vitest passed 3653 tests in 227 files. The focused WGSL parser file passed 128 tests. TypeGPU tsc --noEmit passed. Eleven parser integration tests and one GL test were added.
- The focused GLSL constant file passed all 3 tests in headless Chromium. A first GL suite run outside the sandbox passed 228 tests with 2 skipped and GL tsc passed. A later full run during concurrent WebGL buffer changes had 222 passed, 19 failed, 2 skipped across 16 files, with failures in uniforms, implicitPointer, flattener and vertexBuffers. The GL type errors were confined to the new vertexBuffers.test.ts. No edits to those tests or to unrelated owners' code.
