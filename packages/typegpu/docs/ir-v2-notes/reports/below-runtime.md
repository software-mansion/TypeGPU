> Copied from the task's scratch folder. Links to logs, bundles and scripts point at files that stayed there.

# Runtime bundle on ir-v2-below-runtime

## Changes

The typical app uses buffers. Each buffer used to pull in two complete dispatch tables, packed formats, a binary reader, a writer and a layout cursor. The minified source map charged 11,481 bytes to dataIO alone. I reused the residue scripts to attribute modules and functions, then measured each idea in the actual minified app. The control matched the benchmark bundle byte for byte.

1. Read, write and patch at absolute byte offsets in a DataView. Reuse schema constructors for vectors and matrices, layout offsets for fields, the existing binary16 conversion and a shared component encoding for interpreted and compiled packed writes. A packed schema carries its byte size, reader, writer and code generator on its internal data. The pure factory call can disappear with that schema. BGRA and 10-10-10-2 have separate codecs. The usual app no longer pulls in the packed codecs or the typed-binary reader and writer classes. Both JIT and no-eval execution remain available.
2. Share size calculation across struct and unstruct, and across array and disarray. Preserve their different alignment rules. Compute field offsets directly and keep the high bits of large byte positions. Remove the unused alignment helper. The shader layout still has a separate job. It handles inferred types and overrides. Host layout also handles loose packing and runtime arrays.
3. Build one matrix implementation per shape from the column constructor and dimensions. Install numeric accessors once on each prototype. Preserve writable columns, mat3 padding, iteration, element indices and string conversion. The private implementation classes are now named Matrix. The public factories and types stay the same. Console reflection still needs all three shapes.
4. Route sampled and storage descriptors and public constructors through the same two helpers. Keep the existing keys, cache, defaults, format and dimension checks. Check own keys so prototype names still fail.
5. Keep detailed diagnostic strings and work used only for development warnings in development builds. See below.

## Size by step

Rolldown production bytes. Lines removed are net deletions. The baseline uses the revised runtime brief.

| Commit | Change | App min | App Brotli | Resolve min | Resolve Brotli | Lines removed |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 70edd1efe | main | 277,201 | 66,688 | 176,221 | 43,333 | |
| 24c8c0c91 | start | 265,897 | 72,274 | 147,284 | 44,793 | |
| 97bc1ee80 | Buffer codecs and patches | 253,162 | 70,316 | 147,284 | 44,793 | 520 |
| 0e8d004c6 | Byte layout | 251,846 | 69,980 | 147,284 | 44,793 | 148 |
| e173ef562 | Matrix constructors | 249,097 | 69,642 | 147,203 | 44,726 | 352 |
| e90d61232 | Texture schemas | 247,754 | 69,530 | 147,203 | 44,726 | 75 |
| 56d3701f4 | Runtime diagnostics | 241,985 | 68,135 | 146,969 | 44,646 | −168 |

Net savings are 23,912 minified bytes and 4,139 Brotli bytes in the app, 315 and 147 in resolve, and 927 source lines. The app is 35,216 minified bytes smaller than main and still 1,447 Brotli bytes larger. Resolve is 29,252 minified bytes smaller than main and 1,313 Brotli bytes larger.

## Development diagnostics

Only the wording changes at 62 throw or error constructor sites. The conditions and exception classes stay in production. A short message still identifies the failure. No rejection depends on later shader validation. The exact set of sites, original line numbers and production messages is in diag.log.

- Texture usage and flags, raw byte layout, block and image dimensions, mip levels, render usage, formats, unsupported mipmaps and GPU-only access to views and samplers.
- Buffer bindings, GPU-only access, uniform and storage usage, flags, alignment and self-copy.
- Immediate feature requirements, timestamp features, query sets, indirect bounds and alignment, missing index buffers and mismatched stage locations.
- Guarded pipelines, resource unwrapping, missing or malformed bindings, missing groups, vertex buffers and immediate values.
- Array elements and counts, struct members, keys, completion, runtime array position, alignment and size attributes.

Two pieces of work served existing development diagnostics alone. AutoStruct now allocates and fills the collision set only in development. It still validates keys and records members in both modes. Indirect draws and dispatches still validate size and alignment. The prefix walk only runs for the development padding warning.

