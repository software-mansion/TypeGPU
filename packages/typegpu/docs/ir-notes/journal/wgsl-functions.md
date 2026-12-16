# Optional WGSL functions

## Decisions and measurements

Baseline in packages/typegpu before edits was 3,528 tests in 223 files, all green. Captured a copy of the input source tree for A/B bundling because multiple other ports are landing simultaneously. Scratch scripts and outputs live in wgslbench next to this journal directory.

The winning design is an optional ShaderTarget.lowerRaw pass at the end of generate, after group allocation. Both resolve overloads, resolveWithContext and resolveToIR see the same graph as the target. No parser import at the call site in the core. The dependency is a function, so there is no “enabled but missing parser” state. A target that omits it gets raw nodes. JS / Wasm explicitly reject these with a lowerRaw hint. GLSL can still parse on demand where preserving identity of the original binding nodes matters. Use a single target per namespace. A per-namespace weak map reuses previously emitted copies, since making fresh copies otherwise silently bypasses the namespace's declaration identity check.

Preliminary A/B, production minified ESM / Brotli (default Node zlib), bytes. Real app imports { tgpu, d } from typegpu and logs tgpu.resolve([twice]) for a string implementation of x * 2. Executed every output and inspected contributing modules, using esbuild 0.25.12 metafile and Rolldown 1.2.14 renderedLength. Prototypes used the same saved source. Only the opted-in wrapper is expected to contain a parser.

| Prototype | esbuild | Rolldown | parser files |
| --- | ---: | ---: | ---: |
| Plain baseline | 320239 / 78278 | 185161 / 46246 | 0 |
| Built-in boolean with static parser import, disabled | 344928 / 85645 | 210027 / 53466 | 5 |
| Target function hook, disabled | 320269 / 78306 | 185191 / 46222 | 0 |
| Side-effect registration, imported | 320269 / 78267 | 185193 / 46207 | 0 |
| Decorator wrapping target.flatten with lowerRaw, enabled | 344968 / 85642 | 210067 / 53469 | 5 |

- The boolean is simple but pays ~25 KB even disabled. Registration silently fails in both tools under sideEffects:false. It also introduces order-dependent global state. An async import would require changing the sync resolve API.
- A flatten-only decorator needs no core changes but leaves resolveToIR and resolveWithContext.module raw. Passing a function per resolve could work but every caller would have to know its target's needs. Supplying the function on the target makes it portable through existing resolution paths. The actual entry point is typegpu/~internal, already used for the parser and target contract.
- During concurrent work, exposing compileToJs on tgpu['~unstable'] retained all five parser files in a plain esbuild bundle. Tested named/default namespace re-export variants, identical 368181 bytes. A separate named export on the package reduced that scratch version to 320422, zero parser files. Reported to orchestrator. The JS owner moved it to unstable_compileToJs.
- Use lowerRaw for code generators with templates that can be arbitrary text. New lowerWgsl converts a complete template to declarations too. It rejects expression / identifier templates with a syntax error instead of handing raw text to a backend.
- Complete translation units can use findWgslExternals(source, candidateNames). The parser's outer scope is queried only after lexical and module lookup. Does not read external values, even getters. This is intentionally a utility, not a change to the default resolver.
- The existing fnCore checks arity and explicit shell types before IR construction. An opt-in post-pass cannot recover the original header (including an ignored return annotation on a void shell). Avoid duplicating weaker checks there. Named syntax errors from lowering retain the underlying WGSL position and cause.
- Real issues caught by the run: nested rawCodeSnippet expressions in the function visualizer were lowered before the enclosing parameters existed. All three printed correct text yet contained unresolved x. Defer those expressions to lexical lookup at each use, including local shadowing. A nested tgpu.declare expanded only its first dependency in place and appended the rest after the function, and transitive names could be lost. Carry the entire fragment and its explicit scope. Never bind a generated dependency by a potentially colliding hint.

## Bundle result

The initial baseline was saved before modifying source. Rebuilt that same snapshot with only these changes overlaid, and separately tested the concurrent source tree with and without the one runtime hook. Runs use the same local build scripts as above, including the real package exports. Brotli can move by tens of bytes as mangled names and surrounding code change.

