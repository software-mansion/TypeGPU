# Task `ir-v2-lean-raw`: the raw WGSL reader

Read `<scratch>/rebase/lean/COMMON.md` first. It holds the goal, the numbers, what you may and may not do, the checks and the report format.
Branch `ir-v2-lean-raw` from `ir-v2-small` (`023dc4115`). Report folder `<scratch>/rebase/lean/raw/`. Source paths below start at
`packages/typegpu/src/`. Row names are those of the two cost reports; each has a patch of the same name that shows the
lines.

## Your files

`core/resolve/{rawSource,externals,tgpuResolve}.ts`, `tgsl/gen/raw.ts`, `wgsir/{tokenize,typeNames}.ts`,
`core/rawCodeSnippet/*`, `minify.ts`, the string-implementation path of `core/function/fnCore.ts` (the rest of that
file belongs to `ir-v2-lean-entry`: keep your edits there small and in their own commits).

`main` replaces external names in WGSL text with a regular expression and reads the function header from the result:
6,424 B minified with the minifier. Here a scope-tracking token scanner turns the text into a raw node with holes:
12,923 B, and 8,227 B with its behaviours removed. Every app pays for it, including apps with no WGSL string in them,
because `tgpu.fn` accepts a string at run time.

## Known cases

1. **Apps without WGSL strings should not ship the reader.** This is the largest single item (about 8.5 kB minified in
   the app). A bundler cannot remove a branch on `typeof implementation === 'string'`. Look for a structure where it
   can, without changing the public API: the reader reached only through something a string user necessarily imports or
   calls. Candidates to evaluate, with what each costs a user: (a) the tagged-template and string overloads live on a
   path that pulls the reader in, the `'use gpu'` path does not (check what `unplugin-typegpu` emits for each: if the
   plugin rewrites `'use gpu'` implementations into a call that never sees a string, the string branch can sit behind
   an import only the un-transformed path uses); (b) the reader registers itself from the modules that define
   string-taking APIs (`tgpu.resolve` with a template, `rawCodeSnippet`, `tgpu.declare`). If no structure works without
   an API or plugin change, say exactly why and price the two smallest changes that would. Do not change the public API
   in this task.
2. **One scanner.** `rawFragment`, `functionTokens`, `directiveEnd`, `aliases`, `readSignature` and the minifier all
   walk tokens. The rows "Header snippet expansion" (732 B), "Leading raw directives" (1,008 B), "Signature struct
   binding" (668 B), "Pasted snippet scope" (424 B), "Local and parameter shadowing" (565 B), "Module declarations and
   getters" (321 B) are each a separate piece of scope logic over the same token stream. One pass that yields tokens
   with their scope facts, and consumers that read facts, should be less than six walks. The earlier attempt is in
   `packages/typegpu/docs/ir-v2-notes/reports/small-raw.md`: read what it did and did not try.
3. **Structural raw signatures** (1,251 B minified, 392 B brotli, the most expensive row of the back end). It parses
   the types written in a WGSL header and compares them with the declared schema, struct identity included. It only
   rejects. A header that disagrees with the shell produces WGSL in which the call sites pass the declared types to a
   function declared with other types, which the browser rejects, except where the written type is an alias-compatible
   spelling. Establish which mismatches WGSL catches. Those go behind `DEV`. Those it would not catch stay.
4. **Three type-name tables**: the raw type reader, the diagnostic formatter and the printer (ceiling about 250 B).
   `wgsir/typeNames.ts` is yours; the printer belongs to `ir-v2-lean-print` and the formatter to `ir-v2-lean-types`.
   Offer the shared table in a `SHARED:` commit.
5. **Raw statement and comment boundaries** (344 B), **external path hints** (201 B): look for the cheaper form.
