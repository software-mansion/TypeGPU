# Notes from the IR reference port

Working notes behind [`ir-report.html`](../ir-report.html). They are raw: written while the work was happening, by the people doing it, and not edited afterwards. Paths that pointed at local scratch directories are replaced with `<scratch>`, `<repo>` and `<tmp>`, so links into them don't resolve.

- `journal/orchestrator.md` is the running log of the whole port: decisions, hurdles, mistakes.
- `journal/*.md` are the logs of the individual work packages (flattener, generator, parser, targets, review fixes, bundle and perf passes).
- `research/` holds the three design studies: node shape (68 prototypes), generation shape (23 designs), discovery/naming/text strategy (27 strategies).
- `research/namespaces.md` is a later study of what should replace shared namespaces, with its three surveys and four prototype reports in `research/namespaces/`.
- `research/namespaces/linker-*.md` are the four reports on the combined linker (branch `ir-linker`): the independent review, the sweep over every docs example, `@typegpu/three` in a real renderer, and the same API on main's string generator (branch `linker-on-main-prototype`).
- `reviews/` holds the five independent review rounds with their repros, and the sixth verification pass.
- `bench/` holds the scripts that measured bundle size and resolve time against `main` (see its README).
