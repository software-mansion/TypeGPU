> Copied from the task's scratch folder. Links to logs and scripts point at files that stayed there.

# Raw WGSL reader

Branch `ir-v2-lean-raw`, head `e8bc471621aecff622e7f3393f134cdbfa5486d0`. The app shrank by 6,047 minified bytes and 1,732 Brotli bytes. Resolve shrank by 226 minified bytes and 8 Brotli bytes. The latter is noise. The changes add 26 source lines overall.

## What changed

The example app never calls `tgpu.fn`. Its root still exposes `createGuardedComputePipeline`, which called `fn([u32, u32, u32])(callback)`. This retained every path of the public shell, including WGSL header expansion, reading, struct binding, type checking and the generic factory. The root now wraps its JS callback directly. Both paths use the same shell implementation for schema checks, generic unwrapping, slot bindings and CPU calls. Only the public factory supplies the ordinary WGSL reader. The callback type is checked at compile time. No public API or plugin change.

The root also builds a compute entry with a literal WGSL template. That is a real use of the body reader even in apps with no strings of their own. The three stage factories in the example independently accept strings.

The parser, raw reader and diagnostic formatter already shared forward maps. The printer had 17 duplicate texture spellings. The three arrays now follow the contiguous IR ranges for sampled, depth plus external, and storage textures. The printer uses them directly. The forward maps are derived once and can drop from a printer-only build. This also avoids a conflict with the types branch, where the formatter delegates to the printer. The table commit removes six lines and 248 minified bytes in both bundles. App Brotli grew 88 B and resolve Brotli fell 61 B. Treat it as source simplification and measure it separately when integrating.

## Measurements

Rolldown production, bytes. Source lines removed are deletions minus additions from Git.

| Commit | Step | App min | App Brotli | Resolve min | Resolve Brotli | Lines removed |
|---|---|---:|---:|---:|---:|---:|
| 023dc4115 | Start | 306,010 | 81,938 | 163,620 | 48,540 | — |
| b958428c5 | Wrap guarded JS callbacks directly | 300,555 | 80,253 | 163,630 | 48,625 | −20 |
| dedf7f186 | Share texture spellings | 300,307 | 80,341 | 163,382 | 48,564 | 6 |
| e8bc47162 | Bind headers only for ordinary functions and share path checks | 299,963 | 80,206 | 163,394 | 48,532 | −12 |

[App](done.appsize) and [resolve](done.bundle-size) ran sequentially. Data stayed at 24,807 / 6,877. All exports went from 371,119 / 97,598 to 370,921 / 97,654. The esbuild app ended at 329,758 / 90,141. The gain is specific to bundlers that can drop unused namespace properties.

The two `SHARED:` commits touch `core/function/tgpuFn.ts` and `core/root/init.ts` (b958428c5), then `wgsir/typeNames.ts` and `wgsir/flatten/wgsl.ts` (dedf7f186). The last commit is confined to the raw task.

## Reachability experiments

The plugin [adds metadata to the callback](resolve.js.transformed) and leaves the `tgpu.fn(...)(...)` and `tgpu.resolve([...])` calls intact. A tagged template is converted to a string by `stripTemplate`. The same saved shell can receive a tag, a dynamic string or a callback. Neither plain string path requires a snippet, a declaration or template resolution. Registering a reader from those modules misses valid programs. Registering from the shells retains it. Resolution is synchronous.

[Load-hook controls](probe.mjs) on the unmodified dist, minified / Brotli. These are size bounds. The two restricted paths would require new exports or a plugin rewrite of proven call forms. The [resolve outputs](probe-base.wgsl) match byte for byte in all three rows.

| Restricted calls | App | Resolve |
|---|---:|---:|
| None | 306,010 / 81,938 | 163,620 / 48,540 |
| Callback-only ordinary fn | 301,143 / 80,338 | 158,584 / 46,961 |
| Also callback-only stages and array-only resolve | 294,633 / 78,118 | 152,631 / 44,837 |

The first restriction would cost a different factory import for callback users. The second would also require an array-only resolver or separate template API. Unproven calls must keep the original exports. The last app figure disconnects the root's real WGSL compute body too. Achieving it would require replacing that template with equivalent generated IR. No restricted public calls shipped. The actual first commit saves more in the app than disconnecting just the reader because the root also loses the generic factory. The esbuild app still includes the namespace and grew from 329,979 / 90,157 to 330,070 / 90,238 in that step.

## Signature safety

The brief expects WGSL to catch mismatched types at call sites. In `rawFunction`, both the parameter and return types emitted are the **shell types**. The written types disappear. Naga 30.0.1 [rejected](written.naga) a vec3f argument to the written vec4f function and [accepted](replaced.naga) the same call after shell substitution. Unused parameters need no call at all. An empty body can hide any parameter mismatch and a literal return can adapt to the shell. This includes struct identity, counts and pointer access. All structural checks and arity checks remain in production. Equivalent long and short vector names stay accepted.

