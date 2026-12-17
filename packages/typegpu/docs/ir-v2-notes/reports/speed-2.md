# Resolve time after the fix wave

Local branch ir-v2-speed-2, a18ba5b5c. I merged ir-v2 and checked it again after measuring. It was still at 40d2b048e. The separate D05–D10 fixes were outside that revision.

The largest losses came from traversing finished roots for bindings, collecting children in source order and allocating callbacks for operand sequencing. The new walk stops once it finds every reported resource. I also deferred diagnostics, reduced probe and operand allocations, and moved body decoding to metadata normalization. The generated corpus is byte-identical.

Against the string generator, Node took 0.193 ms on Particles (−33.9%) and 6.796 ms on Procedural (−41.3%). Bun took 0.183 ms (−44.9%) and 6.624 ms (−42.0%). Node allocation beat head0 on both. Procedural time was close to the 5% threshold against head0 and sensitive to how the runs were combined.

## Where the time went

I used the supplied bundles for base (f68ea99c7), v1 (23b827333), head0 and pre. For the intermediate revisions I extracted TypeGPU with git archive, emitted JS with the workspace tsc and inlined the package version as buildwl.mjs does. I used the same tinyest build and buildwl.mjs for both workloads. The F3 merge alone did not compile. I used the reconciliation at 4d284166f.

Each line measures the change from the preceding revision. Times and percentages are medians of differences and ratios within the same round, pooled across three Node processes (36 rounds). Allocation is the difference of the median bytes per resolve. The medians do not add. The machine was shared. Base varied from 12.33 to 16.46 ms on Procedural, so small changes in either direction are inconclusive.

| Through commit | Particles ms (%) | Bytes | Procedural ms (%) | Bytes |
| --- | ---: | ---: | ---: | ---: |
| 0b273fce3 head0, absolute | 0.229 | 627,854 | 8.306 | 16,015,914 |
| ff1cc94d5 before sequencing | +0.004 (+1.8%) | −5,226 | −0.166 (−1.9%) | −671,935 |
| 12bd7db82 sequence operands | +0.006 (+2.3%) | +83,477 | −0.256 (−3.1%) | +2,001,027 |
| edd978f5b isolation, types and returns | +0.003 (+1.1%) | +3,487 | −0.042 (−0.6%) | −225,513 |
| 1a81824a7 reachable bindings | +0.024 (+10.4%) | +44,513 | +0.650 (+8.8%) | +1,264,661 |
| 4d284166f remaining F1/F3 fixes | +0.003 (+1.3%) | +6,008 | −0.207 (−1.9%) | +147,431 |
| 869952272 F2/F5, source order, diagnostics, acceptance and gates | +0.021 (+8.1%) | +119,023 | +0.498 (+6.1%) | +2,948,159 |
| 9ae0a23ee size trims | −0.007 (−2.1%) | +758 | +0.457 (+4.8%) | +102,928 |
| e8c1bee0d numeric checks | +0.001 (+0.4%) | −4,289 | −0.046 (−0.5%) | +141,072 |

Across the whole wave, head0 to pre took an extra 0.064 ms (+27.3%) and 247,752 bytes on Particles. It took an extra 1.171 ms (+16.6%) and 5,707,833 bytes on Procedural.

On Bun, 1a81824a7 cost 0.024 ms (+9.8%) and 0.424 ms (+5.6%). The 4d284166f to 869952272 group cost 0.011 ms (+5.2%) and 0.438 ms (+6.1%) paired. Within it, source-order traversal alone (94dc32394 to 7b071fcf1) cost 0.002 ms (+1.0%) and 0.345 ms (+5.0%) paired. Sequencing cost 0.002 ms (+0.7%) and 0.373 ms (+6.1%). These are single-process checks. Raw data is in bench/results/inter-s2attr{1,2,3}-node.json, inter-s2attr-bun.json and inter-s2more-bun.json.

Fresh procedural CPU profiles put Resources at 3.5% of samples on head0 and 7.9% on pre. moduleResources.js rose from outside the top 25 to 4.8%, the generic walker from 2.8% to 5.2%, and generator.js from 2.4% to 6.4%. In the last module noteSource alone took 2.3%. The numeric result wrapper took 0.8%. I left the numeric checks in place. A parent expression can erase an invalid fold before another check sees it.

One additional Node process split the acceptance group at 7b071fcf1. Switching to source order added 121,217 and 2,578,476 bytes, +0.012 ms (+4.9%) and +0.136 ms (+1.9%). The rest from there through 869952272 added 24,744 and 349,528 bytes, +0.013 ms (+4.7%) and +0.290 ms (+4.1%). See inter-s2inspect-node.json. The two large allocation jumps came from the per-node children arrays and the per-operand callbacks.

## What changed

I measured each step against the preceding build. Same paired method as above. The first three rows use inter-s2steps{1,2,3}-node.json. The operand row compares s2effects with s2alt directly in runs 2 and 3. The final row compares s2norm3 with s2final in inter-s2duel{1,2,3}-node.json.

