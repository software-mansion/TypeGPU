# TypeGPU shader generation baseline

Measured local `main` at `26b847dc5df9e73ad1eb7b2eee1fdfed2a9bddcd` with a clean worktree. Apple M5 Pro, 15 logical CPUs, 48 GiB RAM, macOS 27.3 arm64. Node 26.15.0, workspace Bun 1.4.5, pnpm 11.1.2, esbuild 0.25.12, Rolldown 1.0.0-beta.45, TypeGPU 0.12.12 and unplugin-typegpu 0.12.9.

## Run against another checkout

Set `repo` to an absolute path and choose a label. For the IR checkout run

```sh
bench=<scratch>/bench
repo=<repo>
label=ir
(cd "$repo" && pnpm install --frozen-lockfile) &&
node "$bench/bundle-size.mjs" "$repo" --label "$label" &&
node "$bench/perf.mjs" "$repo" --label "$label"
```

For a baseline rerun, use a checkout at the commit above and set `label=main`. Reusing a label replaces the corresponding JSON. The files are `$bench/results/bundle-$label.json` and `$bench/results/perf-$label.json`. Both scripts work independently after installation. Run them sequentially since each rebuilds `tinyest` and `typegpu` with the target workspace's build scripts. Keep the whole bench directory together. Generated inputs and intermediate bundles live in temporary directories under bench and are cleaned up automatically. No GPU or network is required for measurement.

## Bundle size in bytes

| Entry | Bundler | Minified | Brotli | gzip |
|---|---|---:|---:|---:|
| Resolve a lit surface | esbuild | 310,025 | 74,523 | 88,708 |
| Resolve a lit surface | Rolldown | 177,279 | 43,621 | 51,180 |
| Data struct | esbuild | 60,932 | 15,722 | 18,208 |
| Data struct | Rolldown | 58,347 | 14,659 | 17,041 |
| All exports | esbuild | 342,541 | 80,963 | 97,237 |
| All exports | Rolldown | 337,975 | 77,928 | 93,823 |

The unminified TypeGPU dist contains 194 JavaScript files totaling **925,764 bytes raw**, **210,533 Brotli** and **244,107 gzip**. This sums individual files including the CLI, excluding declarations, maps and non-JS assets. It measures the package before bundling. Compressing each file separately limits dictionary sharing.

All three bundle runs gave identical sizes. Browser ESM uses production defines, tree shaking, the workspace's esbuild and tsdown's Rolldown, and the respective TypeGPU plugins. The harness aliases imports to built TypeGPU and tinyest files as in the tree-shaking tests. Each bundle is imported in a separate process to verify its exports. Both resolve bundles must produce the same WGSL. Compression uses Node's default Brotli quality 11 and gzip level 9. Compare each entry with the same bundler across revisions. The small shader showed a much larger gap between bundlers than the other entries.

## Shader generation

| Workload | Runtime | Median ms | p10 ms | p90 ms | Resolves/s | Spread |
|---|---|---:|---:|---:|---:|---:|
| Particles | Node | 0.281 | 0.259 | 0.412 | 2,919 | 10.4% |
| Particles | Bun | 0.366 | 0.323 | 0.549 | 2,185 | 6.6% |
| Procedural | Node | 10.966 | 9.951 | 12.512 | 89.0 | 4.7% |
| Procedural | Bun | 14.904 | 13.420 | 16.545 | 66.7 | 3.5% |

- **Particles** resolves a hand-written simulation, billboard vertex shader and textured lighting fragment shader in one call. The module has 13 functions and emits 4,061 WGSL bytes. It exercises loops, unrolling, structs, swizzles, matrix math, slots, uniform and storage buffers, a texture and a sampler. Each process warms up for 1,000 calls and measures 3,000. The separate baseline check of this WGSL with Dawn's null backend returned no compilation messages.
- **Procedural** uses the target checkout's `apps/resolution-time/procedural.ts` through the definition of `main`. It substitutes a fixed full binary tree of depth 7, resetting the seed to 117,440,512 on each call. There are 255 functions and 118,928 WGSL bytes. Each process warms up for 100 calls and measures 250. This isolates a single large program from the app's variable-depth sweep. Check the generator for changes when comparing branches.
- Both runtimes execute the same unminified production ESM built with esbuild and unplugin-typegpu. Timings cover one synchronous resolve including a fresh strict namespace, plus the small seed reset for the procedural case. They exclude plugin transformation, module initialization, GPU compilation and rendering. The harness checks output length on every sample and compares SHA-256 across processes and engines for each workload. Compare the function counts, lengths and hashes across revisions to spot changes in generated code.
- Three fresh processes per runtime and workload run sequentially. Quantiles interpolate pooled single-call times. Throughput divides total calls by total measured seconds, including GC pauses. Spread is the range of the three run medians divided by their median. The JSON includes each timing. Background load, JIT and GC affect wall time. Recheck changes near the observed spread on a quiet machine.

### Node memory

| Workload | Allocated bytes/resolve | Sampled peak heap bytes | Peak above start in bytes |
|---|---:|---:|---:|
| Particles | 1,346,991 | 44,961,016 | 33,080,440 |
| Procedural | 28,485,078 | 118,170,480 | 107,064,624 |

These are medians of the three runs. After timing, each Node process forces GC once and resolves 50 more times. Allocation estimates divide the change in V8's cumulative `total_allocated_bytes` by 50 and include measurement overhead. Older Node versions without this counter report null. Peak heap is the largest `heapUsed` sampled between calls, so it can miss intra-call peaks and depends on GC scheduling. Neither measure estimates retained memory. Bun memory is omitted.