| Isolated app | esbuild B / Brotli B | Rolldown B / Brotli B | parser files |
| --- | ---: | ---: | ---: |
| Baseline | 320239 / 78278 | 185161 / 46246 | 0 |
| New hook, plain | 320300 / 78315 | 185222 / 46243 | 0 |
| New hook, opted in | 345823 / 86034 | 210925 / 53732 | 5 |
| Concurrent tree, hook removed | 320295 / 78810 | 184901 / 46657 | 0 |
| Concurrent tree, plain | 320356 / 78917 | 184962 / 46657 | 0 |
| Concurrent tree, opted in | 345801 / 86575 | 210583 / 54114 | 5 |

An intermediate +38/+46 comparison was affected by concurrent source edits and a temporary purity probe. The final isolated and integrated A/B runs both add 61 minified bytes in each tool, including namespace handling. The integrated snapshot omits the other agent’s TEMP-IR-PURITY-COUNT probe in both arms. Both tools removed the complete parser on every final plain build. Opting in costs 25,523 / 25,703 bytes on top of that plain app.

```ts
import { tgpu, d } from 'typegpu';
import { lowerWgsl, wgslTarget, findWgslExternals } from 'typegpu/~internal';

const twice = tgpu.fn([d.f32], d.f32)('(x) { return x * 2; }');
const options = { unstable_target: { ...wgslTarget, lowerRaw: lowerWgsl } };
const module = tgpu['~unstable'].resolveToIR([twice], options);
const code = tgpu.resolve([twice], options);
const used = findWgslExternals('fn f(x: f32) -> f32 { return x * gain; }', ['x', 'gain']);
// Set { 'gain' }
```

## Corpus

