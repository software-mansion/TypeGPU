# Task `ir-v2-small-messages`: diagnostics that a production bundle does not carry

Common rules: `<scratch>/rebase/small/COMMON.md`. Read them first, with these corrections: your base is the new branch
`ir-v2-small` (rebased on `main` `70edd1efe`, with three size tasks already in), not `ffe1a478d`. There is no `GATE:`
commit to wait for. Base numbers, brotli: resolve 58,722 (Rolldown) and 89,839 (esbuild), data 8,834 and 11,038; the suite
has 5,406 passing tests in 415 files. `main`: resolve 43,333 and 73,957. Branch `ir-v2-small-messages`. Report folder
`<scratch>/rebase/small/messages/`.

## What was measured

Message text (string and template literal parts of 16 characters or more that contain a space) is 20.7 kB of the
206.5 kB minified Rolldown resolve bundle, in 428 pieces. Replacing each by `""` takes the bundle from 58,722 to 53,158 B
brotli: **5.6 kB brotli is prose** (`<scratch>/rebase/tools/strings.mjs` is the script, it needs the path of
`typescript.js` and a bundle). `main` has the same share: 5.2 kB of its 43.3 kB. On top of the text there is the code that
only exists to build it (describing a node, spelling a type for a message, collecting candidates for an overload error).

The library already has the idiom: `DEV` in `packages/typegpu/src/shared/env.ts` ("so that our library can omit doing
unnecessary work once it's out in the wild"), used 50 times for warnings and checks. A user's bundler replaces
`process.env.NODE_ENV` and drops the dead branch. The benchmark bundles are production bundles.

## The task

Make a production bundle carry no diagnostic prose, without changing one error in development or in tests
(`DEV` is true under vitest, so the whole suite keeps asserting the full messages).

**This is an option for the maintainers, not a decision.** It changes what a user sees when a shader fails to generate
in production: a short error with a code, and the full message in development. React, Lit and MobX do this. Keep it
separable: everything this task does must be removable by reverting its commits, and the report must say exactly what a
production user loses.

Find the cheapest mechanism that keeps the source readable. Candidates, measure before choosing:

1. **At the library's build** (tsdown, `packages/typegpu/tsdown.config.ts`): a transform that rewrites the message
   argument of every `throw new SomeError(<message>)` and of the internal `invariant`-style helpers to
   `DEV ? <message> : <code>`, and writes the table of codes to a file (for a docs page, and so that codes stay stable
   between releases). No source file changes. The user's bundler then drops the text and every function that was only
   called to build it. Check that the built-package tests (`pnpm run test:built-unit-and-attest`, which run against
   `dist` with `DEV` true) still see the full messages, and that the published `dist` stays one build for both modes.
2. **In the source**: one helper per error class, or a tagged template, that is dropped in production. More churn, and
   other tasks are editing the same files right now (`tgsl/gen/*`, `core/texture/*`, `data/*`), so avoid touching many
   source files if the build transform can do it.

Then, as a **second, separate commit series** (each measured), look at checks whose only possible outcome is a throw and
which cannot change the generated text when they pass: validation of arguments that the type rules repeat, the check
that a raw header agrees with the shell, range checks on constants, entry IO validation. `main` already puts some checks
behind `DEV`. For each group say what a production user gets instead when the check would have failed (a WebGPU
validation error, wrong output, a later crash) and gate only those where the answer is a WebGPU validation error or a
later throw. **Never gate a check whose failure would otherwise produce a wrong shader that compiles.** If in doubt,
leave it and list it.

Errors that are control flow stay as they are: anything that is caught and acted on (`MissingSlotValueError` and the
like, probing, overload search, the linker's retries, `ResolutionError` wrapping).

## What must hold, in addition to the common rules

- Development and test behaviour is unchanged: the suite passes untouched, both source and built.
- **Production output is identical.** Build the benchmark workloads and the lit-surface bundle in production mode and
  compare the generated shader text with the base, and run the corpus capture once with the library in production mode
  (`NODE_ENV=production` for the library code, however vitest allows it: tests that expect a throw will fail and that
  is fine, the capture continues) and diff every shader that was captured against the development capture.
- A production error still has: the error class, a stable code, and a pointer to how to see the full message. The
  resolution trace that `ResolutionError` adds (which function, which item) is prose too: measure it separately and say
  what you did with it.
- The same transform applied to `main` would shrink `main` by about as much. Measure that on a checkout of
  `origin/main` (`<scratch>/rebase/main` is one, with dependencies installed, do not commit there) and report it,
  so that nobody reads this saving as the IR's.

Files you own: `packages/typegpu/tsdown.config.ts`, a new build plugin beside it, `shared/env.ts`, `errors.ts`. Anything
else is another task's: `SHARED:` commits, small.
