# Compiling real TypeGPU functions to WebAssembly

## What runs

`unstable_compileToWasm(fn, { vectors?, simd? })` is a named export of `typegpu`. It returns an ordinary callable with the original inferred argument and return types. Default vectors and matrices are TypeGPU instances. Structs are objects, arrays are arrays and conversions recurse through both. The explicit `vectors: 'arrays'` overload takes array-like inputs and returns plain arrays, including flat unpadded column-major matrices. SIMD defaults to false. There is no JS-style `exactF32: false` mode because the generated Wasm uses native f32.

| Feature | Direct TypeGPU call | Compiled JS | Compiled Wasm |
|---|---|---|---|
| Scalars, vectors, swizzles, matrices, nested structs, arrays, loops, switch, unroll, refs within a function | Yes | Yes | Yes, scalar and SIMD modes |
| f32 arithmetic, integer intermediates | JS numbers between casts | f32 by default, integer wrap | Native f32, integer wrap |
| Half arithmetic | TypeGPU schema casts | Math.f16round | Widened to f32, rounded in memory and on return to a TypeGPU half vector |
| WGSL body or callee | Throws | Yes | Yes |
| Slots, overrides through .with, private state | Requires resolution or simulation | Resolved, state per compilation | Resolved, state per compilation |
| Examples with no direct implementation, including countOneBits, frexp and determinant | Throws | Yes | Yes |
| Uniform/storage buffers, textures, derivatives and synchronization | Require GPU or simulation support | Rejected by public compiler | Rejected by public compiler |
| Root pointer parameters and unspecialized functions | Outside the compiler contract | Rejected | Rejected |

## Lowering and boundaries

- `compile-to-wasm-ir.mjs` inspects the actual generator result after lowerRaw. The swap is `[assignKind, '=', [swizzleKind, vec2f, r, 'xy'], [swizzleKind, vec2f, r, 'yx']]`. Both operands point to the same declaration by identity. This is native generator IR, so changes to the WGSL parser would have missed it.
- A multi-component read is a value. A write selects scalar locations from one evaluation of the base. The code projects each destination, handles compound operators with the existing binary lowering, saves all resulting lanes to fresh locals, then writes only the selected components. A whole-vector read/modify/write could clobber a write made by the RHS to an unrelated component. There are tests for that side effect, an index expression with a side effect, scalar locals, SIMD registers and aliases.
- `src/core/compileCpu/compileCpu.ts` holds the shared typed-shell guard, resolveToIR and lowerRaw pipeline, GPU-use scan, root and pointer validation, contextual errors, vector option, lazy factories and TypeGPU boundary. The target callback receives the module, root and boundary. Each compiler finds its callable by declaration identity. The two targets remain independent imports.
- `src/wgsir/cpuBoundary.ts` is the common host interface. The compiler calls read(type, argumentExpression) and build(type, laneExpressions) once during generation. Both can refer to a host object via $host. The matrix reader takes each column's actual components, skipping the three padding slots of mat3x3f. Individual backends still traverse their layouts. Wasm handles pointer offsets, override array sizes, single-result vs multi-result exports, unsigned/boolean coercion and existing support for nested matrix columns.
- The previous recursive Wasm wrapper built arguments with flatMap and unpacked results into more arrays on each invocation. A wrapper outside that would have added another conversion. Now each export has a generated fixed-arity JS wrapper. The fast path has no intermediate argument array. The engine still creates a fresh array on a multi-result crossing. For plain numeric vector/matrix returns the wrapper reuses it where no coercion is needed. A TypeGPU result allocates its instances. Traps restore the shadow stack. The wrapper uses new Function, so hosts must permit runtime JS code generation. Raw flattenWasm remains available without the JS wrapper.
- A second half probe found a boundary issue the original shared test missed. Scaling vec2h(1.3, -0.7) by 3 gave (3.8994140625, -2.1005859375) after widened Wasm arithmetic. The real half constructor gives (3.8984375, -2.1015625) and is now used for half results. Half intermediates and the scalar ABI remain widened, so numerical parity for general f16 code is limited.
- Synchronous instantiation keeps the compileToJs usage pattern, immediate errors and simple per-compilation private state. Async compilation would avoid main-thread module-size restrictions on some browsers. Compile and run large kernels in a worker for now. SIMD is explicit because only vec4f and mat4x4f currently benefit from packing, support is host dependent, and the measurements below show no consistent win.

## Tree shaking

Run `node "$SCRATCH/journal/compile-to-wasm-bundle.mjs" control plain Js Wasm` from the checkout root. The script uses esbuild 0.25.12, ESM, browser platform, minification, TypeGPU mapped to source, and records the contributing inputs from the output metafile. The app logs tgpu.resolve([]) and optionally keeps a named compiler alive. The control removes the new export in memory for the same checkout.

| Kept by app | Bytes | Added bytes | Parser | JS target | Wasm target |
|---|---:|---:|---|---|---|
| Plain, export omitted in memory | 312,600 | 0 | absent | absent | absent |
| Plain, export present | 312,600 | 0 | absent | absent | absent |
| JS compiler | 361,667 | 49,067 | present | present | absent |
| Wasm compiler | 367,295 | 54,695 | present | absent | present |

