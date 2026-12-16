# WebAssembly target

- Function and local declaration identity works directly as a map key. No scope stack for names, even in nested loops. Numeric type tags make signed opcode selection straightforward.
- A declaration used as an expression has the store type. It doesn't say whether it denotes a location or a value. Before assigning locals, walk through member/index/swizzle from each address-of or dynamic index to find the binding to spill. Stop at deref, since the pointer itself can stay in a register.
- Keep array lengths outside the payload. A runtime array may start after a struct header, so storing its length at address - 4 would corrupt the last field or padding. A shared layout pass could supply stride, alignment, member offsets and the runtime tail offset to both CPU targets.
- ShaderTarget.flatten presently promises text and declarations. A binary target has an ABI, imports and a memory map. Use a generic result type or independent entry points.

## Lowering notes

- The graph walk starts with roots and follows calls, parameter types, globals and useKind. Only root functions get export names. Raw nodes fail before traversing their self-references. The WGSL parser's lowerRaw now works in a text-to-Wasm integration test.
- The scalar ABI flattens structs in field order and matrices by column, without memory padding. A value is a list of single-result instruction fragments. Calls and loads are captured eagerly. This keeps p.yx, repeated swizzles and parallel assignment correct even if another operand calls a function that changes memory.
- A place is a list of local indices, an address, or a set of SIMD registers. The index of a compound assignment must be evaluated once. The declaration behind v.yx[i] is insufficient, since the indexed value is in a new order. Materialize that temporary before indexing. A shared pass for JS and Wasm could lower expressions into explicit places, loads, stores and temporaries in evaluation order.
- A static access such as m[0] needs no spill. A dynamic index into a local or taking its address reserves a slot for its entire lifetime. Every array local and every struct containing one goes on a per-function shadow stack. Bulk memory.fill and memory.copy keep a 65,536-element copy/clear kernel below 512 bytes. ABI crossings of large array values still expand by element. Prefer pointers there.
- A frame can be discovered after an early return. Patch every return once the frame is known. The sum of frame sizes bounds stack space for acyclic WGSL. A trap bypasses the epilogue, so JS wrappers restore the exported stack pointer in finally. Direct raw callers should restore __stack after a trap or discard the instance.
- break and continue are separate labels. A loop's inner block ends before the update/continuing section, and the outer block is the break target. Count anonymous switch blocks and ifs too. Dense integer selectors use br_table. Each clause exits the switch unless control has already left.
- index 1 gives the result type, but a comparison has bool there and needs the operand type to choose lt_s, lt_u or lt on floats. abstractInt needs a concrete context from a sibling, constructor, parameter, declaration or return. A [vecNKind] without a basis loses the abstract int/float distinction. The parser tracks this separately. Preserve the basis and insert explicit conversions in a shared pass. Full abstract-precision constant folding and general override expressions also belong there. Here constants are materialized at use, with i32/f32 defaults. arrayExprKind accepts a literal, a global constant or a direct override.
- A runtime pointer is an i32, so arrayLength through a parameter has to recover the binding. This prototype compares the address to each runtime tail and reads its external length word, capped at the supplied capacity. A shared pass could propagate known binding identities and use a direct load in the common case. A length-bearing pointer ABI is another option.
- f16 computes in f32. Only memory operations, bitcasts and quantizeToF16 round to binary16. Half conversions use small host functions. fma emits multiply then add. Math functions are imported on demand with f64 arguments and return, converting at the call site. Integer division substitutes a safe divisor before the instruction, since select evaluates both operands.
- Single-threaded execution, with private/workgroup contents kept on the instance. No dispatch scheduler, synchronization, textures or derivatives. Supply builtins as ordinary arguments. Dynamic out-of-bounds indices and discard trap. Fixed buffers use WGSL natural layout including explicit @size/@align. Callers must provide WGSL-valid uniform layouts. This consumes typed IR and does not validate WGSL.
- From scratch, make storage layout, the value/place distinction, numeric materialization, control-flow targets and builtin signatures available independently of any text emitter. Leave register packing, exact opcode selection, the calling convention and host names to the backend.

## Measurements

Run `node <scratch>/journal/wasm-bench.mjs` from the checkout root. Node 26.15.0, V8 14.6.202.34-node.58, Apple M5 Pro. Each op is one complete kernel on preallocated buffers. The object version creates small JS objects at each vector operation. V8 may eliminate some of those allocations. Both JS versions use normal JS numbers with Float32Array stores. Wasm uses f32 throughout and direct exports. The script compares every output with scalar JS before timing. Maximum absolute error was 5.37e-7.

After at least 80 ms warm-up per implementation, use the median of seven timed batches, rotating order. Emit + compile + instantiate includes wrapper setup and excludes parsing, input copies and first invocation. First is one sample in the process. Repeat is the median of 15, with possible V8 module caching. Results are local observations.

| Kernel | Objects ops/s | Scalar JS ops/s | Scalar Wasm ops/s | SIMD ops/s | Binary bytes | First ms | Repeat ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2,048 bodies, all pairs | 70.29 | 218.36 | 249.11 | — | 370 | 1.609 | 0.174 |
| 512×512 pixels, 6 sin/cos + mix iterations | 30.79 | 37.54 | 34.88 | — | 368 | 0.598 | 0.178 |
| 65,536 points × 8 mat4x4 transforms | 85.51 | 611.75 | 953.19 | 1,419.79 | 588 / 339 | 0.328 / 0.305 | 0.105 / 0.066 |
| 65,536 vec4f × 12 multiply-adds | 248.97 | 1,955.41 | 2,182.66 | 5,702.07 | 360 / 304 | 0.249 / 0.995 | 0.126 / 0.114 |

- Paired numbers are scalar / SIMD. Keep SIMD opt-in. Packed columns improve matrix throughput by 1.49× and vec4f arithmetic by 2.61×. Packing across the scalar ABI still costs instructions. The procedural shader with host math calls ran 7% slower than hand-scalarized JS.
- Return strategies, same vec4f swizzle and arithmetic, 100,000 dependent calls per batch. Inside Wasm, four results reached 6,988.96 batches/s vs 4,406.31 for an output pointer. The modules were 266 vs 378 bytes. Calling each step from JS reversed this, 775.13 vs 3,271.17 batches/s. Native multiple results cross into JS as fresh arrays. Keep multi-value internally and batch hot loops behind one export, writing output into shared buffers.
- 62 focused Vitest tests passed, including validation, parser integration, SIMD, memory checks, traps and ABI checks. Package tsc and type-aware lint of the seven owned files passed.

