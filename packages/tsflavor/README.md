# tsflavor

An experiment with a single TypeScript 7.1 Content Mapper for TypeScript with macros. Use `.tsf` for TypeScript and `.tsfx` for TSX. An ordinary `.ts` or `.tsx` module can import either using its explicit extension.

```ts
import { d } from 'typegpu';

@@typegpu
export function squared(v: d.vecBase) {
  return v * v;
}

export const twice = @@typegpu (x: number) => x * 2;

export const cpu = (x: number) => x * 2;
```

## Try the TypeGPU example

From the repository root with Node 24+ and the workspace version of pnpm, run

```sh
pnpm install --frozen-lockfile
pnpm --filter tsflavor test
pnpm --filter @typegpu/content-mapper test:flavor
node --input-type=module -e "import { label, wgsl } from './packages/tgpu-content-mapper/target/tsflavor/demo.js'; console.log(label, wgsl)"
```

The last command prints the JSX result and WGSL resolved by TypeGPU. It doesn't require a GPU. The test checks both Vite development transforms and a production library build, then uses the TypeScript language server to check hovers, definitions and unsaved edits.

Open [the example workspace](../tgpu-content-mapper) in your editor. Use its `node_modules/ts-native/bin/tsc --lsp --stdio` with `initializationOptions.runExternalCode` enabled. Associate `.tsf` with TypeScript and `.tsfx` with TSX. Restart the server after rebuilding the mapper. The workspace's default compiler still uses tsover.

- [math.tsf](../tgpu-content-mapper/tsflavor/math.tsf) includes the captured `bar` example, a polymorphic function, an expression macro, a legacy directive and a CPU function. Compare the hovers on `twice` and `cpu`.
- [view.tsfx](../tgpu-content-mapper/tsflavor/view.tsfx) mixes JSX and shaders. Hover `1.0` and `count` to see `d.abstractInt` and `d.i32`. Change `v` to `d.v2f` to see an error on the matrix product.
- [main.ts](../tgpu-content-mapper/tsflavor/main.ts) consumes both modules and resolves the WGSL.

## Configuration

The example [tsconfig](../tgpu-content-mapper/tsflavor/tsconfig.json) registers the TypeGPU flavor under a short name. The implementation lives in the experimental mapper package so the main TypeGPU package can stay independent of this tool.

```json
{
  "contentMappers": [
    {
      "package": "tsflavor",
      "options": {
        "flavors": { "typegpu": "@typegpu/content-mapper/$tsflavor" }
      }
    }
  ]
}
```

For a package named `demo` that exports `./$tsflavor`, the shorthand `"flavors": ["demo"]` registers `@@demo`. Use the object form for scoped packages, aliases and relative paths. The mapper loads registered modules once per project using Node's synchronous module loader, relative to the project configuration. A name in source can only select a registered module. These modules execute with the permissions of the compiler or bundler. Use trusted configurations and dependencies. Keep stdout free for JSON-RPC.

Use the stock 7.1 compiler with `--runExternalCode` and `noEmit` for checking. For builds, put `tsflavor(options)` before `typegpu()` in the [Vite plugin list](../tgpu-content-mapper/tsflavor/vite.config.ts). Use the same options for both and keep the Vite root next to the tsconfig. The Vite plugin supplies virtual `.ts` and `.tsx` module IDs to downstream plugins and maps them back to the original files. The [TypeGPU flavor](../tgpu-content-mapper/src/flavor.ts) inserts a normal `'use gpu'` directive. Its [shader type projection](../tgpu-content-mapper/README.md) runs only for type checking. Existing directive functions also work in either extension.

## Writing a flavor

Default-export a [Flavor](src/index.ts). The host masks markers, parses the resulting TypeScript with Oxc and passes the outermost AST node starting at the next token. Comments between a marker and its target are fine. In `const x = @@double a + b`, the macro owns the sum. Write `const x = (@@double a) + b` to limit the scope.

```ts
import type { Flavor } from 'tsflavor';

export default {
  expand({ start, end }) {
    return [
      { start, end: start, text: '2 * (' },
      { start: end, end, text: ')' },
    ];
  },
} satisfies Flavor;
```

This example expects an expression. A flavor can examine `node.type` and throw an error to reject a target. The host reports the error at the marker. `expand(node, context)` gets the original source, filename, language and mode (`check` or `emit`). It can return a string to replace the entire node or edits within it. Edits use original UTF-16 offsets with exclusive ends. Copied text retains editor mappings. Generated text has no original location.

A flavor needing import or file context can supply `project(source, context)`. Each registered projection runs once in configuration order on the expanded checking source, including files without markers. It returns virtual text and verbatim spans. The host composes the spans back to the original file. Normal expression macros need only `expand`.

## Prototype limits

- The source must parse as TS or TSX after masking markers. The marker syntax is experimental. Third-party parsers, formatters and syntax highlighting can still object to `@@`.
- Expansion is a single pass over the original AST. Disjoint edits compose. Overlapping replacements produce a diagnostic. Generated macros are never expanded recursively.
- TypeGPU accepts synchronous function declarations, function expressions, arrows and single function bindings. Type annotations have the same runtime limitations as in existing shaders.
- The Vite adapter targets explicit file imports. It reserves the synthetic names `file.tsf.ts` and `file.tsfx.tsx`. Query imports, hot reload, declaration publishing and other bundlers are outside this experiment.
