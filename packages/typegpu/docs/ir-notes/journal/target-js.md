# JS target

## Usage

`flattenJs(module, options)` returns code, declaration fragments in dependency order, a declaration-to-name Map and a buffer-name-to-declaration Map. Code is a strict function body. The factory takes `$buffers` (an object of DataViews) and `$overrides` (scalar values) and returns named functions. `compileJs` runs the factory with new Function. Only compile trusted, valid IR. No TypeGPU runtime imports in the output.

```ts
const shader = compileJs(module, { buffers: { particles: bytes } });
shader.functions.update?.(42);
const update = shader.get(updateFn);
```

- Arguments are numbers, booleans, arrays or typed arrays of vector lanes and flat column-major matrices, arrays of elements, and objects keyed by struct member. Return values use the same representation with plain arrays by default. `typedArrays: true` selects native typed arrays for numeric vectors and matrices.
- `buffers` accepts ArrayBuffers or views by emitted name or a Map keyed by global nodes. Offsets and runtime lengths are relative to the view. Uniform and storage use the WGSL byte layout. For uniforms the input type must already satisfy the WGSL address-space restrictions.
- `exactF32` defaults to true. False leaves the arithmetic in JS doubles. Buffer writes, bitcasts and typed output still respect their format. Half floats need native Math.f16round and Float16 views.
- `lowerRaw` is an optional parser callback. Pass the export from parseWgsl.ts. The callback lets JS-only consumers omit the parser. It copies declarations, so look up non-root functions and buffers by name after lowering. Standalone raw templates are still rejected.
- Private and workgroup state last for the lifetime of the factory instance. This runs one synchronous invocation at a time. No dispatch scheduler, barriers, atomics, textures, derivatives or public pointers. Discard throws. No validation of WGSL static errors or emulation of GPU-specific undefined behavior. Exact mode rounds f32 operations. Transcendentals still use JS Math, and fma uses a double intermediate with a single result rounding. Override-sized arrays and untyped buffer views need a prior lowering step.

## What worked and what to change

1. Declaration identity and types make scalar replacement local. No symbol resolution or vector overload search. A column-major matrix product is a set of row/column dots. Struct members need two offsets, a scalar lane number for locals and a byte address for host memory. The JS and Wasm targets should share one layout utility with field offsets, alignment, size and array stride. A runtime array must stay lazy. Walking a storage array of a million records to read one element would be a compiler bug.
2. Expr includes value declarations, and typeOf returns the store type. It doesn't distinguish a value, a place or a load. An indexKind under an assignKind must compute the address once before the RHS. The same index in value position must read before a later call mutates storage. A swizzle assignment must snapshot all chosen lanes before writing any. The emitter has separate place/read/write functions. From scratch I would encode projections, loads and stores explicitly and carry address space and access on the place.
3. An addressOfKind cannot just emit a JS value. A saved pointer to a[i] must capture i now and still write a after i changes. A derefKind and implicit pointer indexing must get the same answer. Pointer-taking callees are specialized to caller places, with scalar arguments for the other parameters. No exposed pointer ABI. A reusable address-taken analysis and a defined representation of pointer arguments would let other targets share this logic.
4. Sharing an expression tuple doesn't mean evaluate once. Calls can have effects. The emitter snapshots mutable reads and intermediate results in scalar temporaries. Short-circuit RHS code has to be emitted inside the conditional. A labelled block lets continue jump to a for update or continuing clause, including from inside a switch. Continuing sees variables declared in the body, which rules out block-scoped declarations there. A shared sequencing pass could make evaluation order explicit, and could mark pure expressions that need no temporaries.
5. The type of a concrete scalar settles rounding and shifts. A basis-less vector node cannot say whether it holds abstract ints or floats. This affects division and bitcasts. Non-WGSL targets would benefit from a materialization pass that resolves abstract types, aliases, override sizes and expected operand types once. JS uses numbers for abstract values, so it also cannot reproduce exact abstract integers beyond 53 bits. Raw expressions for ordinary pointer syntax force a full parser round trip. Use addressOfKind there and make spelling a printer choice.

## Return experiment

