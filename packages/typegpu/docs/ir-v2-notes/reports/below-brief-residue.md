# Task `ir-v2-below-residue`: what the bundle carries and cannot use

Read `<scratch>/below/COMMON.md`
first: goal, rules, checks, tools, report. Branch: `ir-v2-below-residue`. Your folder: `<below>/residue/`.

Work from the bundle backwards, not from the source forwards. Take the minified and the unminified typical-app bundle
(`node <bench>/appsize.mjs "$PWD" --label residue-base`, then `<bench>/../bundles/residue-base/`) and the resolve
bundle, and account for what is in them. The app's source is in `<bench>/appsize.mjs`: three `'use gpu'` entry
functions, one struct constructor call, a texture sample, `std.mix`, `std.sin`, `std.length`, uniform and mutable
buffers, a bind group, two pipelines. No WGSL strings, no `console.log`, no `tgpu.unroll`, no slots, no comptime.

Known leads, unverified, find more:

- Calls kept only for possible side effects. Example seen in an experiment: `stringifyNode(initNode);` survives as a
  bare statement once its result is unused. Functions that are pure should be declared so the bundlers know
  (`/* @__NO_SIDE_EFFECTS__ */` on the declaration works in Rolldown and esbuild; check that `tsc` keeps the comment in
  `dist`), and module-level constants should be built by expressions marked `/* @__PURE__ */`.
- Whole features the app cannot reach but ships: list every module and every function over 300 B in the app bundle
  and say for each who keeps it alive (follow the references in the unminified bundle). Candidates: the raw WGSL
  reader (`rawSource`, `tgsl/gen/raw`, `tokenize`, `externals.resolveRaw`; the last round removed one of its roots,
  find the remaining ones and say what each would take), `console.log` support (`tgsl/consoleLog/*`), unrolling,
  `switch`, half-float conversion (`data/halfBits`), `std/reflection.publicSchema`, `std/bitcast` tables,
  `nameUtils.createBuiltins` and `bannedTokens` (two word lists; do std functions and the printer's tables already
  hold the same names?), the linker, the JavaScript target, template literals.
  Where a feature is reached only through a method of a class or a property of the default `tgpu` object, a bundler
  cannot drop it. Where the reference could be a registration that only the feature's own entry point performs,
  without changing any public API or import path, do that. Where it would need an API change, do not build it: put it
  in "For the maintainer to decide" with the measured saving.
- Classes whose methods are large and called from one place (`ResolutionCtxImpl` 6.4 kB, `Generator` 6.2 kB,
  `AutoStruct` 2.9 kB, `LogGeneratorImpl` 2.3 kB unminified): property names are not minified and unused methods are
  not dropped. Measure what turning methods into module functions gives before doing it widely.
- Data that is spelled twice in the bundle: name tables, kind tables, attribute and builtin lists, operator tables.
- Development-only code that still reaches production because its guard is not a plain `DEV &&` / `if (DEV)` the
  bundler can fold (a guard inside a helper, a table read under `DEV` but built unconditionally).

Deliver the accounting itself too: a table in the report of the app bundle by feature (minified bytes and attributed
brotli), with "used by this app: yes / no / partly", so the maintainer can see what a typical app pays for and does
not use.
