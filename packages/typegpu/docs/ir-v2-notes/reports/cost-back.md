> Copied from the task's scratch folder. Links to patches work. Links to test logs, bundles and scripts point at files that stayed in the scratch folder.

# Cost of the WGSL back end at 749a13e1a

The 28 cuts together save **15,241 minified bytes and 4,843 Brotli bytes** in the app. That is 32% of the full 15,250-byte Brotli gap. The resolve entry saves 4,676 Brotli bytes. These are measurements of changed behavior. They exclude the other task’s walk and typing changes.

## Individual cuts

Each row starts at the untouched commit. Positive numbers are bytes saved. Negative numbers mean growth. Brotli changes around 50 B are inconclusive. The counts include output snapshots and tests of the internal IR and linker. Source paths start at `packages/typegpu/src/`. Small related rows are kept separate to show interactions in the stack. The diagnostics cut substitutes generic failures. The linkinfo cut removes fields read by linker consumers, so a single missing field can fail many tests.

| Item | Sort | Here | On main at 70edd1efe | App min Δ | App br Δ | Resolve br Δ | Lines | Failed | Patch |
|---|---|---|---|---:|---:|---:|---|---:|---|
| Structural raw signatures | stricter | Parses written types and compares IR types, including struct identity. | Compares whitespace-free generated and supplied spellings. | 1,251 | 392 | 326 | tgsl/gen/raw.ts 19–94, wgsir/typeNames.ts 32–46 | 5 | [types](cost-patches/back/types.patch) |
| Minimal parentheses | new | Protects precedence, unary tokens, raw holes and template ambiguities while omitting redundant pairs. | Wraps binary results, including comparisons and shifts. | 1,100 | 308 | 334 | wgsir/flatten/wgsl.ts 267–414, 473–562 | 344 | [parens](cost-patches/back/parens.patch) |
| Raw identifier reservation | new | Reserves literal names before allocating globals and locals, except unbound names for imported member types. | Only checks allocated names and active scopes. | 928 | 288 | 250 | wgsir/flatten/shared.ts 163–192, 244–296, core/resolve/resolveData.ts 69–96, resolutionCtx.ts 564–571 | 16 | [fixed](cost-patches/back/fixed.patch) |
| Header snippet expansion | stricter | Expands nested parameters, attributes and split block comments with the originating external scope. | Substitutes throughout the string before reading the header. | 732 | 287 | 270 | core/resolve/rawSource.ts 34–145, 183–263 | 9 | [header](cost-patches/back/header.patch) |
| Reachable resources | imitation | Filters reported bindings and immediates to the declarations surviving folding. | Often avoids resolving the pruned value in the first place. | 767 | 286 | 162 | tgsl/gen/moduleResources.ts 48–131, resolutionCtx.ts 590–602 | 10* | [reach](cost-patches/back/reach.patch) |
| Leading raw directives | new | Lifts valid enable, requires and diagnostic prefixes and retains comments when duplicate text coalesces. | Prepends configured enables and leaves raw text in place. | 1,008 | 259 | 193 | core/resolve/rawSource.ts 147–179, 263–281, resolutionCtx.ts 565–578, wgsir/flatten/shared.ts 601–632 | 29 | [directives](cost-patches/back/directives.patch) |
| Type inference in text | new | Prints inferred constructors for abstract composites and annotates only when WGSL would infer another type. | Leaves initialized locals unannotated and explicitly types globals. | 552 | 251 | 94 | wgsir/flatten/wgsl.ts 98–116, 418–450, 657–671 | 72 | [spell](cost-patches/back/spell.patch) |
| Printer diagnostics | stricter | Identifies unprintable nodes, enclosing declarations, bad names and missing binding indices. | Has no IR-to-text boundary to diagnose. | 1,001 | 245 | 309 | wgsir/flatten/wgsl.ts 93–97, 139–201, 430–481, 724–874, wgsir/flatten/shared.ts 535–560 | 5 | [diagnostics](cost-patches/back/diagnostics.patch) |
| Signature struct binding | new | Binds only the schema’s own name through arrays and pointers, then reuses that binding for constructors. | Accepts matching text but needs explicit externals to rename constructor uses. | 668 | 225 | 216 | core/resolve/rawSource.ts 112–145, 284–296, core/resolve/externals.ts 89–103 | 16 | [aliases](cost-patches/back/aliases.patch) |
| Non-generator syntax | new | Prints loops with continuing, break-if, attributed statements, aliases, overrides, constant assertions and external references. | Has no corresponding public IR printer. | 604 | 194 | -9 | wgsir/flatten/wgsl.ts 170–204, 520, 569, 787–871, wgsir/flatten/shared.ts 282–288 | 17 | [parser](cost-patches/back/parser.patch) |
| Pasted snippet scope | new | Propagates visible declarations and rebinds free tokens inside pasted snippets at each occurrence. | Pastes already resolved text. | 424 | 175 | 103 | core/resolve/externals.ts 46–49, 82–108, 143–175, core/resolve/rawSource.ts 405–414 | 5 | [nested](cost-patches/back/nested.patch) |
| Entry validation | stricter | Checks live duplicate builtins, vertex position, complete return shapes and one to three positive workgroup dimensions. | Uses the first automatic output shape and joins dimensions without equivalent checks. | 812 | 163 | -20 | tgsl/gen/entry.ts 130–171, data/autoStruct.ts 110–115, core/function/fnCore.ts 120–128 | 4 | [entry](cost-patches/back/entry.patch) |
| Contradictory directives | stricter | Rejects conflicting severities and an emitted enable after a negative extension query. | Does not cross-check the query against final shader text. | 521 | 160 | 96 | wgsir/flatten/shared.ts 471–477, 610–629, resolutionCtx.ts 608–609 | 5 | [conflicts](cost-patches/back/conflicts.patch) |
| Literal boundaries | stricter | Checks 64-bit abstract integers and f16/f32 magnitude, spells minimum i64 safely and preserves negative zero. | Checks finite numbers and minimum i32 but lacks these printer checks. | 308 | 154 | 106 | wgsir/flatten/wgsl.ts 207–260, 347–360 | 8 | [literals](cost-patches/back/literals.patch) |
| Late struct names | imitation | Revisits nested schemas to pick up names assigned after their type nodes were cached. | Reads names when resolving the schema into text. | 460 | 150 | 96 | core/resolve/resolveData.ts 29–67, resolutionCtx.ts 563–570, wgsir/flatten/shared.ts 395–398 | 8 | [late](cost-patches/back/late.patch) |
| Inferred enables | new | Infers extensions from f16 nodes, builtins, calls, blending and subgroup attributes. | Uses the supplied list or device features. | 575 | 137 | 111 | wgsir/flatten/shared.ts 143–156, 207–222, 299–321, 595–639 | 22 | [extensions](cost-patches/back/extensions.patch) |
| Local and parameter shadowing | stricter | Protects local, parameter and member declarations, including for-loop lifetimes and outer names in initializers. | Rewrites matching chains even where a local binds the name. | 565 | 119 | 172 | core/resolve/rawSource.ts 323–421, core/resolve/externals.ts 88–100 | 11 | [scope](cost-patches/back/scope.patch) |
| Stable declaration order | new | Sorts named root runs between barriers and visits stage helpers before IO structs. | Emits dependencies on demand in input order. | 412 | 118 | 48 | wgsir/flatten/shared.ts 351–366, 387–427 | 30 | [order](cost-patches/back/order.patch) |
| Slot-aware recursion and memo lookup | stricter | Checks active specializations by slot values, ignores failed candidate reads and rechecks nested completions. | Checks started functions by identity and tracks slots read during misses. | 362 | 112 | -19 | resolutionCtx.ts 115–128, 280–350 | 3 | [recursion](cost-patches/back/recursion.patch) |
| Root name priority | imitation | Allocates requested root names ahead of discovered helpers even though helpers print first. | Claims a function’s name before resolving its body. | 98 | 101 | 14 | resolutionCtx.ts 603–606, wgsir/flatten/shared.ts 504–507 | 4 | [priority](cost-patches/back/priority.patch) |
| External path hints | new | Keeps the first external or provider hint per node in the module without mutating the source object. | Names anonymous externals on the object and temporarily renames providers. | 201 | 96 | -22 | core/resolve/externals.ts 80–88, resolutionCtx.ts 402–415, 572–581, wgsir/flatten/shared.ts 395–398 | 17 | [names](cost-patches/back/names.patch) |
| Raw statement and comment boundaries | stricter | Handles explicit comment and raw-statement nodes and terminates trailing line comments before punctuation. | Splices text without a general trailing-comment check. | 344 | 76 | 76 | wgsir/flatten/wgsl.ts 487–496, 556–571, 639, 813–818, tgsl/gen/raw.ts 238–250 | 21* | [syntax](cost-patches/back/syntax.patch) |
| Linker records | new | Retains direct dependencies, inferred-only struct references and per-declaration enables. | Returns name and text for each declaration. | 331 | 70 | 99 | wgsir/flatten/shared.ts 135–140, 231–281, 527–597 | 138 | [linkinfo](cost-patches/back/linkinfo.patch) |
| Module declarations and getters | stricter | Shields forward references to raw globals, inspects descriptors and recognizes top-level GLSL declarators. | Reads template values eagerly and has no declaration pass. | 321 | 57 | 126 | core/resolve/rawSource.ts 45–48, 331–351, 383, 424–430, core/resolve/tgpuResolve.ts 191–205 | 8 | [module](cost-patches/back/module.patch) |
| Duplicate pinned groups | stricter | Rejects two used layouts pinned to the same group. | Assigns by index and allows the second layout to overwrite the first. | 311 | 36 | -8 | core/resolve/bindingTable.ts 44–72 | 2 | [pins](cost-patches/back/pins.patch) |
| Deep min and max chains | imitation | Iteratively prints a long left fold without exhausting the call stack. | Builds text during lowering without recursively printing a call tree. | 243 | 34 | 58 | wgsir/flatten/wgsl.ts 525–543 | 1 | [deep](cost-patches/back/deep.patch) |
| Discarded values | stricter | Assigns unused values to the phony target except legal bare calls. | Emits resolved expression statements directly. | 319 | -22 | 62 | wgsir/flatten/wgsl.ts 674–731 | 15 | [statements](cost-patches/back/statements.patch) |
| Live entry parameters | stricter | Walks the finished body to retain parameters referenced after folding. | Marks arguments used on access. | 127 | -84 | 0 | tgsl/gen/entry.ts 66–106, 146–147, 226–246 | 1* | [prune](cost-patches/back/prune.patch) |

