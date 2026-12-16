# TypeGPU IR review, round six

Branch `typegpu-ir-scaffold` at e0513182d (`OUT/latest`, source identical to the worktree's `packages/typegpu/src`) against main at merge-base a2754f0c8 (`OUT/main`). Criterion: for every input main accepts and whose output passes Naga 30.0.1, the branch emits byte-identical WGSL (fresh namespace, default target). Read-only; nothing in the repository was modified.

## Totals

| Suite | Cases | Main valid (emitted + Naga) | Diffs among main-valid | Violations |
|---|---:|---:|---:|---:|
| rawgen ×4 seeds (913651, 512939, 260041, 681047), from `raw.log` | 10,400 | 6,658 | 0 | 0 |
| extended, from `series.log` | 1,800 | 1,722 | 150 | 0 (all whitespace-only, re-checked) |
| ordinary, from `series.log` | 300 | 300 | 0 | 0 |
| boundary, from `series.log` | 18 | 18 | 6 | **6 (semantic, high)** |
| templ6a–d (new, templates + declares + directives) | 3,200 | 1,101 | 18 | **18 (12 semantic, 6 non-semantic)** |
| templmin6 (minimal repros for the above) | 10 | 8 | 6 | 6 |
| Round-5 repros (minimal5, collision, comments, more5, trial, extras5, lowmini) | 192 keys | — | — | 0 regressions; see per-finding lines |

The branch never threw and was never Naga-invalid where main was valid, in any suite. Of 3,200 template inputs, 2,725 are `tgpu.resolve({ externals, template })` and 475 are plain `tgpu.resolve([roots])` with declares. Main-valid: 1,002 template inputs and 99 root inputs. Main-invalid inputs (2,099) are almost all a template's leading directive placed after the external declarations main emits (Naga: "expected global declaration, but found a global directive"). The branch fixes those by hoisting.

Every name-ordering case the moduleRoots change targets matched main byte for byte. That covers name hints shared by constants, functions and structs (`size`, `count`, `value`, `y`), `size_1`/`count_1`/`y_1`/`value_2` parameters, declares with and without `$uses`, chained declares, declares reached only through functions, and shuffled external key order. All 18 template differences come from directive hoisting.

## High · violations of the criterion

### A. A template's leading directive that main comments out is hoisted and activated (12 generated cases + 2 minimal)

Cases: templ6a t198; templ6b t0, t429, t490; templ6c t43, t347, t627; templ6d t282, t550, t611, t707, t899. Minimal: templmin6 `A_diag`, `A_enable`.

```ts
const A = tgpu.const(d.u32, 1).$name('size')
tgpu.resolve({ externals: { A, D: declare('// shader') },
  template: 'diagnostic(off,derivative_uniformity);\nfn fun()->u32{return A;} D' })
```

Main: `const size: u32 = 1u;\n\n// shaderdiagnostic(off,derivative_uniformity);\nfn fun()->u32{return size;} `
Branch: `diagnostic(off,derivative_uniformity);\n\nconst size: u32 = 1u;\n\n// shader\nfn fun()->u32{return size;} `

Main appends the template right after a comment-only declaration that ends in a line comment. The comment swallows the template's first line, so the directive disappears and Naga accepts the module. The branch's template guard ([flattenWgsl.ts:1527](<repo>/packages/typegpu/src/wgsir/flattenWgsl.ts:1527)) sees a declaration with tokens before the template and hoists the directive. The output differs in meaning, not just text: `diagnostic(off, derivative_uniformity)` / `diagnostic(warning, …)` is active on the branch but not on main, and `enable f16;` (A_enable) is active on the branch only. Main is arguably the buggy side here, but the criterion counts it. To match main, skip hoisting the template when the text before it ends inside an unterminated line comment. Equivalently, only hoist what main would actually leave live. With a block comment (`/* shader */`, `A_block`) or no preceding declaration (`A_nodecl`), main is invalid or identical, so those don't count.

### B. Boundary: an entry parameter that shares its name with a constant external is dropped (6, from the interrupted run)

boundary key0, key1, key3, key4, key5, key6:

```ts
const arg = tgpu.const(d.u32, 10).$name('foo')
tgpu.computeFn({ in: { foo: builtin }, workgroupSize: [4] })('{let n=arg;}').$uses({ arg })
```

Main: `fn c(@builtin(local_invocation_index) foo: u32) {let n=foo;}`. Branch: `fn c() {let n=foo;}`. Both pass Naga, but on the branch `foo` now refers to the constant (10), not the invocation index. That changes behavior silently. The fix write-up says this comes from other owners' code and was already in review 5's capture. It still fails the criterion.

## Lower · byte differences without semantic change (still fail byte-identity)

### C. A declared directive moves above earlier comment-only declarations (5 generated + 2 minimal)

templ6a t546; templ6b t368; templ6c r323 (plain `tgpu.resolve([roots])`), t443, t633. Minimal: `B_order`, `B_order2`.

```ts
tgpu.resolve({ externals: { D: declare('// a'), E: declare('enable f16;') }, template: 'D E\nfn fun()->f16{return 1h;}' })
```

Main: `// a\n\nenable f16; \nfn fun()->f16{return 1h;}`. Branch: `enable f16;\n\n// a \nfn fun()->f16{return 1h;}`. `hoistDirectives` on a raw declaration ([flattenWgsl.ts:911](<repo>/packages/typegpu/src/wgsir/flattenWgsl.ts:911), splice at :1600) inserts at `#directives`, ahead of comment-only declarations that main keeps first. Only comment placement changes, and Naga accepts both. This also affects roots (r323), so it isn't specific to templates.

### D. Repeated `enable` from separate declares is deduplicated (1 generated + 2 minimal)

templ6b t385. Minimal: `C_dup`, `C_dup2`.

`declare('enable f16;')` twice: main emits `enable f16;\n\nenable f16; \n…`, the branch emits `enable f16; \n…`. With a trailing comment (`C_dup`), the branch leaves `  // x` behind. This is intentional dedup in [flattenWgsl.ts:1566–1578](<repo>/packages/typegpu/src/wgsir/flattenWgsl.ts:1566), and the result is equivalent, but it isn't byte-identical to main.

## Round-5 repros, retested against latest and main

Suites `minimal5` (18 keys), `collision` (5), `comments` (15), `more5` (33), `trial` (57), `extras5` (10 on main, 12 keys) and `lowmini` (52) all ran on both versions. Every emitted output on both versions passes Naga (0 failures).

1. Verified — body-only struct external no longer captures `samplePoint(2)` inside the snippet. `1` and `1b` match main.
2. Verified — template `fn fun(size_1:…)` keeps `return size+y` with `const y=size_1`. `2`, `2b` and all 5 `collision` variants match main.
3. Verified — the anonymous return struct is `Pair(item)` on the first resolve. `3` equals `3warm` equals main. `more5` `compact`/`compactAgain` differ only in the error text of an input both reject (`"item"` vs `"<unnamed>"`).
4. Verified — `// shader` before a template `enable f16;` matches main (`4`), and all 15 `comments` probes match.
5. Verified — `(p:$T)` emits `fn fn_1(p: Pair) -> Pair {return Pair(p.f);}`, same as main (no throw).
6. Verified — the snippet parameter emits `fn item(x: f32)`, same as main (no `f32: f32`).
7. Verified — `()->f32 D {…}` and `S D (K)` match main (`7`, `7b`). No `<unknown>` and no dropped constructor.
8. Verified — the 70,000-statement flat body resolves. 350,021 chars, 70,000 `x+=1;`, identical to main.
9. Verified — a marker-shaped comment resolves identically to main.
10. Verified — the lowered parent after a raw `a` emits `const x` once (`const x=1u;\nconst z: u32 = x;`) and is Naga-valid. The lowmini 2/3 flag combinations are valid too. The text differs from main only by lowered re-printing, which is opt-in and outside the criterion.
11. Verified — standalone lowering renames consistently (`const x_0: u32 = 1u;` … `return x_0;`) and is Naga-valid. `11cold` matches main.
12. Verified — `[a, y]` with the lowering target emits `const y: u32 = x;` instead of throwing `void has no representation`. `12cold` matches main.

Controls: `extras5` `partial`/`partialcall` are still an accepted-vs-rejected difference. Main throws a type mismatch on `(p,x:f32)`, while the branch now emits `fn item(p: Obj, x: f32)`, which Naga accepts. That is an improvement over round 5's `const y:Obj=1;` and is outside the criterion, since main rejects the input. The lazy/slot binding control (`more5` `lazy*`, `extras5` `lazy/slot/direct/control`) matches main.

## Generator

`templgen.py <seed> <n> <name>` (templ6a/b, 700 each) and `templgen2.py` (templ6c/d, 900 each; template-embedded directives at 4% instead of 15%). Each case builds fresh objects: 1 const, 1 fn and 1 struct with hint-colliding names, plus 1–4 declares. The declare kinds are const with `$uses` of a hinted const, plain const, fn with `$uses` of a hinted fn, comment-only (`// shader`, `/* only */`, `// a\n// b`, `/* x */ // y`), directive (`enable f16;`, `diagnostic(...); // shader`, `// lead\nenable f16;`, `requires …;`), struct, alias with `$uses` of a struct, a chained declare (`Dprev const w=y+1u`) and a transitive declare reached only through a raw function. Template mentions are shuffled, and some transitive declares appear only through calls. A `fn fun(<param>:u32)` uses a random subset of the externals, with params `size_1`, `count_1`, `y_1`, `value_2`, `size`, `p` and `x`. There are leading directives with comments and blank lines, embedded directives, and shuffled external key order. 15% of cases instead call `tgpu.resolve([roots])` with a raw fn `$uses`-ing everything plus a random subset of declares and externals as roots.

## Reproduction notes

```sh
export OUT=<this dir> REPO=<repo>
cd $OUT
bash repro6                       # round-5 suites, both versions + validate.py
python3 templgen.py 61001 700 templ6a; python3 templgen.py 73313 700 templ6b
python3 templgen2.py 88771 900 templ6c; python3 templgen2.py 99137 900 templ6d
bash runtempl templ6a templ6b templ6c templ6d   # both + validate.py + compare.py → *.diff.json
python3 classify6.py templ6a templ6b templ6c templ6d
bash both templmin6 && python3 validate.py templmin6
```

Logs: `repro6.log`, `templ6.log`, `templ6cd.log`. Outputs: `{main,latest}/<suite>.json`, Naga: `full/{main,latest}/<suite>/naga.txt`.
