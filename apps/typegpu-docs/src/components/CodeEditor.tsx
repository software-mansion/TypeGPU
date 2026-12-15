import { useAtomValue } from 'jotai';
import { useEffect, useState } from 'react';
import Editor, { type Monaco, type OnMount } from '@monaco-editor/react';
import catppuccinMocha from '@shikijs/themes/catppuccin-mocha';
import type { editor } from 'tsover-monaco-editor';
import { sandboxFilesAtom } from '../utils/examples/sandboxFiles.ts';
import type { ExampleCommonFile, ExampleSrcFile } from '../utils/examples/types.ts';
import { setupEmbeddedTypeScript } from '../utils/liveEditor/setupEmbeddedTypeScript.ts';

// This setup is required for tsover to work, because monaco-react won't use custom monaco without `loader.config()`
// Config docs: https://www.npmjs.com/package/@monaco-editor/react?activeTab=readme#loader-config
// Integration docs: https://github.com/microsoft/monaco-editor/blob/main/docs/integrate-esm.md
import { loader } from '@monaco-editor/react';
import * as monaco from 'tsover-monaco-editor';
// oxlint-disable-next-line import/default
import editorWorker from 'tsover-monaco-editor/esm/vs/editor/editor.worker?worker';
// oxlint-disable-next-line import/default
import jsonWorker from 'tsover-monaco-editor/esm/vs/language/json/json.worker?worker';
// oxlint-disable-next-line import/default
import cssWorker from 'tsover-monaco-editor/esm/vs/language/css/css.worker?worker';
// oxlint-disable-next-line import/default
import htmlWorker from 'tsover-monaco-editor/esm/vs/language/html/html.worker?worker';
// oxlint-disable-next-line import/default
import tsWorker from 'tsover-monaco-editor/esm/vs/language/typescript/ts.worker?worker';

self.MonacoEnvironment = {
  getWorker(_, label) {
    switch (label) {
      case 'json':
        return new jsonWorker();
      case 'css':
        return new cssWorker();
      case 'html':
        return new htmlWorker();
      case 'typescript':
      case 'javascript':
        return new tsWorker();
      default:
        return new editorWorker();
    }
  },
};

loader.config({ monaco });

const CATPPUCCIN_MOCHA_THEME = 'catppuccin-mocha';

function defineCatppuccinMochaTheme(monaco: Monaco) {
  monaco.editor.defineTheme(CATPPUCCIN_MOCHA_THEME, {
    base: 'vs-dark',
    inherit: true,
    colors: catppuccinMocha.colors,
    rules: (catppuccinMocha.tokenColors ?? []).flatMap(({ scope, settings }) => {
      const scopes = typeof scope === 'string' ? [scope] : (scope ?? []);
      return scopes.map((token) => ({
        token,
        foreground: settings.foreground,
        background: settings.background,
        fontStyle: settings.fontStyle,
      }));
    }),
  });
}

function handleEditorOnMount(editor: editor.IStandaloneCodeEditor) {
  // Folding regions in code automatically. Useful for code not strictly
  // related to TypeGPU, like UI code.
  editor.trigger(null, 'editor.foldAllMarkerRegions', {});
}

type Props = {
  language: 'typescript' | 'html';
  tsoverEnabled: boolean;
  file: ExampleSrcFile | ExampleCommonFile;
  shown: boolean;
};

export default function CodeEditor(props: Props) {
  const { language, tsoverEnabled, file, shown } = props;
  const sandboxFiles = useAtomValue(sandboxFilesAtom);
  const [theme, setTheme] = useState<'vs' | typeof CATPPUCCIN_MOCHA_THEME>('vs');

  useEffect(() => {
    const updateTheme = () => {
      setTheme(document.documentElement.dataset.theme === 'dark' ? CATPPUCCIN_MOCHA_THEME : 'vs');
    };
    updateTheme();
    const observer = new MutationObserver(updateTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);

  // Monaco needs relative paths to work correctly and '../../common/file.ts' will not do
  const path =
    'common' in file ? `common/${file.path}` : `${file.exampleKey.replace('--', '/')}/${file.path}`;

  return (
    <div className={shown ? 'h-[32rem]' : 'hidden'}>
      <Editor
        theme={theme}
        defaultLanguage={language}
        value={tsoverEnabled ? file.content : (file.tsnotoverContent ?? file.content)}
        path={path}
        beforeMount={(monaco) => {
          defineCatppuccinMochaTheme(monaco);
          if (language === 'typescript') {
            setupEmbeddedTypeScript(monaco, sandboxFiles, { tsover: tsoverEnabled });
          }
        }}
        onMount={language === 'typescript' ? (handleEditorOnMount as OnMount) : undefined}
        options={{
          fontFamily: '"JetBrains Mono", monospace',
          minimap: {
            enabled: false,
          },
          readOnly: true,
          domReadOnly: true,
        }}
      />
    </div>
  );
}