| Commit | Particles ms (%) | Bytes | Procedural ms (%) | Bytes |
| --- | ---: | ---: | ---: | ---: |
| b74710c00 resource walk | −0.003 (−1.1%) | −124,058 | −0.775 (−9.7%) | −3,585,586 |
| 6d77e9621 generator checks | −0.015 (−5.5%) | −63,980 | −0.144 (−2.0%) | −562,912 |
| e5303a2c5 probe transforms | −0.026 (−11.2%) | −42,331 | −0.237 (−3.1%) | −344,774 |
| c3330cdf3 ordered operands | −0.004 (−1.9%) | −39,713 | +0.035 (+0.5%) | −1,038,834 |
| a18ba5b5c normalize body once | −0.035 (−11.8%) | −38,632 | −0.097 (−1.3%) | −61,073 |

- Resources reuse one child array and one callback for the entire walk. The standalone effect counts bound the number of distinct resources. Stop when every one has been found. The two workloads reach that point after 22 and 186 distinct nodes. Folded uses and multiple stages can make the bound loose. A linker can reach declarations from earlier requests, so it still walks the whole graph. Source order and explicit roots are preserved.
- Generate diagnostic text only on errors. Walk an initializer for local constants only after it qualifies for a constant declaration. Stop scanning an entry body once all candidate parameters occur. The only expression roots are value declarations, so one test covers both in noteSource. I kept its weak keys. Keeping all arguments alive until generation ends did not consistently improve time.
- Transform scopes form a stack. Ordinary reports need no transform array or callback. A new unit test checks filtering by probe, inside-out application and exception cleanup.
- The operand loop passes each item and index directly through after. Nested hoists still capture the earlier operands. This step paid for itself in allocation. Its timing change was within noise.
- Decode a V2 plugin body once at metadata normalization. V1 already supplies a plain block. All specializations now see the same tree. External values still resolve on each request. Keeping a separate cached copy failed two tests that rewrite and restore a return expression. I dropped that approach. I also restored the original probe payload insertion to fit the Brotli budget. A single earlier comparison (inter-s2normeffect-node.json) had this step slower by 0.029 and 0.139 ms. The repeated comparison favored it. Particles timings are particularly noisy.

## Final timings

Apple M5 Pro, Node 26.15.1 and Bun 1.4.5. I ran inter3.mjs in separate processes, one at a time. No concurrent tests of my own. Each process warmed up for four rounds and measured twelve. Each round timed 300 Particles resolves and 25 Procedural resolves per build. The order rotates inside each round sequence. I also rotated the challengers between processes. I rebuilt the committed checkout with buildwl.mjs --build after the merge check.

Each cell gives the median milliseconds per resolve and the median paired change against the string generator in that process. The summary takes the median of each column across three processes. Bytes are allocated per resolve in Node. Bun lacks that counter. Raw results are in bench/results/inter-s2merged{1,2,3}-{node,bun}.json.

| Engine | Workload | Build | Run 1 | Run 2 | Run 3 | Median | Bytes |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| node | particles | base | 0.293 | 0.286 | 0.293 | 0.293 | 833,212 |
| node | particles | v1 | 0.168 (-42.0%) | 0.198 (-32.1%) | 0.208 (-35.0%) | 0.198 (-35.0%) | 529,653 |
| node | particles | head0 | 0.206 (-28.6%) | 0.192 (-33.0%) | 0.197 (-32.2%) | 0.197 (-32.2%) | 578,436 |
| node | particles | head | 0.193 (-33.9%) | 0.199 (-30.4%) | 0.191 (-35.3%) | 0.193 (-33.9%) | 560,785 |
| node | procedural | base | 11.224 | 11.848 | 11.241 | 11.241 | 26,369,852 |
| node | procedural | v1 | 6.583 (-41.7%) | 6.967 (-42.5%) | 7.031 (-38.1%) | 6.967 (-41.7%) | 15,325,617 |
| node | procedural | head0 | 6.408 (-42.3%) | 6.959 (-42.1%) | 6.428 (-43.7%) | 6.428 (-42.3%) | 15,991,431 |
| node | procedural | head | 7.023 (-37.6%) | 6.796 (-41.3%) | 6.390 (-44.3%) | 6.796 (-41.3%) | 15,876,004 |
| bun | particles | base | 0.342 | 0.347 | 0.339 | 0.342 | — |
| bun | particles | v1 | 0.152 (-54.3%) | 0.161 (-53.5%) | 0.157 (-53.4%) | 0.157 (-53.5%) | — |
| bun | particles | head0 | 0.185 (-44.2%) | 0.193 (-44.0%) | 0.184 (-44.9%) | 0.185 (-44.2%) | — |
| bun | particles | head | 0.179 (-46.9%) | 0.193 (-44.5%) | 0.183 (-44.9%) | 0.183 (-44.9%) | — |
| bun | procedural | base | 11.628 | 11.851 | 11.767 | 11.767 | — |
| bun | procedural | v1 | 5.363 (-52.9%) | 5.843 (-51.5%) | 5.633 (-51.0%) | 5.633 (-51.5%) | — |
| bun | procedural | head0 | 5.742 (-50.1%) | 6.321 (-47.9%) | 6.040 (-47.8%) | 6.040 (-47.9%) | — |
| bun | procedural | head | 6.821 (-41.3%) | 6.624 (-42.0%) | 6.534 (-43.0%) | 6.624 (-42.0%) | — |

