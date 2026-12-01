// @ts-nocheck -- language.typescript is deprecated, but its replacement is not yet exported
import { languages } from 'tsover-monaco-editor';

export const tsnotoverCompilerOptions: languages.typescript.CompilerOptions = {
  target: languages.typescript.ScriptTarget.ESNext,
  allowNonTsExtensions: true,
  strict: true,
  esModuleInterop: true,
  module: languages.typescript.ModuleKind.ESNext,
  // Bundler resolution follows each package's `exports` and falls back to `@types/*`,
  // see `setupEmbeddedTypeScript.ts`. Monaco's `ModuleResolutionKind` enum predates it.
  moduleResolution: 100 /* ModuleResolutionKind.Bundler */,
  // Examples import their local files as `./file.ts`
  allowImportingTsExtensions: true,
  noEmit: true,
  skipLibCheck: true,
  exactOptionalPropertyTypes: true,
  jsx: languages.typescript.JsxEmit.React,
  lib: ['dom', 'es2021'],
};

export const tsoverCompilerOptions: languages.typescript.CompilerOptions = {
  ...tsnotoverCompilerOptions,
  lib: [...tsnotoverCompilerOptions.lib, 'tsover'],
};
