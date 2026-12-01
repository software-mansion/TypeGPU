import type { Monaco } from '@monaco-editor/react';
import type { SandboxFiles } from '../examples/sandboxFiles.ts';
import { tsnotoverCompilerOptions, tsoverCompilerOptions } from './embeddedTypeScript.ts';

/**
 * Hands the sandbox files to Monaco's TypeScript worker under `file:///node_modules/...`.
 * Editor models live at `file:///<category>/<example>/...`, so TypeScript finds the packages
 * the same way it would on disk, without an alias table.
 */
export function setupEmbeddedTypeScript(
  monaco: Monaco,
  files: SandboxFiles,
  options: { tsover: boolean },
) {
  const tsDefaults = monaco.languages.typescript.typescriptDefaults;

  for (const [path, content] of Object.entries(files)) {
    // A no-op when the same file was already added with the same content
    tsDefaults.addExtraLib(content, `file:///${path}`);
  }

  tsDefaults.setCompilerOptions(options.tsover ? tsoverCompilerOptions : tsnotoverCompilerOptions);
}
