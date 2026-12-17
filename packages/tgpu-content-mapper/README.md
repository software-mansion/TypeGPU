# Type-checking .tgpu files

For the **tsflavor** experiment with `'use gpu'`, imported macros, TSX and Vite, see the [tsflavor guide](../tsflavor/README.md) and [example project](tsflavor/tsconfig.json). Both experiments use the same shader type projection.

This experiment runs a [TypeScript Content Mapper](https://github.com/microsoft/TypeScript/tree/v7.1-rc/tsc/internal/contentmapper) on TypeScript files with a `.tgpu` extension. Only functions with a `'use gpu'` directive get shader operators and numeric inference. The example uses stock TypeScript 7.1.1-rc, installed as `ts-native` alongside the workspace's `tsover`.

## Try it

Use the repository's Node and pnpm versions. The mapper compiles to JavaScript and uses prebuilt Oxc parser bindings. No Rust toolchain is required. From the repository root run

```sh
pnpm install --frozen-lockfile
pnpm --filter @typegpu/content-mapper test
```

This compiles the mapper with the pinned TypeScript compiler, runs the Node tests, checks the examples and existing SDF shaders with `tsc --runExternalCode`, and compares TypeScript language server hovers with WGSL produced by TypeGPU. The flag allows TypeScript to launch the executable specified by the mapper package. Use it in projects you trust.

To check the examples or inspect the virtual TypeScript directly, run

```sh
cd packages/tgpu-content-mapper
pnpm run check
node dist/main.js --print < example/flow.tgpu
```

Run `pnpm run build` in the package after editing the mapper and restart the editor’s TypeScript language server to pick up the new JavaScript. For editor experiments, open **the mapper package directory** as the workspace, including both the executable and [example project](example/tsconfig.json). Use the pinned native TypeScript server with `--lsp --stdio`, `initializationOptions.runExternalCode` enabled, and `.tgpu` associated with TypeScript. [The LSP test](tests/hover.mjs) shows the exact initialization. The repository's default TypeScript SDK still runs `tsover`. No global editor setup is changed here.

## What to hover

In [flow.tgpu](example/flow.tgpu), hover the literal and the variable separately.

| Expression | Type reported by the language server |
| --- | --- |
| `1.1` | `(property) '1.1': d.abstractFloat` |
| `bias` in `const bias = 1.1` | `d.f32` |
| `1.0` | `(property) '1.0': d.abstractInt` |
| `count` in `const count = 1.0` | `d.i32` |
| `amount` in `scale * (bias + 2)` | `d.f32` |
| `projected` in `model * position` | `d.v3f` |
| `height` in `scaled.y` | `d.f32` |
| `intensity` in the `tgpu.fn` callback | `d.f16` |
| `channel`, `power`, `factor` and `result` in `exposure` | `d.f16` |

Change `position` to `d.v2f` and TypeScript flags the operand of the 3×3 product. Change `bias` to `1.0` and its type becomes `d.i32`. The product with `scale` still has type `d.f32` because TypeGPU can convert the integer.

## Where the destination matters

Given `i: d.i32`, `u: d.u32`, and a runtime `flag: boolean`, try the following inside a shader.

| Expression | Result | Reason |
| --- | --- | --- |
| `u + 1.0` | `d.u32` | An abstract integer fits the unsigned operand. |
| `i + u` | `d.i32` | The resolver prefers the signed type for this pair. |
| `i + 0.1` | `d.f32` | Unrestricted arithmetic promotes this pair to a float. |
| `flag ? i : 0.1` | `d.i32` | Runtime selection considers only concrete targets. |
| `i / 2` | `d.f32` | Scalar division uses floating-point targets. |
| `let x = i` followed by `x /= 2` | `d.i32` | A compound assignment keeps the destination type. |
| `std.intdiv(u, d.f32(2))` | `d.u32` | Integer division considers only the two integer targets. |
| `attenuate(i)` | `d.f16` | The `tgpu.fn` shell fixes the input and result schemas. |

The [generator](scripts/conversions.mjs) calls TypeGPU's [conversion resolver](../typegpu/src/tgsl/conversion.ts) for ordered pairs and triples of the six numeric types. The [tables](src/conversions.d.ts) preserve candidate order and tie breaking. This matters for `clamp`, `mix`, and `fma`, where resolving the first two arguments separately can change the result. Run `pnpm run generate` from this package after changing the conversion rules. The tests detect stale tables. The mapper and editor only need the resulting declarations.

## Polymorphic shaders

Open [polymorphic.tgpu](example/polymorphic.tgpu) and the importing [compose.tgpu](example/compose.tgpu). Here is the pattern used by `variants`.

```ts
export function twice(x: number) {
  'use gpu';
  const product = x * 2;
  return product;
}

export function variants(v: d.v2f, h: d.v3h, n: d.u32) {
  'use gpu';
  const pair = squared(v);             // d.v2f
  const triple = squared(h);           // d.v3h
  const half = twice(norm(triple));    // d.f16
  const single = twice(norm(pair));    // d.f32
  const integer = twice(n);            // d.u32
  const combined = combine(1.0, n);    // d.i32
  const squaredHalf = wrapped(half);   // d.f16
  return std.fma(squaredHalf, single, integer) + combined;
}
```

Hover `squared` at its definition to see `function squared<T extends d.vecBase>(v: T): T`. The mapper keeps parameter names and chooses `T` for one generic parameter or `T0`, `T1`, … for several, skipping names used in the function.

TypeGPU generates three definitions of `twice` for these calls. The mapper gives TypeScript a generic signature and materializes numeric arguments at the start of the virtual body. This also explains why `combine(1.0, u)` produces `d.i32` while the inline expression `1.0 + u` produces `d.u32`. Inside a shared definition the editor can show a generic type. Hover the local at each call site for the concrete result.

The signature of `twice` is `function twice<T extends number>(x: T): Concrete<T>`. The mapper tracks the type of `x` through the local `product`. Multiplying by an abstract integer preserves that type. Returning the local needs no further conversion. The expression `x / 2` can promote an integer to a float, and `x + y` can combine two different scalar types. Those operations keep the conversion rules in the inferred signature.

## How it works

1. [The Node process](../tsflavor/src/protocol.ts) handles framed JSON-RPC requests over stdio. It requests UTF-16 offsets to match JavaScript strings and the Oxc bindings. It also supports hosts that require UTF-8 byte offsets.
2. [The transformer](src/transform.ts) skips parsing when the directive text is absent. Otherwise it walks the TypeScript AST from `oxc-parser`. On supported platforms Oxc transfers the AST directly, avoiding an extra JSON round trip. It projects `const p = m * v` as `const p = __tgpu.materialize(__tgpu.binary(m, '*', v))`. The original names and operators keep their source mappings. Numeric expressions like `1.0` map to string-keyed properties like `__tgpuLiterals['1.0']` so hovers preserve the original spelling. Literal tuple indices and property keys keep their spelling.
3. [TypeGPU's type-only scalar aliases](../typegpu/src/data/numeric.ts) coexist with schema values. For example, `d.f32` in a type position describes a scalar value and `d.F32` describes its schema. CPU schema calls still return JavaScript numbers.
4. [Schema projections](src/index.d.ts) recover types through constructors, vector components, nested structs, arrays, bind-group layouts, `.$` resources, and `tgpu.fn` shells. [Operator declarations](src/operators.d.ts) check operand shapes and infer results. [Standard library declarations](src/builtins.d.ts) cover numeric and vector operations, selection, bitcasts, packing, atomics, derivatives, subgroups, and selected texture overloads. Other functions keep their existing TypeScript signatures.

## Verification

- [Mapper tests](tests/mapper.mjs) exercise the compiled transform, source spans, generic signatures, and protocol handling with both position encodings.
- [Compiler tests](tests/shaders.mjs) check 26 existing SDF shaders across three modules, with only the extension changed. The [conversion tests](tests/conversions.mjs) check 972 inferred binding types and 78 generic call results. The call checks capture each result before local materialization can mask an abstract return type.
- [The specialization test](tests/specialization.mjs) feeds the original example code through the workspace's normal TypeGPU plugin as TypeScript. It saves the generated shader in `target/resolve/variants.wgsl`. [The language server test](tests/hover.mjs) compares seven local hovers with the resolved functions' return types. It also checks definitions, unsaved edits, resource and builtin results, and diagnostic ranges after a multibyte character.

## Performance

Run `pnpm run bench` from the package. [The benchmark](scripts/bench.mjs) measures process startup through the first mapped file separately from edits sent to an already running mapper. It includes framing, JSON serialization, pipe I/O, and parsing the reply. Each warm sample changes the input. To compare against a previous executable on the same files, run `node scripts/bench.mjs /path/to/executable` from the same directory.

## Where the approximation ends

- The virtual TypeScript is for checking only. It replaces literal values and may repeat an assignment target. A bundler must send the original source through TypeGPU's normal transform to execute it. The prototype adds no loader and leaves existing `.ts` files and the workspace's `tsover` setup alone.
- Type annotations are erased at runtime. Use a schema constructor or a fixed `tgpu.fn` signature to force a conversion. The mapper models result types, including implicit casts, without reproducing cast warnings, numeric range checks, constant folding, or every boolean conversion.
- Automatic generic signatures cover simple parameters spelled `number`, `vecBase`, or explicit unions of known scalar or vector types. Existing generics, explicit return annotations, destructuring, and optional, default or rest parameters retain their declared signatures. The [scalar analysis](src/scalars.ts) simplifies arithmetic on `number` parameters and local bindings in the outer function body. Nested scopes and expressions whose types cannot be established locally can still show conditional types. TypeScript checks a shared generic body once. It can reject operations that would work for particular callers, and it can infer unions for multiple returns where TypeGPU requires a single compatible type.
- Plain captured numbers can lack a schema. Scalar inference for `min` and `max` beyond three arguments is approximate. `arrayLength` assumes runtime-sized arrays. Standard library detection uses direct named or namespace imports, including aliases. Shadowing, re-exports, and some entry-point inputs can lose precision.
- A fatal Oxc parse error temporarily falls back to the original source. Passing a type check cannot establish valid WGSL or device behavior.
