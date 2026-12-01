// The main entry point only has types for the deprecated `languages.typescript`
import type { typescript } from 'tsover-monaco-editor/esm/vs/editor/editor.main.js';
import type { JsxEmit, ModuleKind, ModuleResolutionKind, ScriptTarget } from 'typescript';
import type { SandboxFiles } from '../examples/sandboxFiles.ts';

// This module is imported by `tests/editor-types/editor-types.check.ts`, which runs in Node, so it
// must not import Monaco at runtime (Monaco touches the DOM on import). That's why the enum values
// below are spelled out, and checked against TypeScript's own enums with `satisfies`.
type CompilerOptions = typescript.CompilerOptions;

export const tsnotoverCompilerOptions: CompilerOptions = {
  target: 99 satisfies ScriptTarget.ESNext,
  allowNonTsExtensions: true,
  strict: true,
  esModuleInterop: true,
  module: 99 satisfies ModuleKind.ESNext,
  // Bundler resolution follows each package's `exports` and falls back to `@types/*`, so the
  // sandbox files resolve like they would on disk. Monaco's `ModuleResolutionKind` enum predates
  // it, hence the cast.
  moduleResolution: 100 satisfies ModuleResolutionKind.Bundler as typescript.ModuleResolutionKind,
  // The examples import their local files as `./file.ts`
  allowImportingTsExtensions: true,
  noEmit: true,
  skipLibCheck: true,
  exactOptionalPropertyTypes: true,
  jsx: 2 satisfies JsxEmit.React,
  // Same as the docs app's own tsconfig
  lib: ['esnext', 'dom', 'dom.iterable'],
};

export const tsoverCompilerOptions: CompilerOptions = {
  ...tsnotoverCompilerOptions,
  lib: [...(tsnotoverCompilerOptions.lib ?? []), 'tsover'],
};

export interface EditorTypeEnvironment {
  /** Arguments for `typescriptDefaults.addExtraLib(content, filePath)`. */
  extraLibs: { content: string; filePath: string }[];
  /** Argument for `typescriptDefaults.setCompilerOptions(...)`. */
  compilerOptions: CompilerOptions;
}

/**
 * Places the sandbox files under `file:///node_modules/...`. Editor models live at
 * `file:///<category>/<example>/...`, so TypeScript finds the packages the same way it would
 * on disk, without an alias table.
 */
export function createEditorTypeEnvironment(
  files: SandboxFiles,
  options: { tsover: boolean },
): EditorTypeEnvironment {
  return {
    extraLibs: Object.entries(files).map(([path, content]) => ({
      content,
      filePath: `file:///${path}`,
    })),
    compilerOptions: options.tsover ? tsoverCompilerOptions : tsnotoverCompilerOptions,
  };
}