### Against head0

Direct paired Node changes by run were −6.31%, +4.17%, −2.28% on Particles and +7.57%, +0.58%, −0.06% on Procedural. The medians of the three paired percentages are −2.28% and +0.58%. These meet the 5% target. The allocation changes of −3.05% and −0.72% meet the 10% target.

Procedural is borderline. Pooling all 36 paired rounds gives −1.94% and +5.67%. The ratio of the two unpaired Procedural medians also gives +5.7%. The first run had the largest gap. The other two were close. I would not claim a reliable sub-5% margin on Procedural.

I also ran a five-build comparison with the previous step in the same process, three times per engine. The machine was busy. The Node Particles baseline ranged from 0.300 to 0.565 ms. The final code was 35.4% and 41.2% faster than base on Node, 46.7% and 43.8% faster on Bun. Paired directly with head0 over all 36 Node rounds it was 0.2% and 1.8% slower. See inter-s2duel{1,2,3}-{node,bun}.json. In those files s2norm3 is the final code and s2final is the preceding step.

## Output and checks

I compared 40d2b048e with the speed branch. The captures are before and check3. The only change from e8c1bee0d to 40d2b048e was the brief. I ran both non-browser corpus captures with SHADER_CORPUS_CONTINUE=1, four workers, --update=none and a 900 s timeout. The setup restored Math.random after each test and seeded it with 117440512 in rawFn and targetOptions only.

- diff -r exited 0. Each capture has 268 files and 3,916 records. SHA-256 over sorted relative paths and file contents, each terminated by NUL, was 7f0d82998156fe94ef71acac684a339a78a402d8a8db3ddfbd986510ed54c568 on both sides.
- The two workload strings also matched pre directly. Particles has 3,853 bytes and Procedural has 69,532.
- Non-browser Vitest had 5,177 passes, one expected failure, two skipped and one todo. The seven failures match the baseline by full name. They are D05, D06 and D07 in hoisting, D08 in copies, D09 in JS and D09 and D10 in GL. The new probe test passed.
- TypeGPU tsc --noEmit, test:style and test:circular-deps passed. The validator setup still installs assertValidModule. Both the standalone and linker hooks still receive every generated module. The new early exit only ends resource discovery.

### Bundle sizes in bytes

All three bundle-size.mjs repeats agreed. See bundle-s2before.json and bundle-s2norm3.json. I measured the final sources immediately before committing them. esbuild 0.25.12 and Rolldown 1.0.0-beta.45 both meet the 150 B Brotli limit. Neither data entry changed.

| Entry | Minified before | Minified after | Brotli before | Brotli after | Brotli change |
| --- | ---: | ---: | ---: | ---: | ---: |
| esbuild resolve | 335,151 | 335,327 | 90,208 | 90,325 | +117 |
| Rolldown resolve | 214,027 | 214,183 | 59,853 | 59,964 | +111 |
| esbuild data | 43,563 | 43,563 | 11,271 | 11,271 | 0 |
| Rolldown data | 41,753 | 41,753 | 10,590 | 10,590 | 0 |

## Remaining cost

In the final Procedural profile, Resources fell from 7.9% to 3.0% of samples. moduleResources.js fell from 4.8% to 0.3% and wgsir/meta.js from 5.2% to 2.2%. A late resource, pruned use or linker request can still require the whole walk.

generator.js took 6.5% on Procedural and 7.8% on Particles, up from 2.4% and 2.5% on head0. Recording the source expressions for errors inside callees took 2.4% and 1.7% of samples. At the final medians that is about 0.16 ms and 3 µs. The expression wrapper took 0.9% and 1.1%, about 0.06 ms and 2 µs. The ordered loop and after together took 1.3% on Particles, about 2.5 µs. They preserve left-to-right evaluation if a later operand hoists. These estimates include dispatch. They are upper bounds on what skipping those operations could save. The profiles are done-procedural.txt and done-particles.txt alongside this report.

If the places fix lands later, its third argument to Generator.after belongs before the variadic callback arguments. In ordered, pass 0 for places before the item and index. Keep the places fix's capture rules.

## Budget for future fixes

For ten tasks sharing 5% time and 10% allocation, budget about 0.5% time and 1% allocation per task. At the brief's head0 that gives each task about 1 µs on Particles and 31 µs on Procedural. Allow about 6 kB and 158 kB per resolve. Those time deltas are below the noise of one run. Measure three paired runs for every task, flag repeatable changes above 1%, and check the cumulative branch against head0 at each merge. Count savings against later costs. Recheck timing after the size pass.