\* [reach](reach.tests) had 7 other failures and 3 timing-sensitive failures in the JIT probe or 5,000-name scaling tests. [The focused rerun passed.](reach.recheck)

\* [syntax](syntax.tests) had 20 other failures and 1 timing-sensitive failure in the JIT probe or 5,000-name scaling tests. [The focused rerun passed.](syntax.recheck)

\* [prune](prune.tests) had 0 other failures and 1 timing-sensitive failure in the JIT probe or 5,000-name scaling tests. [The focused rerun passed.](prune.recheck)


## Combined measurement

| Rolldown production | App min | App br | Resolve br | Failed |
|---|---:|---:|---:|---:|
| main | 277,201 | 66,688 | 43,333 | — |
| Untouched | 306,010 | 81,938 | 48,540 | 0 |
| [Stack](cost-patches/back/stack.patch) | 290,769 | 77,095 | 43,864 | 673 |
| Measured saving | 15,241 | 4,843 | 4,676 | — |
| Sum of separate savings | 15,345 | 4,387 | 3,243 | — |
| Stack minus isolated savings | -104 | +456 | +1,433 | — |
| Remaining difference from main | +13,568 | +10,407 | +531 | — |

The stack combines every row, resolving overlapping edits in the raw reader and the printer once. Its remaining gap is for the **whole package**. It includes the walk, type rules and unrelated changes. The stack is an experiment and intentionally breaks supported inputs.

