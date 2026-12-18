# The tree-shake suite on the merged head

`apps/treeshake-test` bundles 358 one-import cases and reports the minified size of each. It is the measure the repository itself uses. I ran it on `main` (`70edd1efe`) and on the merged head (`0d3ad34b4`), with tsdown and with webpack, as the suite configures them. Esbuild is switched off in the suite.

The suite does not set `process.env.NODE_ENV` for tsdown. Webpack sets it by default. So the tsdown column counts development-only code, and such a bundle would throw in a browser, because `process` does not exist there. A third run uses Rolldown directly on the same cases with the flag set to `"production"`, and also records brotli.

## Counts

| Run | Smaller | Equal | Larger | Sum on `main` | Sum on the branch | Change |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| tsdown as configured, minified | 307 | 18 | 33 | 12,554,755 | 7,006,642 | -44.2% |
| webpack as configured, minified | 312 | 18 | 28 | 12,373,969 | 6,142,075 | -50.4% |
| Rolldown with the production flag, minified | 315 | 18 | 25 | 12,250,493 | 5,619,406 | -54.1% |
| Rolldown with the production flag, brotli | 312 | 18 | 28 | 3,238,700 | 1,608,921 | -50.3% |

## The cases that matter most

Minified bytes, `main` then branch.

| Case | tsdown as configured | webpack as configured | Rolldown, production flag | Brotli, production flag |
| --- | ---: | ---: | ---: | ---: |
| `tgpu_resolve` | 173,559 → 150,346 | 173,607 → 127,745 | 171,592 → 123,418 | 42,129 → 37,873 |
| `tgpu_init` | 273,483 → 275,234 | 268,536 → 230,370 | 268,199 → 228,023 | 64,310 → 64,287 |
| `STATIC_d` | 77,089 → 63,106 | 78,778 → 59,404 | 76,164 → 57,942 | 19,207 → 16,180 |
| `STATIC_std` | 118,868 → 106,387 | 117,102 → 97,897 | 117,861 → 95,228 | 25,845 → 27,055 |
| `STATIC_tgpu` | 286,718 → 307,688 | 282,497 → 263,255 | 281,235 → 258,945 | 67,255 → 72,325 |
| `STATIC_allImports` | 340,039 → 356,883 | 335,305 → 311,723 | 334,528 → 307,914 | 77,059 → 84,501 |
| `d_struct` | 25,455 → 7,054 | 26,353 → 6,609 | 24,679 → 5,966 | 7,787 → 2,283 |
| `d_vec3f` | 49,810 → 19,295 | 46,681 → 22,431 | 48,890 → 18,451 | 12,083 → 4,841 |
| `std_add` | 40,027 → 13,532 | 37,131 → 12,644 | 39,109 → 12,915 | 10,153 → 3,418 |
| `std_mix` | 39,612 → 28,441 | 44,665 → 23,972 | 38,695 → 16,952 | 9,981 → 4,726 |
| `tgpu_fn` | 49,433 → 74,326 | 42,194 → 64,035 | 48,526 → 62,761 | 13,514 → 19,632 |
| `tgpu_vertexFn` | 48,810 → 86,631 | 51,576 → 73,304 | 47,904 → 71,999 | 13,723 → 22,618 |
| `tgpu_unroll` | 2,482 → 53,539 | 2,112 → 44,606 | 2,482 → 42,931 | 907 → 13,313 |
| `STATIC_common` | 61,374 → 98,106 | 64,364 → 84,197 | 60,463 → 82,648 | 17,751 → 26,121 |
| `std_typeOf` | 23,993 → 41,554 | 21,050 → 30,302 | 23,083 → 29,648 | 7,029 → 8,653 |

## Every case that is larger with the production flag

| Case | `main` | Branch | Difference | Brotli on `main` | Brotli on the branch |
| --- | ---: | ---: | ---: | ---: | ---: |
| `tgpu_unroll` | 2,482 | 42,931 | +40,449 | 907 | 13,313 |
| `tgpu_computeFn` | 47,340 | 71,798 | +24,458 | 13,511 | 22,593 |
| `tgpu_fragmentFn` | 47,919 | 72,105 | +24,186 | 13,763 | 22,676 |
| `tgpu_vertexFn` | 47,904 | 71,999 | +24,095 | 13,723 | 22,618 |
| `common_fullScreenTriangle` | 52,091 | 74,494 | +22,403 | 14,810 | 23,276 |
| `STATIC_common` | 60,463 | 82,648 | +22,185 | 17,751 | 26,121 |
| `tgpu_fn` | 48,526 | 62,761 | +14,235 | 13,514 | 19,632 |
| `std_typeOf` | 23,083 | 29,648 | +6,565 | 7,029 | 8,653 |
| `d_unstruct` | 2,790 | 3,694 | +904 | 1,008 | 1,315 |
| `d_ptrWorkgroup` | 941 | 1,374 | +433 | 312 | 497 |
| `d_ptrUniform` | 933 | 1,366 | +433 | 309 | 494 |
| `d_ptrStorage` | 937 | 1,370 | +433 | 312 | 494 |
| `d_ptrPrivate` | 939 | 1,372 | +433 | 310 | 493 |
| `d_ptrHandle` | 932 | 1,365 | +433 | 309 | 494 |
| `d_ptrFn` | 940 | 1,373 | +433 | 308 | 493 |
| `d_atomic` | 860 | 1,256 | +396 | 273 | 442 |
| `d_textureStorage3d` | 1,118 | 1,495 | +377 | 390 | 556 |
| `d_textureStorage2d` | 1,118 | 1,495 | +377 | 390 | 553 |
| `d_textureStorage1d` | 1,118 | 1,495 | +377 | 390 | 553 |
| `d_textureStorage2dArray` | 1,136 | 1,501 | +365 | 396 | 556 |
| `d_buffer` | 1,073 | 1,105 | +32 | 365 | 385 |
| `d_textureExternal` | 954 | 967 | +13 | 320 | 351 |
| `d_sampler` | 823 | 836 | +13 | 259 | 271 |
| `d_comparisonSampler` | 834 | 847 | +13 | 263 | 274 |
| `d_Void` | 815 | 828 | +13 | 257 | 252 |