Run `node returns.mjs` next to this journal. Median of nine 5M-call batches of a dependent vec3 affine recurrence after warmup. Node 26.15.0 on Apple M5 Pro. Rates in millions of calls/s. Allocations use V8 total_allocated_bytes divided by calls, including harness and VM noise.

| vec3 return | Exact M/s | Exact B/call | Fast M/s | Fast B/call |
|---|---:|---:|---:|---:|
| fresh array | 181.0 | 40.02 | 376.6 | 40.07 |
| preallocated Float32Array | 183.5 | 0.02 | 254.8 | 0.05 |
| three closure variables | 91.3 | 48.01 | 99.8 | 48.05 |
| inline | 251.1 | 0.02 | 817.6 | 0.04 |
| preallocated Float64Array | — | — | 335.6 | <0.01 |

Inlining won. The emitter inlines small aggregate returns (at most four top-level statements and two levels deep, a code-size heuristic). The fallback is one reusable scratch array per function. Read back the result immediately, before another call can overwrite it. WGSL disallows recursion. Float32 scratch changes the fast-mode checksum, so use Float64 for fast mode and mixed structs to preserve u32 and doubles. Scalar and single-lane results use normal JS returns. Small dynamic indices use conditional reads and writes. Local arrays wider than 64 scalars use flat JS arrays and may allocate. Passing large arrays by value still expands the signature and can hit JS engine limits. For large data prefer storage arrays.

## Workloads

Run `node /path/to/target-js.mjs` from the repository root. The script parses WGSL to IR and calls compileJs. It compares all output elements to the matching vector class implementation before and after timing each workload. The two rounding modes run in separate processes. Warmup is at least 350 ms and eight whole passes. Each number is the median of eleven batches targeted at 100 ms, alternating which implementation goes first. Compilation and buffer allocation are excluded.

- Bodies uses 2,048 positions in an ArrayBuffer with softened inverse-distance-cubed attraction from the next 64 neighbors. One operation updates one body.
- Pixels computes a trigonometric noise hash, wave and color mix over 512 × 512 pixels. One operation writes one pixel.
- Transforms applies three uniform mat4x4 matrices per input vec4 over 65,536 vertices. One operation transforms one vertex.

Apple M5 Pro, Node 26.15.0, V8 14.6.202.34-node.58. V8 total_allocated_bytes measures heap churn including VM work, sampling and GC bookkeeping. Sub-byte readings are noise at this resolution. MB is decimal. All outputs matched the same-mode baseline exactly.

| Workload | f32 rounding | Objects ops/s | JS ops/s | Ratio | Objects B/op | JS B/op | Objects MB/s | JS MB/s |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| bodies | exact | 1,484,198 | 2,167,274 | 1.46× | 6,242.602 | 0.918 | 9,270.452 | 2.136 |
| bodies | fast | 3,146,912 | 9,477,308 | 3.01× | 6,241.791 | 0.191 | 19,643.086 | 1.802 |
| pixels | exact | 30,429,255 | 30,117,911 | 0.99× | 0.016 | 0.015 | 0.480 | 0.453 |
| pixels | fast | 39,899,375 | 40,322,005 | 1.01× | 0.030 | 0.028 | 1.204 | 1.145 |
| transforms | exact | 22,989,147 | 57,015,315 | 2.48× | 480.158 | 0.032 | 11,037.692 | 1.795 |
| transforms | fast | 27,415,756 | 158,707,512 | 5.79× | 480.141 | 0.006 | 13,163.188 | 0.948 |

Fast divided by exact throughput in JS was 4.37× for bodies, 1.34× for pixels, 2.78× for transforms. Absolute speeds moved during other work on the machine. The pixel shader is effectively tied. V8 appears to eliminate the short-lived vectors in that baseline too. The persistent allocation differences show up in the body accumulation loop and chained transforms.

WGSL semantics checked against the [arithmetic rules](https://www.w3.org/TR/WGSL/#arithmetic-expr), [compound assignment evaluation order](https://www.w3.org/TR/WGSL/#compound-assignment-section) and [numeric builtins](https://www.w3.org/TR/WGSL/#numeric-builtin-functions).