- Scanned 726 TS/JS source files under apps/typegpu-docs/src/examples and packages/*/src with the TypeScript AST plus grep. Found two user-written examples, the full-screen triangle, guarded compute wrapper and 28 console serializer sites (some dynamic). No literal WGSL implementations in noise, sdf or color. Three.js uses two identifier templates, an assignment template, an empty probe and target-specific code built at runtime. These are not WGSL functions and demonstrate why arbitrary raw fragments are still needed.
- Used a temporary Vitest pre-transform to capture module graphs via node:v8 serialization (preserves shared references/cycles), before flattening, plus the source text and candidate keys passed to replaceExternalsInWgsl. Capture configs removed afterwards. The nested docs Vitest project denied /src/examples/... imports, so used the app root with the same plugins and individual-example-tests include. 75/76 passed, probability hit the 5s timeout during parallel transforms and passed separately at 30s. Corpus includes 228 docs resolutions across those runs and 1,448 package resolutions. These counts are observations during the port, including repeated uses, not counts of unique authored functions. Guarded compute and logging were still raw during capture.
- Visited each array identity once per module. Tested each function and declaration as a root, its whole module, and each template. Flattened with fresh strict state. Compared text with whitespace removed, then reparsed and reprinted both sides for differences like literal suffixes, parentheses, comments and redundant returns. Canonical matching is a round-trip test using the same parser, not independent validation or proof of semantic equivalence.

| Observations | Total | Lowered | Same ignoring spaces | Additional canonical matches |
| --- | ---: | ---: | ---: | ---: |
| Docs raw functions | 266 | 266 | 15 | 251 |
| Package test raw functions | 284 | 224 | 62 | 162 |
| Anonymous declarations | 10 | 10 | 7 | 3 |
| Templates with lowerRaw | 39 | 39 | 38 | 1 |
| Same templates as translation units with lowerWgsl | 39 | 26 | 15 | 11 |
| Whole docs modules containing raw nodes | 96 | 96 | 0 | 96 |
| Whole package modules containing raw nodes | 228 | 189 | 91 | 98 |

- Distinct by original flattened text including dependencies: 187 docs function graphs, 178 package function graphs (163 passed), 7 declarations, 36 templates. All 21 raw expressions were covered in their containing modules. Seven modules originally failed on comment-only d.Void snippets. They now lower to blank statements. Separately generated a real logging graph for f16 and vec2h/vec3h/vec4h, whose seven raw functions including helpers round-tripped canonically as a module.
- All 60 rejected function observations were malformed test fixtures (56 body-less vertex/fragment placeholders, 2 standalone binding reads as statements, 1 stray closing block comment and 1 unterminated block comment). They account for the 39 failed package modules. Four lowered function fixtures contain intentionally undefined names such as EXT, hellogetx and b. Parsing is not validation.
- Strict template failures: 10 fragments (2 bare names, 4 standalone types, 1 call, 3 matrices), 2 var declarations without a semicolon, 1 unresolved namespace method function.getWater(). All work in passthrough mode. One parseable template refers to the undefined function identity.
- Compared sets of matched keys on 630 replacement calls. Used the original boundedPropChain, adapted shorthand function headers with dummy types, wrapped body/expr/type inputs and substituted a legal identifier character for $. 269/269 docs comparisons agreed. 340/341 comparable test calls agreed. The regex also picked FLAG from a comment. 20 inputs could not be compared as WGSL before substitution (7 zero-width declaration markers, 5 non-call expression statements, 3 JS-style namespace method calls, 2 malformed comments, 2 unterminated var declarations and one arrayOf type). The regex handles contiguous obj.member but can match member after 'obj . member', declarations, parameters, comments and shadowing. WGSL has no general string literals. Matching free names is useful for tooling, but key-level filtering cannot fix a name used both freely and shadowed. Full integration would need source offsets, shell shorthand, $-chains and zero-width markers before resolving getters or binding resources.

## Targets and recommendations

- JS and Wasm both executed the mixed WGSL → TGSL → WGSL test as 7 at x=3. All three visualizer formulas match at x=1 (1, -0.90544593334198, 0). Both execute runner's fract(v/a)*a on [1,4,7], 3 as [1, 1.0000001192092896, 0.9999997615814209].
- Compiling the 490 lowered function observations individually with no host configuration, JS compiled 199 (179 missing buffers, 88 pointer loads, 20 textures/samplers, 4 undefined fixture references). Wasm instantiated 370 (86 atomicAdd, 20 textures/samplers, 10 missing runtime array lengths, 4 undefined references or members). These are backend limitations or missing inputs, separate from parsing.
- Tested glOptions() with tgpu.resolve, no edits to GL. The two-function scalar example produced valid-looking float functions either way. The visualizer's raw snippet is copied literally by the on-demand GL path, while lowerWgsl emits the float operands and parentheses. The multi-declaration example fails on-demand with “expected one declaration” and works with { ...glOptions().unstable_target, lowerRaw: lowerWgsl }. GLSL tested as text only. Preserved opaque raw expression holes for parseRawDecl so the Three.js path can still embed GLSL.
- Reachability and local hygiene come from the IR directly. Tests assert callee identity, pruning an unused external, scope-correct repeated injection and automatic x_1 shadow renaming. No independent minifier, dead-statement analysis or shell inference. Dynamic runtime schemas cannot recover static TypeScript signatures on their own. Inferring just numeric schemas would obscure the harder questions about struct identity, aliases, pointers, decorations and unsized arrays. Prefer generated TS bindings for typed WGSL imports.
- From scratch keep raw target-language fragments separate from complete WGSL units. Parse the latter when explicitly requested by a consumer, never just because some other import included a parser. Bind names and validate against the shell before collapsing signatures. Preserve a mapping between original and lowered declarations for backends that bind by identity. Keep source ranges for diagnostics, avoid global registration and account for namespace reuse.

## Cost and integration checks

- Node 26.15.0, replaying the captured graph after generation in memory. Median of 10 timed rounds after 3 warm-ups, 4 passes per round. lowerRaw on one of the 266 docs raw functions with its dependencies took 21.0 µs. On the 96 complete docs modules that contained raw nodes, lowerRaw took 52.7 µs per module. WGSL printing alone took 14.1 µs, lowering followed by WGSL printing took 70.9 µs. This includes copying and graph fixups. These are rough measurements under concurrent load. Avoid the pass when all the target needs is text.
- The parser utility is available from typegpu/~internal, keeping it off the tgpu namespace. The exact signature mismatch messages, including fn names, are already covered by rawFn.test.ts. The parser only parses and infers. Template round trips alone cannot establish WGSL validity.

- Final run in packages/typegpu, pnpm vitest run --project='!browser', 3,579 passed / 223 files. The 235 focused tests in six suites also passed, including 12 new integration tests and a lexical binding regression in parseWgsl.test.ts. pnpm exec tsc --noEmit -p packages/typegpu/tsconfig.json exited 0. Interim failures came from concurrent work on the console serializers and their purity tests and disappeared once the migration was in place. Formatting and lint clean for parser, target, exports and tests. After the purity owner removed the temporary counter, re-ran all 3,579 tests and tsc successfully. Oxlint passed all seven files. oxfmt flagged only a pre-existing ternary at resolutionCtx.ts:530, outside my change.