## Pipeline accounting

The individual and combined deltas use actual bundles. The following tables estimate retained code from the rendered modules and functions. No pipeline pass was removed. Positive deltas here mean more bytes than main. The stack column shows what remains after the behavior cuts.

| Responsibility | Main min | Base min | Stack min | Main br ≈ | Base br ≈ | Stack br ≈ |
|---|---:|---:|---:|---:|---:|---:|
| Raw front end and minifier | 6,424 | 12,923 | 8,227 | 1,982 | 4,039 | 2,684 |
| Text emission | 4,962 | 10,395 | 6,464 | 1,075 | 2,860 | 1,775 |
| Discovery, naming and ordering | 1,550 | 6,180 | 3,513 | 364 | 1,790 | 1,035 |
| IR, schema conversion and layout | 2,031 | 7,334 | 6,519 | 546 | 2,311 | 2,024 |
| Context, probes and function core | 11,683 | 8,504 | 7,404 | 2,859 | 2,500 | 2,196 |
| Resources and numbering | 11,236 | 9,257 | 8,184 | 3,218 | 3,058 | 2,719 |
| Entry IO and routing | 6,550 | 10,242 | 9,599 | 1,828 | 3,086 | 2,864 |
| Console logging | 8,261 | 6,126 | 6,118 | 1,885 | 1,992 | 1,977 |
| Packing import | 375 | 2,604 | 2,601 | 131 | 356 | 353 |
| Total | 53,072 | 73,565 | 58,629 | 13,888 | 21,992 | 17,627 |

