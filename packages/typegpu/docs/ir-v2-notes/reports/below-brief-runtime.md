# Task `ir-v2-below-runtime`: what a typical app carries from the runtime and cannot use

Read `<scratch>/below/COMMON.md`
first: goal, rules, checks, tools, report. Three things in it are out of date:

- Your start is `ir-v2-small` at `24c8c0c91`: app 265,897 minified / 72,274 brotli, resolve 147,284 / 44,793. `main`
  is 277,201 / 66,688 and 176,221 / 43,333. The app is under `main` minified and 5.6 kB over in brotli.
- The corpus baseline for the byte-identical check is `<below>/base2`.
- Production-mode known failures: `<below>/m3-prod-failures.txt` (320 tests). No other test may fail in that mode
  unless it expects an error or warning you moved behind `DEV`.

Branch: `ir-v2-below-runtime`. Your folder: `<below>/runtime/`.

A first task accounted for the whole app bundle by feature, with source maps, and took 17.6 kB minified / 4.1 kB
brotli out. Read its report before anything else: `packages/typegpu/docs/ir-v2-notes/reports/below-residue.md`
(method, the per-feature table with "used by this app: yes / no / partly", what keeps each feature alive, what was
tried, the probes under "For the maintainer to decide"). Its scripts are in `<below>/residue/` (`modules.cjs`,
`inventory.cjs`, `features.cjs`); reuse them.

The same author is now doing a second round on the shader generator (error-text-only code, the walk, type rules, the
printer, the resolution context). **You take the runtime**: everything outside shader generation that a typical app
ships. Do not edit `src/tgsl/**`, `src/wgsir/**`, `src/resolutionCtx.ts`, `src/core/resolve/**`, `src/core/function/**`
or `src/std/**`; a change you need there goes into its own commit whose message starts with `SHARED:`.

After the first round, the app still carries these, by that report's table (minified / brotli):

| Group | Used by the app | Bytes |
| --- | --- | ---: |
| Console and log reflection | no | 6,473 / 2,185 |
| Texture uploads, clears and mipmaps | no | 6,027 / 1,911 |
| Matrices | no | 5,562 / 1,038 |
| Queries, timing and immediates | no | 4,606 / 1,081 |
| Automatic IO | no | 2,947 / 719 |
| Half precision arithmetic | no | 709 / 320 |
| Root, pipelines and passes | partly | 32,400 / 7,548 |
| Buffer codecs and patches | partly | 20,629 / 4,513 |
| Data schemas and vectors | partly | 19,533 / 4,036 |
| Textures and samplers | partly | 12,835 / 2,764 |
| Buffers and bind groups | partly | 12,336 / 2,797 |
| Layouts and vertex formats | partly | 5,356 / 1,370 |
| Errors, logging and shared utilities | partly | 6,782 / 1,768 |

What to look for:

1. **A feature kept alive by a table or a class, where its own factory could carry it.** Example to check: the app
   uses no matrices, yet the matrix classes ship, probably because readers, writers or constructors keyed by type name
   reference them. If the code a schema needs travels with the schema (so `d.mat4x4f` brings its reader and writer and
   nothing else does), an app without matrices drops them. The same question for vertex formats, packed formats, loose
   data, `d.unstruct`, atomics, texture formats, storage textures, the `compiledIO` generator next to the plain readers
   and writers (does the app need both?), and each data type's reader, writer, patch and partial writer.
2. **Methods of always-present classes that pull in a feature**: texture upload, clear and mipmap generation (their
   WGSL and pipelines) on the texture class, queries and performance callbacks on pipelines, indirect and indexed draw
   paths, `console.log` draining in the draw state, raw-encoder passes. No public API or import path may change and
   existing calls must keep working. What is allowed: moving the body behind something the bundler can drop when the
   method is never referenced is not possible for methods, so look instead for (a) the heavy part being shared with
   something the app already ships, (b) the heavy part being smaller (WGSL written once instead of per format, one
   pipeline cache instead of three), (c) eager module-level work that can become lazy and pure.
3. **The same job done twice**: byte layout (`sizeOf`, `alignmentOf`, offsets) against `wgsir/layout.ts`, schema
   validation against write-time validation, bind group layout derivation against the resolved module's bindings,
   usage-flag bookkeeping repeated per resource kind.
4. **Development-only work that reaches production** because its guard cannot be folded.

Everything that would need an API decision goes into "For the maintainer to decide" with its measured saving, as the
first report did. Do not build it.

Check behaviour, not only the shader corpus: runtime changes are not covered by it. For every function you rewrite,
compare old and new on generated inputs (the first report did this for the log decoder with 13,000 cases and for the
writers with 122 bodies; do the same) and say so in the report.

End your final message with the branch name, its head commit, and the app and resolve sizes.