I extracted all changed throw and super expressions with the TypeScript parser. For 20 generated inputs per site I compared the original and new development messages, checked the constructor at the site and exercised the production expression in a throw harness. That gives 1,240 comparisons. This isolates message construction. The suite and the runtime comparisons below also exercise the surrounding control flow.

## Experiments

These are whole-app probes. Stubs were applied by the scratch bundler only. Their prices overlap and depend on the starting point.

- Removing the matrix reader entries alone saved 556 minified bytes and 2 Brotli bytes. Console reflection retained the constructors. Generating numeric accessors alone after the codec change saved 1,663 / 201. Sharing the whole implementation also removed hundreds of source lines.
- The first DataView pass reached 252,932 / 70,304. I kept 12 more compressed bytes to improve scalar and packed no-eval performance. The format-specific JIT special cases alone were worth just 127 compressed bytes at the start.
- After the codec change, sharing the size walkers saved 109 Brotli bytes. Replacing the offset cursor alone saved 227. Together the probe saved 198. Using the codec byte size as well gave a larger reduction.
- A shared factory with a dimension switch reached 248,354 / 69,647 after the matrix change. That cost 5 compressed bytes. Tables reached 247,754 / 69,530.
- On the final app, stubbing both synchronous pipeline initializers saved 1,250 / 199. Sharing descriptor preparation and completion with async initialization saved only 679 / 34. A common compile method with a mode flag saved 907 / 40. Both versions introduced additional indirection for savings below the noise floor.
- The texture helper already shares pipeline caching. The public texture, root and pipeline methods keep their implementations reachable. Deferring allocation inside a method does not let the bundler drop its dependencies. Render vertex attributes still need the vertex format map. Console reflection keeps atomics and matrix constructors live. Half conversion is also used by constant evaluation and logging.
- Bind group layouts and host usage flags are needed before resolution and for explicit layouts. The resolved module cannot supply those in general. Invalid schema construction and invalid writes can occur separately. I kept both sets of checks.

## For the maintainer to decide

Upper bounds measured by removing implementations at the starting commit, in minified / Brotli bytes. These would change what callers can do.

| Probe | Bytes | Effect |
| --- | ---: | --- |
| Remove generic data IO and the fallback writer | 15,163 / 2,389 | Reads and writes without code generation would need replacements. The codec change already recovered most of this. |
| Remove JIT writing | 3,549 / 1,050 | Lose compiled whole and partial writes and the performance option. |
| Remove matrix reads and console matrix reflection | 6,420 / 1,219 | Matrix values could no longer be decoded correctly. Some of these bytes are already gone. |
| Separate texture utilities | 4,727 / 1,306 | Image uploads, color clears and mipmaps would need an extra entry point. |
| Separate timing and queries | 3,707 / 806 | Query set creation, timestamp writes and performance callbacks would need explicit opt-in. |
| Separate automatic IO | 2,895 / 811 | Bare render functions would need wrappers or a separate import. |
| Separate immediate data | 1,047 / 199 | Pass-level immediate state and validation would need explicit opt-in. |

After the codec change, stubbing descriptor synthesis saved 2,569 / 475. Default texture views would need explicit schemas. Sharing the constructors recovered part of that saving without changing callers.

## Checks

I ran both size scripts serially at each step. The final minified maps match the shipped benchmark inputs. The app contribution from dataIO went from 11,481 to 3,572 bytes. The compiled writer went from 3,320 to 2,256. Matrix code went from 5,429 to 2,680. Of typed-binary only 130 bytes of utilities remain. No vertexIO code remains in the app.

- All five seeded captures matched all 283 files in base2. All five unseeded non-browser development runs passed all 415 files. That includes the linker, parser, IR validator, GLSL and JavaScript targets.
- Each step passed test:types, test:style and test:circular-deps. No tests or shader generation files changed.
- I compared production failures by path and full test name against m3-prod-failures.txt. The first four commits had exactly the original 320 failures. The final run is detailed below.
- diffio.mjs compared 41 vertex formats and 20 numeric shapes. All 122 whole and partial generated writer bodies were identical. Across 5,396 layouts it compared 10,792 writes, 10,792 reads and 10,792 patch results including target bytes. Cases covered JIT on and off, arbitrary offsets, nested packed and ordinary schemas, padded matrices, binary16, atomics, buffers, typed views, short reads, unsupported booleans and sparse patches.
- difflayout.mjs compared another 5,081 generated layout trees including strides, field offsets, padding, cache identity, contiguity and prefix length, large buffers and runtime arrays.
- diffmatrix.mjs compared 6,000 values across the three shapes. It covered default, scalar, column and copy construction, identity, enumeration, iteration, schema, string conversion, column mutation and indexed writes including padding.
- diffrt.mjs compared both modes. Per mode it checked 48 sampled descriptors, 640 storage descriptors and 32 malformed cases. It compared cache identity against the public factories, properties and IR nodes. It also checked 500 image writes, 1,500 binding cases, 3,000 indirect dispatch and draw offsets, 500 automatic structs, 500 schema cases and 2,000 custom errors. It compared return values, warnings and exception classes, and exact development messages.

