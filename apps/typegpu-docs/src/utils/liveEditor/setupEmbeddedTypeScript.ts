import type { Monaco } from '@monaco-editor/react';
import type { SandboxFiles } from '../examples/sandboxFiles.ts';
import { createEditorTypeEnvironment } from './embeddedTypeScript.ts';

/** Hands the sandbox files and compiler options to Monaco's TypeScript worker. */
export function setupEmbeddedTypeScript(
  monaco: Monaco,
  files: SandboxFiles,
  options: { tsover: boolean },
) {
  const tsDefaults = monaco.languages.typescript.typescriptDefaults;
  const { extraLibs, compilerOptions } = createEditorTypeEnvironment(files, options);

  for (const { content, filePath } of extraLibs) {
    // A no-op when the same file was already added with the same content
    tsDefaults.addExtraLib(content, filePath);
  }

  tsDefaults.setCompilerOptions(compilerOptions);
}
