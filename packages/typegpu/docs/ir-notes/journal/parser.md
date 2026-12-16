# WGSL parser

- Small additions to index.ts, all after existing kinds: arrayExprKind (counts depending on overrides or other expressions), attributeKind (id, must_use, blend_src, diagnostics, expression-valued attributes), externalValueKind (externalNameKind alone has a string at index 1), constAssertKind, attributedStmtKind, aliasKind and directiveKind. Keep existing literal counts and numeric attributes compact. Aliases name the underlying type, not a nominally distinct type. New kinds need corresponding target support.

## Implementation notes

- The lexer tracks candidate '<' positions and their parenthesis/bracket depth while scanning. Closing one candidate at a time handles adjacent '>>=' characters. Logical operators cancel pending comparisons at the current depth. Comments nest. A hole occupies one position in the diagnostic source and stays a node, even when adjacent to other holes.
- Forward reference typing is the hard part of going straight to IR. Index top-level token ranges once. Resolve a referenced range with a clean local scope, then resume parsing the caller. Publish a function's signature before its body. The caller immediately knows the type of later().field. No intermediate syntax tree or symbol-renaming pass.
- WGSL precedence is a partial order. The recursive-descent branches mirror the grammar. Giving every infix operator a precedence would also accept invalid chains like a & b | c, x << y + z, or a && b || c. The climbing alternative needed extra rejection rules.
- A raw function contains itself where its name goes. lowerRaw first memoizes a copy, then parses lowered operands, then patches back edges. A raw expression may lower directly to an existing declaration, so the copied shell cannot just be filled with the replacement's operands. The template retains arbitrary literal text with lowered holes. Only explicit holes bind between fragments, since hints can collide. A single parseRawDecl rejects multiple declarations. lowerRaw expands unnamed multi-declaration snippets.
- WGSL's abstract-vector short form omits whether the components were abstract integers or floats. A weak set remembers floating bases during parsing. A serialized graph would lose this. The scalar IR literal payload is a JS number, so abstract integers beyond 53 significant bits may round.
- Local type annotations are usually omitted on output. Materializing literals works for ordinary cases. For let x: f32 = 3 / 2 the division must stay integer, so emit f32(3 / 2) in the IR. Folding ordinary array dimensions is convenient, but preserving symbolic counts is essential for pipeline specialization.
- The WGSL target gained handling of the new kinds during this work. A dedicated round trip covers all seven. In a separate smoke test JS and Wasm both executed a structured function calling a raw WGSL function through a hole. Both returned 7 for twice(3) + 1.
- Parsing lets existing graph walks reflect resource usage, follow calls for reachability and dead-code elimination, rename locals, validate types across a WGSL/TGSL boundary, and compile WGSL snippets to other targets. Target support remains separate, e.g. accepting a texture built-in here does not implement it in a CPU runtime.

## From scratch

Keep the typed identity graph. Give every abstract composite a basis, carry expression operands for dimensions and attributes, and distinguish a module fragment from a named declaration. Represent compound-statement attributes directly. Consider a side table of source ranges for later diagnostics. Do not use generated identifiers or name hints as scope keys for inter-fragment references.

The parser accepts syntax and infers results. It is not a shader validator. It does not enforce all overload, range, control flow, address space or stage restrictions. An external function with no supplied signature has voidType as an unknown type. A bare external value wraps an externalNameKind in externalValueKind so typeOf remains valid. Unknown templated user functions are unsupported. Buffer view template arguments are encoded in the resulting pointer type. A flattener must reconstruct the template when printing.


## Integration and checks

- The generator now inserts useKind holes before the opening parenthesis of raw function signatures. They have zero source width. Keep them as useKind in the parsed body. Repeated mentions of an anonymous tgpu.declare fragment also have zero width. The declarations actually spelled out by that explicit dependency are available to literal identifier lookup while lowering.
- 116 targeted tests passed. The 12 complete shader inputs cover flocking, graphics stages, sampled and storage textures, noise, matrices, loops, switches, layout and IO attributes, pointers, atomics, bit packing and reduction. Each compares normalized WGSL and strict graph structure after reparsing. Additional cases include the new IR kinds and generator-style header dependencies.
- Sampled existing TypeGPU inline snapshots beginning with a WGSL declaration and containing a named function. 851 parsed, 9 rejected. All 9 were non-WGSL fixtures (4 missing bodies replaced by comments, 2 empty structs, 3 standalone expression statements). Truncation, deletion and semicolon-insertion checks over the 12 shaders produced 9,403 syntax errors and no other exception types.

## Benchmarks

Apple M5 Pro, Node v26.15.0, esbuild 0.25.12. Bundled only packages/typegpu/src/wgsir/parseWgsl.ts with --bundle --format=esm --minify. Brotli uses node:zlib brotliCompressSync defaults. The selected build measured 24,962 bytes minified and 8,306 bytes compressed. Verified with the standalone esbuild CLI too.

12 shaders, 4,629 UTF-8 bytes including indentation. One op is one shader parsed from text to typed IR. Imported each minified bundle in memory and checked all corpus graphs against the reference before timing. Each variant got 900 warmup passes, then 15 timed rounds of 1,300 passes in rotating order (15,600 parses per sample). Medians, decimal MB. Measurements varied with concurrent work on the machine.

| Variant | Minified B | Brotli B | Ops/s | MB/s |
| --- | ---: | ---: | ---: | ---: |
| Selected grouped strings, lazy Map, token objects, recursive descent | 24962 | 8306 | 151801 | 58.56 |
| Builtins as a flat object | 25948 | 8355 | 149496 | 57.67 |
| Builtins as grouped switch cases | 25839 | 8334 | 148006 | 57.09 |
| Linear search through builtin group strings | 24955 | 8316 | 133183 | 51.38 |
| One pipe-delimited signature string unpacked into Map | 24957 | 8294 | 150032 | 57.87 |
| Uniform token objects with explicit undefined payload | 24998 | 8341 | 152742 | 58.92 |
| Parallel token text, source offset and payload arrays | 25055 | 8366 | 150938 | 58.22 |
| Table-driven precedence climbing with chain restrictions | 24628 | 8318 | 151221 | 58.33 |

The grouped object preserves named result rules in TypeScript, was fastest among the builtin encodings and cost 12 bytes over the packed string. The plain token objects plus grammar-shaped functions had the smallest compressed output among the parser variants. The 0.6% throughput difference for uniform objects was smaller than run-to-run variation. A bigger win came from keyword lookup. On the earlier build the string includes test ran at 92,183 ops/s (35.56 MB/s, 7,829 B Brotli), a lazy Set ran at 148,070 (57.12 MB/s, 7,831 B). Kept the Set.

