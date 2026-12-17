# tsflavor

Use `.tsf` for TypeScript and `.tsfx` for TSX. This experiment runs a single TypeScript 7.1 Content Mapper. A function directive selects a flavor for that function. For an expression, import a macro and call it like any other function.

```ts
import { d } from 'typegpu';
import { sourceLine as line } from 'tsflavor/$macro';

export const here = line();

export function squared(v: d.vecBase) {
  'use gpu';
  return v * v;
}

export const cpu = (x: number) => x * 2;
```

TypeScript shows `squared<T extends d.vecBase>(v: T): T` and checks the vector multiplication with TypeGPU's shader rules. The CPU function keeps ordinary TypeScript inference. At build time, tsflavor replaces `line()` with its one-based source line and removes the macro import. The shader passes through unchanged to `unplugin-typegpu`.

## Try it

From the repository root with Node 24+ and the workspace version of pnpm, run

```sh
pnpm install --frozen-lockfile
pnpm --filter tsflavor test
pnpm --filter @typegpu/content-mapper test:flavor
node --input-type=module -e "import { label, wgsl, shaderLine } from './packages/tgpu-content-mapper/target/tsflavor/demo.js'; console.log(label, shaderLine, wgsl)"
```

The last command prints the JSX result, source line and WGSL. No GPU is required. The tests exercise stock TypeScript diagnostics, language server hovers, definitions and unsaved edits, Vite development transforms and a production library build.

Open [the example workspace](../tgpu-content-mapper) in your editor. Use its `node_modules/ts-native/bin/tsc --lsp --stdio` with `initializationOptions.runExternalCode` enabled in a trusted workspace. Associate `.tsf` with TypeScript and `.tsfx` with TSX. Restart the server after rebuilding the mapper or changing dependency metadata. The workspace's default compiler still uses tsover.

- In [math.tsf](../tgpu-content-mapper/tsflavor/math.tsf), compare hovers on `twice` and `cpu`.
- In [view.tsfx](../tgpu-content-mapper/tsflavor/view.tsfx), hover `1.0` and `count` to see `d.abstractInt` and `d.i32`. Change `v` to `d.v2f` to see a matrix multiplication error. The macro alias `line` and the JSX coexist with the shaders.
- [main.ts](../tgpu-content-mapper/tsflavor/main.ts) imports both modules by their explicit extensions and resolves the WGSL.

## Configuration

The [example tsconfig](../tgpu-content-mapper/tsflavor/tsconfig.json) enables the TypeGPU flavor and the optional `sourceLine` demo flavor. For shaders alone, keep only `"@typegpu/content-mapper"` in the list.

```json
{
  "contentMappers": [
    {
      "package": "tsflavor",
      "options": {
        "flavors": ["@typegpu/content-mapper", "tsflavor"]
      }
    }
  ],
  "compilerOptions": {
    "noEmit": true,
    "allowImportingTsExtensions": true,
    "module": "esnext",
    "moduleResolution": "bundler",
    "jsx": "preserve"
  }
}
```

Run stock TypeScript 7.1 with `--runExternalCode`. For Vite, put `tsflavor()` before `typegpu()` in the [plugin list](../tgpu-content-mapper/tsflavor/vite.config.ts). By default the plugin reads the same mapper options from `tsconfig.json` in the Vite root, including inherited configuration. An explicit `tsflavor(options)` overrides that lookup.

Each configured package `demo` must export `./$tsflavor`. To specify a module path explicitly, use `"flavors": { "demo": "./my-flavor.mjs" }`. The key identifies imports from `demo/$macro`. The host resolves configured modules relative to the project configuration using Node's synchronous loader. These modules run with compiler or bundler permissions. Keep stdout free for JSON-RPC.

## Discovering missing flavors

Try removing the two entries from `options.flavors` while leaving the mapper registered. TypeScript underlines `'use gpu'` and `'tsflavor/$macro'`, and Vite rejects the build. Both diagnostics distinguish an unavailable package from one that just needs enabling.

A runtime library can advertise a separate compiler package in its manifest. For example, [TypeGPU](../typegpu/package.json) declares

```json
{
  "tsflavor": {
    "directives": { "use gpu": "@typegpu/content-mapper" }
  }
}
```

- The host reads manifests of the nearest package's direct dependencies as data. It never loads a flavor based on a source file or a dependency advertisement. Only the explicit configuration can enable code.
- An enabled owner wins. Two enabled flavors claiming the same directive are a configuration error. Ambiguous advertisements prompt the user to choose an owner.
- For standalone snippets the prototype also recognizes `'use gpu'`, `'use tsover'` and `'use comptime'` as discovery hints. Other unadvertised directives, including `'use server'` and `'use worklet'`, stay silent.
- A macro import names its package directly. The host reports disabled packages, unknown macro names and unsupported uses. TypeScript also checks module resolution and call signatures.
- These diagnostics require tsflavor itself to be configured and running. Ordinary `.ts` and `.tsx` files bypass the mapper.

## Writing a flavor

Default-export a [Flavor](src/index.ts) from `./$tsflavor`. The host parses TypeScript or TSX with Oxc. Callbacks receive the original node and a context with `source`, `fileName`, `lang` and `mode`. They can throw to diagnose a directive or expansion.

```ts
import type { Flavor } from 'tsflavor';

export default {
  macros: {
    sourceLine(call, { source }) {
      if (call.arguments.length) throw new Error('sourceLine() takes no arguments.');
      return String(source.slice(0, call.start).split(/\r\n|[\r\n\u2028\u2029]/).length);
    },
  },
} satisfies Flavor;
```

For a macro, export a [typed function](src/macro.ts) from `./$macro` that throws if called without expansion. Checking preserves the original import and calls for completions, navigation and type checking. During emit, the [macro implementation](src/flavor.ts) returns a TypeScript expression. The host wraps it in parentheses, resolves references by lexical binding and removes the import. Aliased imports work. Parameters and locals that shadow the import remain untouched.

For a directive, see [the TypeGPU flavor](../tgpu-content-mapper/src/flavor.ts). A `directives` entry receives a function with that string in its directive prologue. Only leading string statements count. A handler can validate the function or return edits inside it in `check` or `emit` mode. Edits use original UTF-16 offsets with exclusive ends.

An optional `project(source, context, program)` hook runs once per active flavor during checking. It returns virtual text and verbatim spans. The host reuses the parsed program while the source is unchanged and composes mappings back to the original file. TypeGPU uses this hook for [shader type inference](../tgpu-content-mapper/README.md).

## Prototype limits

- The syntax is valid TS or TSX. Tools that filter by extension still need a file association, parser override or wrapper.
- Use static named value imports and direct calls. Re-exports, namespace imports, optional calls, passing macros as values and nested macro calls are unsupported. The host cannot follow a barrel in a plain `.ts` file.
- Expansions are syntactic and single-pass. They have no TypeScript checker. Overlapping edits are rejected. Generated code is never expanded recursively.
- TypeGPU shaders must be synchronous and have a block body with `'use gpu'`. Type annotations have the same runtime limitations as in existing shaders.
- The Vite adapter uses explicit file imports and reserves `file.tsf.ts` and `file.tsfx.tsx` as virtual IDs. Query imports, hot reload, declaration publishing and other bundlers are outside this experiment.