| Item | Sort | Here | Main | App min Δ ≈ | App br Δ ≈ | Resolve br Δ ≈ | Lines | Failed | Patch |
|---|---|---|---|---:|---:|---:|---|---|---|
| IR data and traversal | pipeline | Retains kind predicates, child layouts, type builders, schema nodes and byte layout. | Resolves schema types and structs into text. | +4,488 | +1,478 | +1,537 | wgsir/{index,meta,layout,typeNodes}.ts, data/wgsirNode.ts, core/resolve/resolveData.ts | — | — |
| Entry lowering | pipeline | Builds structured parameters, output members and attributes and reads generated IO for pipeline locations. | Builds schema structs and routes access through snippets. | +3,049 | +1,036 | -1,075 | tgsl/gen/entry.ts 22–322, wgsir/entryIo.ts 21–67, data/autoStruct.ts 32–216 | — | — |
| Text emission | pipeline | Spells every reachable type, expression, statement, attribute and declaration. | Interleaves text with the walk and uses stitch. | +1,502 | +700 | +861 | wgsir/flatten/wgsl.ts 64–895 | — | — |
| Discovery and allocation | pipeline | Discovers dependencies, detects cycles and assigns collision-free names before printing. | Names as it walks and appends declarations on return. | +1,963 | +671 | +754 | wgsir/flatten/shared.ts 117–651, state.ts 36–64 | — | — |
| Resource lowering | pipeline | Projects numbered layout, fixed and immediate uses onto attributes. | Allocates fixed entries eagerly and replaces group placeholders at the end. | -3,052 | -499 | -2,282 | tgsl/gen/{resources,fixedDecl,moduleResources}.ts, core/resolve/bindingTable.ts 44–80, 190–204 | — | — |
| Generation context | pipeline | Shares item and lazy memo logic and carries module effects. | Also has probes, plus string scopes, indentation, two caches and names. | -4,279 | -663 | -381 | resolutionCtx.ts 83–645, core/resolve/{probe,effects}.ts, core/function/fnCore.ts | — | — |

| Back-end reconciliation | App min Δ | App br Δ ≈ |
|---|---:|---:|
| Base minus main | +20,493 | +8,104 |
| Isolated behaviors removed together, measured | +15,241 | +4,843 |
| Net pipeline estimate after cuts | +3,671 | +2,723 |
| Console implementation change | -2,143 | +92 |
| Packing reachability change | +2,226 | +222 |
| Unexplained | +1,498 | +224 |

The pipeline estimate includes context and resource savings. It compares all six jobs as a unit because much of main’s printer, naming and IO code lives inside its context or generator. The unexplained amount includes the remaining raw adapter difference (+1,803 minified, approximately +702 br), changes in module scaling and shared compression. The estimate cannot distinguish all old scope logic moved into the walk from logic deleted outright. No per-module Brotli attribution is exact.

### What the estimates include

[account.py](account.py) lists the module boundary and main’s source spans. For each production app I multiplied the retained module weights by actual minified bytes divided by total weight. The factors are 0.64677 on main and 0.61674 here. Partial modules use within-module shares from the plain bundle. [model.py](model.py) uses Brotli density of comment-stripped regions, smoothed with 100 compressed bytes per 400 source characters for tiny regions, then normalizes to each observed whole-bundle Brotli total. This is a relative allocation, sensitive to the compression model. It is not a prediction of the savings from deleting a pass.