The plain app measured 312,363 bytes before edits in this concurrent checkout. The same-tree control isolates the export cost from unrelated changes. Adding a member to the shared tgpu namespace would keep its dependencies alive for ordinary default imports.

## Measurements

Run `node "$SCRATCH/journal/compile-to-wasm-bench.mjs"`. The first three functions and datasets come from compile-to-js-bench.mjs. Node 26.15.0 arm64, one process per workload and variant, 300 ms warmup, median of nine roughly 100 ms batches. Inputs are prebuilt TypeGPU instances. Timings include the harness argument array, conversion, invocation, result construction and a read of result[0]. Setup, compilation and the 256-input comparison against direct calls are outside timing. Bytes/call use V8 total_allocated_bytes, including the harness. Error divides absolute difference by max(1, abs(reference)).

| Workload | Variant | calls/s | ns/call | vs direct | B/call | max rel. error vs direct |
|---|---|---:|---:|---:|---:|---:|
| shade | direct | 250,291 | 3995.4 | 1.00× | 9246.4 | 0.0e+0 |
| shade | JS | 8,928,031 | 112.0 | 35.67× | 220.2 | 3.2e-4 |
| shade | Wasm | 9,213,021 | 108.5 | 36.81× | 264.2 | 3.2e-4 |
| shade | SIMD | 9,228,716 | 108.4 | 36.87× | 264.2 | 3.2e-4 |
| attract | direct | 7,942 | 125919.7 | 1.00× | 365656.9 | 0.0e+0 |
| attract | JS | 1,530,698 | 653.3 | 192.75× | 241.4 | 1.5e-5 |
| attract | Wasm | 1,891,130 | 528.8 | 238.13× | 265.0 | 1.5e-5 |
| attract | SIMD | 1,913,297 | 522.7 | 240.92× | 264.8 | 1.5e-5 |
| transform | direct | 73,544 | 13597.4 | 1.00× | 19973.9 | 0.0e+0 |
| transform | JS | 6,241,653 | 160.2 | 84.87× | 416.1 | 2.4e-7 |
| transform | Wasm | 7,198,766 | 138.9 | 97.88× | 288.3 | 2.4e-7 |
| transform | SIMD | 7,227,981 | 138.4 | 98.28× | 288.2 | 2.4e-7 |
| batch128 | direct | 817 | 1223570.3 | 1.00× | 1692231.7 | 0.0e+0 |
| batch128 | JS | 365,258 | 2737.8 | 446.92× | 419.1 | 1.6e-6 |
| batch128 | Wasm | 1,093,725 | 914.3 | 1338.25× | 289.7 | 1.6e-6 |
| batch128 | SIMD | 1,000,621 | 999.4 | 1224.33× | 289.8 | 1.6e-6 |
| boundary | direct | 129,551 | 7719.0 | 1.00× | 14109.0 | 0.0e+0 |
| boundary | JS | 8,865,165 | 112.8 | 68.43× | 207.8 | 0.0e+0 |
| boundary | Wasm | 7,356,744 | 135.9 | 56.79× | 287.9 | 0.0e+0 |
| boundary | SIMD | 7,399,585 | 135.1 | 57.12× | 288.0 | 0.0e+0 |

- The boundary workload takes the same three mat4x4f values and vec4f as transform and returns a copy of the vector. This is a proxy for wrapper plus call cost. The optimizer can eliminate unused work, so subtracting this row from the transform time would be unreliable.
- Scalar Wasm was close to JS for shade, about 1.24× JS for attract and 1.15× for transform. The boundary alone was slower than JS. Differences of a few percent are within local timing noise. Shade and attract mostly use vec2/vec3 and do not exercise packed arithmetic.
- batch128 transforms 128 related vertices, accumulating a vec4 checksum inside one compiled loop. This measures a reduction with shared matrices and one returned vector, not the cost of returning 128 distinct results. The table counts entire batches. Per vertex the cost was 21.39 ns in JS, 7.14 ns scalar Wasm, 7.81 ns SIMD. Scalar Wasm was 2.99× JS. A future host-buffer API should measure full arrays of independent inputs and outputs too.

## Recommendations

1. Share a typed lowering step for references, loads, ordered evaluations and parallel stores. A swizzle is a projection for assignment and a computed value in other contexts. Preserve base identity across indexing and calls.
2. Share a logical lane layout and a separate storage layout with explicit alignment, strides, offsets and runtime tails. Use the existing host hooks at the leaves. The CPU targets could then share record/array traversal too.
3. Materialize numeric types and casts, including the f16 policy, before backend instruction selection. Keep register packing, host math imports and scalar vs memory ABI choices backend-specific.
4. Share reachability and capability analysis and give resources stable identities. That opens a path for buffer binding, batched kernels and a consistent diagnostic for unsupported operations. Keep standalone compiler exports to preserve tree shaking.

## Verification

- Full non-browser package run, before edits, 3,579 passed across 223 files. Final run, 3,629 passed across 224 files. No failures or updated snapshots.
- Focused non-browser run, 167 passed across four files. The split is 67 low-level Wasm, 45 compileToWasm, 29 compileToJs and 26 low-level JS. The 16 shared cases from the JS suite run in both Wasm modes and check against compiled JS as well as direct calls where those are defined.
- Package TypeScript check clean. Type-aware oxlint and oxfmt clean across the 14 changed files. No probe directories were created. tests/_probe_wasm was already absent.