## Hurdles

The common baseline was stale. I used the runtime overrides for commit, capture and failures. The development runner reports 5,405 passed plus one expected failure, two skipped and one todo. That agrees with m3-suite.log. The production JSON counts 5,086 passes and 320 failures at the start. In the texture capture the 5,000-locals timing test hit its limit under load. All 24 tests in that file passed in isolation and the full development suite passed. The corpus diff was empty. On the diagnostics step the probability example exceeded five seconds while other checks ran. It passed in isolation and I repeated the full suite separately.

## Timings

The requested inter3 reference is the benchmark build called final. It differs from the runtime starting commit. Each comparison interleaves 12 measured rounds after warmup. The paired change is the median of the per-round ratios.

| Workload | Reference ms | Here ms | Paired change |
| --- | ---: | ---: | ---: |
| particles | 0.225 | 0.206 | −8.6% |
| procedural | 7.757 | 7.750 | +1.8% |
| particles, repeat | 0.195 | 0.187 | −5.1% |
| procedural, repeat | 6.528 | 7.190 | +10.1% |

The second procedural result called for a comparison to the exact starting commit. I ran 32 interleaved rounds including the saved residue2-m3 workload for 24c8c0c91, this head and final. The harness imports several TypeGPU builds at once, which prints duplicate-version warnings.

That run gave +3.9% particles and +7.5% procedural relative to the saved m3 workload. A two-build repeat gave +2.5% and +8.6%. Inspecting the saved workload showed extra code including LayeredFlattenState. I rebuilt the starting source from git with the same package metadata and dependencies as this checkout. That removed the difference in linker reachability. With two builds inter3 rotates then reverses the order on odd rounds, which puts the first variant first every time. I tested both orders.

| 32 rounds against a fresh 24c8c0c91 | Start ms | Here ms | Paired change |
| --- | ---: | ---: | ---: |
| particles, start first | 0.170 | 0.171 | +0.9% |
| procedural, start first | 6.052 | 6.222 | +2.9% |
| particles, head first | 0.172 | 0.169 | −1.1% |
| procedural, head first | 6.068 | 5.870 | −4.0% |

I inverted the ratios from the reversed run so a positive number always means a slower head. The procedural change above 2% did not repeat with the same package setup and the order reversed. The order effect limits precision. See inter3.log, inter3-repeat.log, inter3-m3.log, pair.log, apples.log and invert.log.

I also timed host operations against 24c8c0c91. These are small Node microbenchmarks, with the JIT disabled for IO. The two 5,000-element uint8x4 writes took 1.315 and 1.285 ms, up from 1.221 and 1.161 ms. The corresponding reads were faster. The f32 and vec3f runs were faster in both directions. Matrix and BGRA results varied. Matrix creation and indexed access showed no consistent slowdown. The raw timings are in time-end.log and matrix-final.log. Compiled writer bodies were unchanged.

## Additional production failures

The isolated full run gave 5,041 passes and 365 failures. The 320 original failures remain. I checked the exact assertion at each of the 45 new failures in source-assertions.log. All 45 assert diagnostic text. There are 33 inline error snapshots and 12 other throw assertions. None compare generated code. An earlier run concurrent with the type and style checks also reported two lazy JIT probe failures. Both passed in the full rerun.

#### packages/typegpu/tests/array.test.ts

- array throws when a non-location decorated element type is passed
- array throws when invalid number of arguments

#### packages/typegpu/tests/buffer.test.ts