- Main’s 32,894 B `tgsl/wgslGenerator.js` includes about 4,664 B of text emission, 427 B of automatic entry returns and 309 B of buffer checks. Leave 27,494 B in the other task. The text estimate uses non-whitespace spans in the production plain bundle. It counts the switch emitter, global declarations, function header, numeric literals, calls, operators, parentheses, indentation, block assembly and interpolations. Mixed lines count only their text-producing share. `stitch` adds 298 B. The source equivalents are `tgsl/wgslGenerator.ts` 91–112, 304–369, 433–502, 749–786, 1127–1312, 1494–1500 and the text fragments in 1502–2290.
- Of main’s 14,171 B context, about 1,550 B cover naming, declaration and indentation methods, 1,507 B cover resource allocation and substitution, and 985 B cover entry routing. Main also spends about 1,863 B of `fnCore` on raw code. These are transfers between rows. Do not count those bytes again.
- Both sides include common IO helpers and the vertex connector, fixed and laid-out resource classes and visibility logic. Device creation, buffer memory, texture uploads and unrelated pipeline code are excluded. Both sides include the minifier, template helpers, console modules and packing. The broader boundary explains the larger totals compared with the brief.
- Of the 6,307 B for IR infrastructure, about 2,029 B are child metadata and traversal, 1,726 B tags and predicates, 1,128 B layout, 931 B schema nodes and 493 B type builders. The remaining 1,026 B in that row is `resolveData` and name reconciliation. Main spends about 2,031 B on schema-to-text conversion. It already has CPU layout. Here `wgsir/layout.ts` also answers buffer-view compatibility on nodes. The CPU representation can have a different packed layout.
- Console serializers shrink from about 4,802 to 2,184 B. The branch builds typed writers and records log metadata as a probe. Both check byte limits and both deserializers import `unpack2x16float`. The app retains about 2,604 versus 375 B of `std/packing`. This is a reachability change. No packing patch was applied.

### Inputs that differ

**Raw text.** Main’s `core/resolve/externals.ts` 40–111 matches a bounded Unicode identifier with $ allowed and contiguous dot-separated components. It rejects a preceding dot, identifier continuation or $, checks own membership of the first component and descends until a resolvable value. The suffix stays shader text. Dotted external-map keys already throw. Main’s template root discovery also evaluates `Object.values(externals)` before substitution.

- With external x equal to 7, `{let x=x;_=x;} _=x;` becomes `{let x=7;_=x;} _=7;` here. Main can replace all four occurrences. The branch also handles a for initializer through the body, function parameters, struct fields and module declarations that shadow earlier references. An otherwise unused or shadowed getter need not run.
- Main can substitute names in comments, attribute names, enumerants, and a member after a spaced dot. With `ns /*gap*/ . c.x`, main sees disconnected words. The reader here follows the tokens through trivia and preserves the suffix after the first resolved component. Comments, numeric tokens, `@builtin(position)`, interpolation and diagnostic enumerants are protected. Numeric attribute arguments still accept references. Main already handles contiguous `ns.c.x`.
- `declared` shields globals and feeds linker visibility. `locals` protects literal bindings and excludes false free names. `used` selects raw entry arguments and contributes reserved spellings. Main tests a word-boundary regex against substituted text, so a comment or unrelated matching word can request an input. `free` indexes unbound parts for caller-specific binding. `templateNames` exempts unbound names of nested imported structs. `structNamesOf` separately reconciles late schema names. The GLSL target is absent. Its small declarator branch remains in the shared reader. The app drops the standalone template and snippet factories, including `bindRawLocals`, `rawTemplate` and `rawExpression`. Their shared reader and insertion logic survive through the string-function overloads. Resolving a template alone reaches `externalValues`, which is absent from the app.
- `functionTokens` retains each snippet’s scope across a parameter list or opening brace. The header patch still reads ordinary signatures. The alias patch retains a direct matching struct name but drops recursive binding. The type patch compares compact diagnostic spellings, since final allocated names do not exist yet. It loses both identity-based rejection and acceptance of equivalent spellings such as `vec3<f32>` and `vec3f`. A parameter count check remains.
- Main’s scalar suffixes, minimum i32 escape, shorter exponent spelling and finite-number check already exist. Only the extra literal boundaries were cut. The diagnostics patch keeps rejection but replaces detailed IR errors with short ones. It preserves the numeric error reasons. The parentheses patch still protects negative operands and raw holes. Parenthesizing binary results also disambiguates `f(a < b, c > d)`. The annotation patch spells concrete constructors and lets WGSL infer initialized locals as on main. Abstract constructors can fail.
- Neither ordinary generation nor the three app functions create structured `loop`/continuing, `break if`, `const_assert`, aliases, overrides, attributed statements or external-value references. The signature reader can create an external-name node for comparison. The printer’s external-callee path is for supplied IR. Comment nodes and raw statements are in the separate boundaries cut. Generated discard, for, while, switch, updates, raw expressions and use nodes stay. Raw WGSL text can contain any of these constructs without invoking its structured printer case.
- Texture families and attributes have real generator callers. The two texture name tables cost about 249 B and the attribute name table 128 B. Storage format and access strings already sit on the node. Printed attributes include binding indices and truncated trailing workgroup dimensions of one. Main joins the supplied dimensions. The destructured input name `_arg_0` is a small spelling match. Main also rejects a whole router as a value and already supplies flat interpolation, location pins, collision checks and duplicate-location errors.

