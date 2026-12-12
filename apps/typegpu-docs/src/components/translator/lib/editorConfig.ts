import type { Monaco } from '@monaco-editor/react';
import type { SandboxFiles } from '../../../utils/examples/sandboxFiles.ts';
import { setupEmbeddedTypeScript } from '../../../utils/liveEditor/setupEmbeddedTypeScript.ts';

export const LANGUAGE_MAP: Record<string, string> = {
  wgsl: 'wgsl',
  glsl: 'cpp',
  hlsl: 'cpp',
  metal: 'cpp',
  spirv: 'plaintext',
  'spirv-asm': 'plaintext',
};

const baseEditorOptions = {
  minimap: { enabled: false },
  fontSize: 14,
  fontFamily: '"JetBrains Mono", monospace',
  wordWrap: 'off' as const,
  scrollBeyondLastLine: false,
  automaticLayout: true,
  tabSize: 2,
  renderWhitespace: 'selection' as const,
  lineNumbers: 'on' as const,
  folding: true,
  bracketPairColorization: { enabled: true },
  fixedOverflowWidgets: true,
} as const;

export const editableEditorOptions = {
  ...baseEditorOptions,
  readOnly: false,
};

export const readOnlyEditorOptions = {
  ...baseEditorOptions,
  readOnly: true,
};

export const setupMonacoEditor = (sandboxFiles: SandboxFiles) => (monaco: Monaco) =>
  setupEmbeddedTypeScript(monaco, sandboxFiles, { tsover: false });