Larger in brotli only, with the production flag: `STATIC_allImports` (77,059 → 84,501), `STATIC_std` (25,845 → 27,055), `STATIC_tgpu` (67,255 → 72,325), `tgpu_initFromDevice` (64,073 → 64,103).

Two groups explain the list.

**A shell imported alone.** `tgpu.fn`, the three entry shells, `common.fullScreenTriangle` (a vertex shell), `tgpu.unroll` and `std.typeOf` import the part of the generator that turns them into WGSL. On `main` the generator is one module that `tgpu.resolve` brings, so a shell alone is small and every resolve carries all of it. Here a feature brings its own generator, so a program carries only the generators of the features it uses. A shell without anything that resolves it cannot produce a shader. Together with `tgpu.resolve` or a root, every one of them is smaller than on `main`:

| Imports | `main` | Branch |
| --- | ---: | ---: |
| `tgpu.resolve` | 171,583 | 123,414 |
| `tgpu.fn`, `tgpu.resolve` | 171,585 | 134,128 |
| `tgpu.vertexFn`, `tgpu.fragmentFn`, `tgpu.resolve` | 173,602 | 136,362 |
| `tgpu.fn`, `tgpu.unroll`, `tgpu.resolve` | 171,588 | 136,172 |
| `tgpu.fn`, `std.typeOf`, `tgpu.resolve` | 172,034 | 143,648 |
| `tgpu.init` | 268,190 | 228,019 |
| `tgpu.init`, `common.fullScreenTriangle` | 269,669 | 228,809 |

Rolldown, production flag, minified. Routing the shells through the resolution context would make the alone cases small again. It would also put the entry and unroll generators into every resolve, and the resolve entry is only 486 B under `main` in brotli. I left the imports where they are.

**A data type alone.** A schema carries the node it prints as, so `d.ptrFn`, `d.atomic`, the storage textures and `d.unstruct` alone are 13 to 904 B larger. The types that used to pull the resolver are far smaller (`d.struct` 24,679 → 5,966).

Webpack has three more: `d.isBuiltin` (1,032 → 14,642) and the two `std.bufferView` cases (36,389 → 37,937). Webpack drops everything around `isBuiltin` on `main`. Here the attributes module registers the node of a decorated schema with a call at the top of the module, and webpack keeps what that call reaches. The same pattern is at the top of the struct, array, disarray, unstruct, atomic and vertex format modules. Rolldown keeps less in the same case (33,051 → 15,170). I did not change it.

## What the build step that spells out `DEV` costs in the suite

`inlineDev` replaces each read of `DEV` with the expression, so that esbuild can fold it. Without the production flag nothing folds, and the expression stays at every site. The suite's tsdown column, minified:

| Case | `main` | Branch without the step | Branch with the step |
| --- | ---: | ---: | ---: |
| `STATIC_allImports` | 340,039 | 342,065 | 356,883 |
| `STATIC_tgpu` | 286,718 | 293,003 | 307,688 |
| `tgpu_init` | 273,483 | 260,957 | 275,234 |
| `tgpu_resolve` | 173,559 | 142,242 | 150,346 |
| `tgpu_fn` | 49,433 | 71,792 | 74,326 |
| `std_bufferView` | 43,232 | 42,325 | 44,262 |

Without the step the tsdown column has 311 smaller, 18 equal and 29 larger cases. With the flag set the step costs nothing in Rolldown and saves 8,342 minified and 2,496 brotli bytes of the typical app in esbuild.

## With the optional message pass

The pass on `ir-v2-small-prodmsg` empties error messages in production. Rolldown, production flag, minified / brotli:

| Case | `main` | Branch | Branch with the pass |
| --- | ---: | ---: | ---: |
| `STATIC_allImports` | 334,528 / 77,059 | 307,914 / 84,501 | 282,948 / 77,445 |
| `STATIC_tgpu` | 281,235 / 67,255 | 258,945 / 72,325 | 239,222 / 66,575 |
| `STATIC_std` | 117,861 / 25,845 | 95,228 / 27,055 | 86,510 / 24,568 |
| `STATIC_d` | 76,164 / 19,207 | 57,942 / 16,180 | 53,697 / 14,858 |
| `tgpu_resolve` | 171,592 / 42,129 | 123,418 / 37,873 | 113,295 / 34,668 |
| `tgpu_init` | 268,199 / 64,310 | 228,023 / 64,287 | 212,653 / 59,737 |

`main` was not given the pass in this table. On the typical app the same pass moves `main` from 66,688 to 58,958 brotli.