## The remaining reader

Entry-only apps used to retain the header binder inside `resolveRaw` even after the header parser was gone. Now a written signature carries its own binding function. The resolver calls it with the same lookup it uses for body holes, inside the existing scope probe. This keeps getters lazy and preserves resolution order. Snippet expansion, parameter types and bodies now share the test for the start of an external path. Directive names are validated and returned together. Entry inputs use the descriptor-preserving function external merge.

The scanner already tokenizes each fragment once. A leading directive must be complete before it can move. A pasted header can change the tokens the signature reader will see. Scope walks must wait for these two steps, and the minifier receives a different, fully assembled string. Combining all of this in the tokenizer would retain header logic in the entry-only bundle. Keeping the separate consumers lets Rolldown drop it. The entry app's plain bundle has `rawEntry`, `rawFragment` and `resolveRaw`, with no `rawFunction`, `readHeader`, `functionTokens`, `readSignature`, `headerParts`, `headerType` or `createGenericFn`.

External hints still use only the resolved prefix. The warning uses dots and the hint uses underscores. Sharing a helper for these two joins would add a closure to every insertion. The generated snippet already records a trailing line comment in the lexer. The printer must still handle hand-written IR with comments spanning holes. Neither boundary was removed.

## Development checks

No new `DEV` gates shipped. I measured a shorter production signature error. It retained every check and removed the detailed shell and WGSL spellings from the minified Rolldown build. [App](raw.appsize) 299,963 / 80,206 and [resolve](raw.bundle-size) 163,126 / 48,519. A negative guard left the spelling code in the plain bundle. I tried an explicit development helper too. Both variants changed diagnostics. Eight extra production assertions expected detailed mismatch errors. Two of those tests also compare emitted WGSL, so I restored the full message. That cost zero app bytes, 268 minified resolve bytes and 13 Brotli resolve bytes.

The discarded gate affected these cases only, grouped by file.

- `rawFn.test.ts` checks external array lengths in parameter and return types, checks nested type snippets without losing struct identity, throws when parameter type mismatch, throws when compound parameter type mismatch, throws when return type mismatch, throws when an external struct in the header is a different struct with the same name.
- `review-c2.raw.test.ts` R02 a raw header that disagrees with the shell names the texture type in the error, R02 spells storage and depth textures in raw header errors.

## For the maintainer to decide

No behavioral removal recommended. If API alternatives are acceptable, the two restricted-call controls above bound their savings. Dropping structural checks would erase errors that a browser never sees. The cost study priced a weaker spelling-only check at 1,251 minified / 392 Brotli bytes saved before the guarded split. It also rejected equivalent spellings and lost struct identity. That code is already absent in this app after the split.

## Verification notes

The original raw differential generator assumes it can rename a struct by writing another name in the header. The starting commit already rejects this. A [scratch comparison](exact-compare.mjs) used the same 12,000 inputs with seed 0x705ca1e against the actual start commit. It compared all outputs and the exact error text. [Result](exact-compare.log) was 7,191 identical modules, 4,809 matching rejections and zero differences. A [second run](exact-positive.mjs) used matching struct names to cover successful binding in every case. [All 12,000 modules matched](exact-positive.log). Naga rejected zero modules in either set.

The first capture hit the 5,000-local timing limit. Its focused rerun passed. The first commit's unseeded run hit that limit and the probability example timeout. Both passed on rerun. The table commit hit only the probability timeout and passed on rerun. Production runs for those commits had the 129 baseline failures plus two lazy JIT probe failures, and the table commit also hit the naming limit. All extra cases passed on focused production reruns. No test definitions, assertion limits or snapshots changed. Logs are beside this report.

## Final checks

- [Seeded corpus](done.corpus) with seed 117440512 in rawFn and targetOptions. Every step matched the start, 4,083 records in 283 files. [Final recursive diff](done.diff) is empty. The last capture hit the same timing limit as the first. [All 24 tests in that file passed](done.retry) on a focused seeded rerun.
- [Development](done.dev) passed 5,406 tests across 415 files with one expected failure. The validator reported no unexpected rejection. This covers the linker, parser, GLSL and JS targets. No browser tests ran.
- [Production](done.compare) had the 129 baseline failures plus the 5,000-local timing check. The [focused production rerun](done.retry-prod) passed all 24 cases.
- [Node interleaving](done.inter3) against the requested `final` workload. Particles medians went from 0.417 to 0.372 ms, paired median −5.7%. Procedural went from 15.363 to 15.139 ms, paired median −2.5%. No evidence of a repeatable slowdown. The runs were noisy, with the procedural paired range from −22.0% to +31.4% between p10 and p90. These workloads measure the shared resolve path.
- The full [four-worker production recheck](recheck.compare) matched the baseline failure list exactly. Both runs had 5,278 passes and 129 failures.
- [Types](done.types), [style](done.style) and [circular dependencies](done.circular-deps) passed at every step. The final committed diff passed `git diff --check`.