- TgpuBuffer schemas with a size that is not a multiple of 4 throws a clear error for unaligned partial writes
- TgpuBuffer schemas with a size that is not a multiple of 4 throws a clear error for unaligned patches, without applying any part of them
- TgpuBuffer should patch loose data and reject unaligned ranges

#### packages/typegpu/tests/bufferBindings.test.ts

- root.createMutable allows creating bufferUsages only for buffers allowing them
- root.createReadonly allows creating bufferUsages only for buffers allowing them
- root.createReadonly cannot be accessed via .$ in a function called top-level
- root.createReadonly cannot be accessed via .$ top-level
- root.createUniform allows creating bindings only for buffers allowing them

#### packages/typegpu/tests/bufferRegion.test.ts

- buffer region IO clears, copies and reads only its bytes
- buffer region IO rejects writes that do not start and end at a multiple of 4 bytes

#### packages/typegpu/tests/commandEncoder.test.ts

- TgpuCommandEncoder does not leak a pipeline-held bind group into a later pipeline sharing the layout
- TgpuCommandEncoder throws when a used bind group is missing

#### packages/typegpu/tests/computePipeline.test.ts

- TgpuComputePipeline dispatchWorkgroupsIndirect throws when offset is not multiple of 4
- TgpuComputePipeline dispatchWorkgroupsIndirect throws when raw GPUBuffer size is not enough for dispatch
- TgpuComputePipeline throws an error if bind groups are missing

#### packages/typegpu/tests/guardedComputePipeline.test.ts

- TgpuGuardedComputePipeline rejects passes and encoders in .with()

#### packages/typegpu/tests/immediates.test.ts

- tgpu.immediateVar compute pipelines throws when the environment does not support immediates

#### packages/typegpu/tests/renderPipeline.test.ts

- drawIndirect / drawIndexedIndirect buffer and offset validation drawIndexedIndirect throws when offset is not multiple of 4
- drawIndirect / drawIndexedIndirect buffer and offset validation drawIndexedIndirect throws when raw GPUBuffer size is not enough for drawIndexed
- drawIndirect / drawIndexedIndirect buffer and offset validation drawIndirect throws when offset is not multiple of 4
- drawIndirect / drawIndexedIndirect buffer and offset validation drawIndirect throws when raw GPUBuffer size is not enough for draw
- render pipeline behavior resolve throws when resolving pipeline having vertex and fragment functions with conflicting user-defined locations
- render pipeline behavior should only allow for drawIndexed with assigned index buffer
- render pipeline behavior throws an error if bind groups are missing
- root.createRenderPipeline disallows reserved names

#### packages/typegpu/tests/review-c1.entries.test.ts

- F33 rejects new fields that would invalidate an earlier output constructor

#### packages/typegpu/tests/struct.test.ts

- struct rejects a runtime-sized array that is not the last prop
- struct rejects a struct prop that contains a runtime-sized array
- struct throws when struct prop uses a reserved word

#### packages/typegpu/tests/texture.test.ts

- TgpuTexture Texture view Texture methods block-compressed textures rejects data that does not match the compressed block byte count
- TgpuTexture Texture view Texture methods block-compressed textures rejects explicit ASTC regions misaligned on either axis
- TgpuTexture Texture view Texture methods block-compressed textures rejects explicit BC1 regions that do not cover whole blocks
- TgpuTexture Texture view Texture methods depth24plus texture operations rejects clear() for formats without a defined byte layout
- TgpuTexture Texture view Texture methods depth24plus texture operations rejects raw-data write() for formats without a defined byte layout
- TgpuTexture Texture view Texture methods depth24plus-stencil8 texture operations rejects clear() for formats without a defined byte layout
- TgpuTexture Texture view Texture methods depth24plus-stencil8 texture operations rejects raw-data write() for formats without a defined byte layout
- TgpuTexture Texture view Texture methods throws an error and warns on the type level when the required render usage is missing
- TgpuTexture Texture view Texture methods throws when image dimensions do not match texture without a fit mode
- TgpuTexture Texture view Texture methods throws when image source writes are missing render usage
- TgpuTexture rejects combining transient texture usage with sampled usage
- TgpuTexture wraps an existing GPUTexture without creating or destroying one

#### packages/typegpu/tests/tgslFn.test.ts

- tgpu.fn called top-level throws helpful error when reading a uniform

#### packages/typegpu/tests/wgslBuffer.test.ts

- d.buffer rejects buffers nested in other schemas
