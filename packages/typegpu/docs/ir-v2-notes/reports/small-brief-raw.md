# Task `ir-v2-small-raw`: the raw WGSL front end at half its size

Common rules: `<scratch>/rebase/small/COMMON.md`. Read them first. Branch `ir-v2-small-raw`. Report folder
`<scratch>/rebase/small/raw/`.

## Your part

Everything that reads WGSL a user wrote by hand: raw functions (`tgpu.fn(...)` with a template literal), `tgpu.declare`,
templates in `tgpu.resolve`, raw snippets. Rolldown minified:

| Module | `main` | `ir-v2` |
| --- | ---: | ---: |
| `core/resolve/rawSource.js` | 0 | 4,669 |
| `tgsl/gen/raw.js` | 0 | 2,870 |
| `core/resolve/externals.js` | 1,222 | 2,298 |
| `wgsir/typeNames.js` | 0 | 703 |
| `wgsir/tokenize.js` | 0 | 568 |
| `minify.js`, `templateUtils.js`, others | 1,591 | 684 |
| Sum | 2,813 | 11,792 |

**Target: this group at 6 kB or less**, about 2.5 kB brotli off the resolve entry.

`main` does this with regular expressions over shader text, in 2.8 kB, and gets it wrong: on 12,000 adversarial inputs the
old scanners threw on 2,459 and printed WGSL that Naga rejects on 5,987 (`report.html`, plan step 4;
`ir-v2-notes/reports/` has the raw front end's report, and the differential generator is in the tests). The new front end
is one tokenizer and one lexical pass with scopes. Keep that correctness: the differential cases are your test, together
with the corpus.

## Direction

- **Measure per function first.** 4.7 kB in `rawSource.js` and 2.9 kB in `gen/raw.js` for a tokenizer that is itself
  0.6 kB: find out what the rest is (scopes, header parsing, name reservation, directives, error text, the conversion of a
  header's types into type nodes).
- **A resolve that uses no raw WGSL still pays for all of it.** The lit-surface entry has no raw function. A raw function
  and a `'use gpu'` function are made by the same `tgpu.fn`, so a bundler cannot tell. Look for a structure where the raw
  path is reached only through something a raw definition brings with it, so that the cost falls on the first raw use and
  a bundle without one drops it. One candidate: the tagged-template branch of `tgpu.fn` is the only place that creates a
  raw implementation, and the object it creates carries the reader (a method on the implementation object, in a module
  only that branch imports). Find out what both bundlers actually do with such a structure before building on it: a
  branch inside one function does not tree-shake, a separate export does. If the public API makes this impossible, say
  exactly why and what the smallest API change would be. Do not change the API.
- **The header reader builds buffer types through `wgsir/layout.ts`** (1.5 kB on every resolve, counted in the typing
  task's group). If your structure removes that from the default path, say so in a `SHARED:` commit.
- **`externals.js` doubled.** Find out why.
- **One reader for all four entrances** (function, declare, template, snippet), if they still differ.

Files you own: `core/resolve/rawSource.ts`, `core/resolve/externals.ts`, `tgsl/gen/raw.ts`, `wgsir/tokenize.ts`,
`wgsir/typeNames.ts`, `wgsir/rawTokens.ts`, `minify.ts`, `core/function/templateUtils.ts`, `core/function/rawFnParts.ts`,
`core/rawCodeSnippet/*`, `core/declare/*`. The parser (`wgsir/parse*`) and `lowerRaw.ts` are outside the default path and
use the same tokenizer: they keep working.
