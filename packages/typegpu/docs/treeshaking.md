# Tree-shaking in TypeGPU

**Goal:** an app should only pay, in bundle size, for the parts of TypeGPU it actually uses.

This doc covers how that works today, and one pattern to reach for when it doesn't.

> [!NOTE]
> This is a north star, not a description of the repo as it is. Plenty of existing code doesn't follow it yet. Treat it as the standard for new code, and as what we're working towards everywhere else.

## The short version

1. Don't do work at the top level of a module unless the result is exported and used.
2. If you must, mark it `/*#__PURE__*/` (for a call) or `/*#__NO_SIDE_EFFECTS__*/` (for a function).
3. Put dev-only code behind `DEV`.
4. When one feature needs to reach into another, let the optional one plug itself in (see [the hook pattern](#pattern-optional-features-plug-themselves-in)).
5. Check the numbers with `apps/treeshake-test`.

## What we already rely on

### Unbundled ESM + `sideEffects: false`

We build `typegpu` with plain `tsc`, so `dist/` has one `.js` file per source file, not one big bundle. The app's bundler sees our whole module graph and can drop whole files.

`package.json` has `"sideEffects": false`. This tells bundlers: "if nothing from this file is used, skip the file entirely, even if it has top-level code". Every runtime library in the repo does this. Build tools and CLIs (`unplugin-typegpu`, `create-typegpu`, `typegpu-cli`) don't need to.

> **Careful:** this is a promise. If a file's top-level code *must* run even when none of its exports are used, it doesn't belong in `typegpu`.

### `/*#__PURE__*/` on top-level values

Bundlers can't remove a top-level `new Foo()` or `foo()`, because the call might have side effects. The annotation says "it doesn't, drop it if the result is unused":

```ts
// packages/typegpu-three/src/builtin-accessors.ts
export const time = /*#__PURE__*/ fromTSL(TSL.time, d.f32);
```

For a value that needs some setup, wrap the setup in an IIFE. One annotation then covers all of it:

```ts
export const thing = /*#__PURE__*/ (() => {
  const impl = /* ... */;
  setName(impl, 'thing');
  return impl;
})();
```

Use the `/*#__PURE__*/` spelling. Bundlers also accept `/* @__PURE__ */`, but we stick to one form.

### `/*#__NO_SIDE_EFFECTS__*/` on factories

Instead of annotating every call site, annotate the function once. Every call to it is then treated as pure:

```ts
/*#__NO_SIDE_EFFECTS__*/
export function dualImpl(options) { /* ... */ }
```

Note that `dualImpl` *does* have a side effect: it names the function with `setName`. That's fine, because the name only matters if someone uses the function. If the function is dropped, so is the need for its name. Keep this idea in mind, the hook pattern below is built on it.

### `DEV` and `TEST`

`src/shared/env.ts` exports two constants built from `process.env.NODE_ENV`, which every major bundler replaces with a string literal. In production builds, `if (DEV) { ... }` becomes `if (false) { ... }` and gets removed.

Use it for extra validation, warnings and debug info.

### `unplugin-typegpu` keeps its own output removable

The plugin rewrites user code. It wraps definitions to give them names (`globalThis.__TYPEGPU_AUTONAME__`), and wraps `'use gpu'` functions to attach their metadata (`globalThis.__TYPEGPU_META__`). Both wrappers write to global state, so a bundler would normally keep them, along with the user's (possibly unused) definitions inside.

So the plugin marks both wrappers `/*#__PURE__*/`. If the user never uses the definition, the wrapper goes away with it. That's the same white lie as in `dualImpl`, and the pattern below.

## Measuring: `apps/treeshake-test`

- `generate-tests` creates one tiny entry file per export of `tgpu`, `d`, `std` and `common`. Each file imports and uses that one thing (plus a few hand-written `STATIC_*` files).
- `test <named|namespace> --tsdown [--webpack]` bundles every file with the bundlers you pass and records the size. There's no default bundler, so without a flag it bundles nothing.
- On PRs, CI runs it on both the PR and the target branch with `--tsdown`, and comments the difference. Webpack is added only when the workflow is triggered manually. esbuild is disabled ([#2026](https://github.com/software-mansion/TypeGPU/issues/2026)).

If your change makes some unrelated export bigger, something is pulling in more than it should.

## Pattern: optional features plug themselves in

### The problem

Feature A (always used) needs to do extra work, but only if feature B (optional) is used. The obvious code ruins tree-shaking:

```ts
// logs.ts
export const logs: string[] = [];

export function getLogs() {
  return logs;
}
```

```ts
// core.ts
import { logs } from './logs.ts';

export function add(a: number, b: number) {
  logs.push(`${a} + ${b}`); // `add` now drags all of logging in
  return a + b;
}
```

### The fix

Flip the dependency. A leaves an empty slot, and B fills it, but only when B is used:

```ts
// core.ts: knows nothing about logging
let onAdd: ((a: number, b: number) => void) | undefined;
export const setOnAdd = (fn: typeof onAdd) => {
  onAdd = fn;
};

export function add(a: number, b: number) {
  onAdd?.(a, b);
  return a + b;
}
```

```ts
// logs.ts
import { setOnAdd } from './core.ts';

const logs: string[] = [];

function install() {
  setOnAdd((a, b) => logs.push(`${a} + ${b}`));
  return () => logs;
}

// Not actually pure! It installs the hook. That's the trick:
// if nobody uses `getLogs`, the bundler drops this call, and the hook never gets installed.
export const getLogs = /*#__PURE__*/ install();
```

### What ends up in the bundle

| App uses... | Result |
| --- | --- |
| only `add` | `add`, plus a one-line `onAdd?.()` and an empty variable. No logging code. Rollup and Rolldown >= 1.0.2 drop those too, since nothing ever writes to `onAdd`. |
| only `getLogs` | `getLogs`, `setOnAdd` and the hook (small, never runs). Rollup and Rolldown >= 1.0.0-rc.18 drop `setOnAdd` and the hook. |
| both | Everything, and it works. |

Why Rollup and newer Rolldown do better: once `add` is gone, nothing reads `onAdd`, so writing to it is pointless, and they remove the write. The same goes the other way: if nothing writes to `onAdd`, it's always `undefined`, so calling it is pointless. esbuild, webpack (terser) and older Rolldown don't notice either.

> [!NOTE]
> `apps/treeshake-test` currently goes through tsdown 0.15, which uses Rolldown 1.0.0-beta.45, so its numbers match the plain rows above, not the Rollup/newer Rolldown notes. Rollup was checked on 3.29.5, 4.0.0 and 4.69.3.

### Rules for using it

- **The slot stays private.** Never export `onAdd` from a public entry point. If anything can read it, it can't be removed.
- **The slot is a plain `let`.** Storing the hook on an object, a `Map` or `globalThis` counts as a side effect, and every bundler keeps it.
- **Only do this when losing the setup is harmless.** The `#__PURE__` here is a deliberate lie. That's safe only because "nobody uses `getLogs`" means "nobody will ever read the logs".
- **Leave a comment** next to the annotation, like the one above. Otherwise the next person (or you in the future) looking at that code might revert it back to a form that doesn't behave this way.
- **Check `treeshake-test`** before and after. This relies on bundler behaviour, not on any spec.

## Checklist for new code

- [ ] No top-level work without `/*#__PURE__*/` or `/*#__NO_SIDE_EFFECTS__*/`.
- [ ] Dev-only checks are behind `DEV`.
- [ ] Optional features don't get imported by core code. They plug in.
- [ ] `treeshake-test` results don't grow for unrelated exports.
