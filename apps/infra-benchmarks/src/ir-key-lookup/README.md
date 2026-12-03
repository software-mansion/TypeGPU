# IR key lookup

Compares reading a schema's IR node under the `'~wgsir'` string key against a symbol key.

```sh
pnpm run ir-key-lookup
# fewer rounds, one runtime
ROUNDS=2 RUNTIMES=node pnpm run ir-key-lookup
```

`build.ts` bundles `entry.ts` three times: as-is (`str`), with the key swapped for a symbol (`sym`, which esbuild declares with `var`), and the same with the symbol declared as `const` (`symconst`, like Rolldown outputs it). Every variant calls `wgsir.nodeOf` on the data type of every snippet created during resolution.

- `benchResolve`: `tgpu.resolve` of the procedural shader from `apps/resolution-time` at depth 5
- `benchTrace`: replays the data types of every snippet from one resolve through `nodeOf`
- `benchMono`: `nodeOf` on the same vector and struct schema in a tight loop
- `benchCold`: creating structs and reading their node for the first time