### Context and resources

Main already stores slot-keyed results, transforms binding uses on stage entry and replays probes on item hits. Its lazy cache lacks effect replay. Here `GenerationMemo` groups items, lazies, shell-less functions and cached stage-specific uses. `#capture` stages effects before replay. A nested completion can replace a pending result. The recursion experiment uses one active-key set and ordinary tracked cache reads. This loses valid different-slot recursion. It is a proxy for main’s narrower function-only check. The per-stage use cache preserves object identity in replayed sets. Main creates a fresh staged copy. The names patch uses main’s object mutation for anonymous externals and removes per-specialization hints. It does not recreate main’s temporary provider renaming stack.

`effectsByNode` belongs to **standalone** resolution too. A folded value may have reported a resource, even when no surviving global needs it. The reachability patch takes all reported uses, preserving numbering and visibility. Main can avoid reporting them because it resolves many values only when emitting text. Both take pinned groups first, then the catch-all and remaining layouts in first-use order. Main replaces group placeholders in the module and each declaration. Here the printer reads a map from attribute identity to number. Main’s fixed bindings already combine stage visibility. Cross-request numbering and layered transactions shake out. Standalone state is about 185 B.

`entryPointOf` is in the app because `core/pipeline/renderPipeline.ts` 995–1015 reads vertex inputs and fragment outputs from generated nodes. The separate lowering pass is absent. Automatic IO keeps original JS keys when $ is stripped. The descriptor uses the assigned locations. Main can advance past a pin at 5 and choose 6 where the shader filled 0. The own-property checks on schema fields and locations also exclude inherited names. These and the retained JS key are small parts of the routing code. The entry guard experiment retains the existing shared location assignment. Parameter pruning is measured separately by recording reads instead of walking the finished body.

### Where work overlaps

- Discovery itself is about 1,750 B before the cuts. It records edges, cycle state, reserved names, extension uses and dependency order. A printer that discovers globals on demand still needs most of those decisions. Fusing only the child-stack driver could save roughly 300–600 B minified. A single streaming printer would change forward name reservation, helper order, cycle errors or deep-chain behavior unless it buffered references. The metadata walker still serves folds and rewrites.
- Resource reachability and discovery both follow surviving references. Reusing the reachable set could avoid roughly 400–650 B of the 767 B reachability cut. The first-use order still comes from reported effects. The walk must include explicit roots, run before numbering and remain usable by non-WGSL targets.
- The raw type reader, diagnostic type formatter and printer all spell texture and composite types. Reusing the name tables alone has a ceiling near 250 B minified for textures before lookup code. `simple` and `textures` stay live for diagnostics even without the raw structural parser. Removing the whole table again would double count.
- A separate path for supplied IR could move the measured non-generator syntax and some error text. Splitting only linker records saves little because edges are still needed for ordering and local-name avoidance. On the app path, the raw lexer is also shared by the minifier. Its full 605 B cannot be assigned to any one guard.

### Reproduction and limits

The checkout was named `measure-ir-bundle-cost` and pointed at the requested 749a13e1a. The checkout needed a frozen dependency install, which failed in the network sandbox and completed with approved access. The untouched run reproduced all four Rolldown figures. The clean rebuild after restoring the patches reproduced 306,010 / 81,938 B again. The labeled app and resolve runs, then the timeout-wrapped non-browser suite, ran sequentially in this checkout. `appsize.mjs` only bundles. [smoke.mjs](smoke.mjs) retains the three original functions, resource schemas and layout, uses a mock device, and resolves all three together. It omits canvas and dispatch. Naga validated the combined vertex, fragment and compute shader for the baseline, every individual cut and the stack. All saved diffs passed `git apply --check` against the clean base. A first nested-snippet prototype also dropped external hints. The reported patch and rerun retain those hints. The suite baseline was 4,228 passed plus one expected failure. A passing build is not a full type check. The benchmark emits despite TypeScript errors. Throwaway patches can deliberately invalidate internal contracts, especially the linker record shape. No GPU dispatch was measured.

[edit.py](edit.py) records the exact transformations. [stack.txt](stack.txt) lists the combined selections. Each saved patch starts at the same commit. Test output, smoke shaders and build logs are alongside the report.
