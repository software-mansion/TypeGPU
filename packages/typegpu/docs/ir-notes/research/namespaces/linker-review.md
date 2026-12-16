# Linker review

> Agent report, as delivered, for the first combined version at `9099c3484`. All 23 tests pass since `f273c2c76` and `40932feb9`.

Reviewed `typegpu-ir-scaffold..9099c3484`. All 23 tests in the three `tests/link.review.test.ts` files failed on the reviewed code. Local commit `b5a39ae99` contains only those tests. Locations below are relative to each package's `src`.

## 1. High — GLSL storage reads disappear

`links a GLSL function reading storage under its original identity`

A function reading one float from storage yields empty item output. Its records contain the full shader, and asking again creates five fresh records. In GL `glsl/stages.ts:90`, storage lowering replaces nodes that `link.ts:287,455` looks up by original identity. Cache lowered declarations per linker and associate their records with the original nodes.

## 2. High — Failed GLSL requests change later types

`discards the GLSL array wrapper of a failed request`

Flatten a nested array of Cell { uint a }, then fail on a workgroup variable. A later Cell { float b } array wraps the discarded uint struct as Cell_1. A clean resolve wraps the float struct. `core/resolve/namespace.ts:108` writes targetData straight through. Stage the helper map until commit, including the closures created in GL `flattener.ts:575`.

## 3. High — GLSL sampling changes across requests

`retains the texture flip and sampler pairing across requests`

Sample one texture with linear and nearest samplers in successive requests. The second sample uses the first uniform and unflipped coordinates. Joint resolution uses a second uniform and the flip helper. GL `flattener.ts:357,1415` reuses the name without restoring texture information. Keep texture and sampler assignments transactionally across requests.

## 4. High — Literal declarations collide with generated names

`reserves names declared by a GLSL template` and `reserves fixed names declared by a raw declaration`

A GLSL template defining helper gets a second helper body. WebGL rejects it. A WGSL declare defining answer gets a generated function named answer. Naga rejects it. `link.ts:170,350` scans only templates with WGSL keywords. Reserve literal globals from both sources using the selected language, and reject conflicts with previous commits.

## 5. High — Template-only resource metadata disappears

`keeps the immediate reached only through a template` and `keeps the log metadata reached only through a template`

With no items, an external immediate emits its variable but usedImmediate is undefined and combining it with a second immediate succeeds. A logging external emits buffers but returns no logResources. `link.ts:290–301,409–413` collects these facts only for items. Collect and commit the template's probes too.

## 6. High — Log IDs do not match projected code

`keeps every log ID when mixing items with records` and `keeps distinct log sites out of a record-only projection`

For logging pipelines A and B, A plus B's record contains both calls but only A's decoder entry. A's record alone gets both IDs. `link.ts:474–505,538` chooses between item metadata and all logs. Associate IDs with the logging declarations and union reachable IDs with item uses.

## 7. High — Nested name lookups lose dependencies and bindings

`includes a nested name lookup when projecting by entry record` and `reports the bindings of a helper named by a nested request`

Calling a helper by its requested name leaves an undefined helper in the entry-record projection. Naga rejects it. The item projection includes the helper but reports zero layouts and no catch-all where the roots report both groups. `link.ts:416–421,479` forwards only explicit roots and scans only directly requested records. Preserve the inclusion edge on the caller and derive resources from the full closure.

## 8. High — Cached lazy values lose nested declarations

`replays a nested name lookup from a cached lazy`

Two callers share a lazy snippet that asks the linker for a helper name. Only the first gets its declaration. Naga rejects the second. `resolutionCtx.ts:1040–1075` caches only the lazy result and slots. Cache and replay the lazy's explicit roots on hits.

## 9. Medium — Reentrant generation duplicates a specialization

`does not duplicate an item when a nested request names it first`

A guarded nested describe of the function being generated commits f. The outer request returns f_1 and the next request returns f again. `resolutionCtx.ts:_getOrInstantiate` checks the cache only before generation. Recheck for the same specialization before storing the outer result and reuse the inner commit.

## 10. High — One linker accepts two resource roots

`rejects a second root committed during generation` and `rejects resources of different roots captured by functions`

Both a nested commit from another root and a function capturing uniforms from two roots bypass the single-root error. `link.ts:317–340` checks only top-level inputs before nested calls. Validate owners of collected fixed resources against the latest committed root before numbering. Preserve the inner commit if the outer request fails.

## 11. Medium — A changed pin is silently ignored

`rejects a conflicting pin added to a previously numbered layout`

After numbering A and B at 0 and 1, A.$idx(1) followed by describe(A) succeeds with A still at 0. `bindingTable.ts:58` skips known layouts. Reject a pin differing from the committed index before skipping.

## 12. Medium — Folded code blocks a free group

`does not reserve a group for a layout reached only by folded code`

A helper used only for its array length emits no binding but prevents a new layout from pinning group 0. `bindingTable.ts:54` numbers every generation probe. Filter by reachable declarations before committing numbers, retaining explicit roots. This follows rule 9 in namespaces.md. The item-output comment separately describes generation-time reporting.

## 13. Low — Unrelated layouts replace the catch-all

`keeps the same catch-all when an unrelated layout is added`

Adding a manual layout changes the automatic group object returned for an unchanged uniform. `link.ts:562–567` invalidates it on any table change. Cache the group by automatic bindings, visibility, owner and group index.

## 14. High — Extension options diverge from the header

`uses the original extension settings even if the caller reuses the options array`

Push f16 into an initially empty options array after construction. Generation now emits f16(x) under an empty header. Naga rejects it. `link.ts:248–253,329` snapshots enables but reads the original array for generation. Use the same snapshot for both.

## 15. Medium — Raw entry points are omitted

`lists a compute entry with a raw WGSL body`

A tgpu.computeFn with a WGSL body emits @compute but entryPoints is empty. `link.ts:206` checks only fnKind. Carry the known stage from the entry shell onto its raw declaration.

## 16. Medium — One-shot output changes after return

`snapshots the input list before returning a one-shot link`

Clearing the caller's array before reading code yields an empty string despite the committed function record. `link.ts:605` closes over the mutable array. Snapshot the inputs before describe and reuse that snapshot for the deferred output.

## 17. High — Three drops hoisted enables

`installs an enable hoisted from a TypeGPU declaration`

A function using declare('enable f16;') and a half literal reaches the WGSL builder with 1h but no enable. Naga rejects it. Three `typegpu-node.ts:generate` installs only linker.enables, which excludes raw directives. Forward hoisted enables from the header to the builder once per stage.

## 18. Medium — Three skips analysis after failure

`retries analysis after a dependency throws`

A dependency throws on its first analysis. Retrying the same node and builder never visits it again. Three `typegpu-node.ts:analyze` sets tgpuAnalyzed before describe succeeds. Clear the flag on failure or mark completion after success.

## Suspected, not reproduced

No additional confirmed memory regression. The failed GLSL helper retains the old schema in the example above, but I did not establish a separate long-term leak.

## Checked and passed

274 existing tests passed across link, resolve, namespace, extension, pipeline, garbage-collection and Three suites. Three temporary controls passed for WGSL rollback including catch-all conflicts, two nested levels with a separate linker, and vertex/fragment visibility. The new files type-check and pass formatting. Naga 30.0.1 rejected five reduced WGSL examples. The WebGL suite also reports the duplicate helper in its compilation hook. I did not exhaustively compare every default output against the base.
