/**
 * Type-checks the examples (and the translator's default program) the way the code editors on the
 * docs site do, to catch modules that have no types in the editor (they would silently become `any`).
 *
 * Nothing about the editor's setup is copied here: the sandbox files and compiler options come from
 * the same functions that `CodeEditor.tsx` uses, and type-checking runs in the same TypeScript
 * worker (and TypeScript build) that Monaco runs in the browser.
 */
import { createStore } from 'jotai';
import {
  type MirrorModel,
  TypeScriptWorker,
} from 'tsover-monaco-editor/esm/vs/language/typescript/tsWorker.js';
import type { Diagnostic, LanguageService } from 'typescript';
import { isTestingBuiltTypegpu } from 'typegpu-testing-utility/config';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_TGSL, TRANSLATOR_TGSL_PATH } from '../src/components/translator/lib/constants.ts';
import { tsContentLazy } from '../src/examples/importers.ts';
import { type SandboxFiles, sandboxFilesAtom } from '../src/utils/examples/sandboxFiles.ts';
import { createEditorTypeEnvironment } from '../src/utils/liveEditor/embeddedTypeScript.ts';

/**
 * Modules that examples may import even though the editor has no types for them.
 * A trailing `/*` matches every subpath. Entries that no example needs anymore fail the test.
 */
const MODULES_WITHOUT_EDITOR_TYPES: Record<string, string> = {
  // These ship types, but they import types from other packages that pnpm doesn't hoist into the
  // docs app's node_modules, so the globs in sandboxFiles.ts can't reach them
  '@loaders.gl/*':
    'its types import @loaders.gl/loader-utils, @loaders.gl/schema and @probe.gl/log',
  'onnxruntime-web/webgpu': 'its types import onnxruntime-common',
  // Not loaded yet
  '@dimforge/rapier2d-compat': 'not loaded yet',
  morphcharts: 'not loaded yet',
};

/** Diagnostics that the editor shows when it can't find (the types of) an imported module. */
const MODULE_NOT_FOUND_CODES = new Set([
  2307, // Cannot find module 'x' or its corresponding type declarations.
  2792, // Cannot find module 'x'. Did you mean to set the 'moduleResolution' option to 'nodenext'...
  7016, // Could not find a declaration file for module 'x'.
]);

const MISSING_TYPES_HINT =
  'Expose the package to the editor by adding it to the globs in src/utils/examples/sandboxFiles.ts';

interface FileDiagnostic {
  file: string;
  code: number;
  message: string;
  /** The source code that the diagnostic points at */
  snippet: string;
}

function createModel(path: string, content: string): MirrorModel {
  // Monaco turns the relative `path` given to `<Editor>` into a 'file:///' URI
  const uriPath = `/${path}`;
  return {
    uri: { path: uriPath, toString: () => `file://${uriPath}` },
    version: 1,
    getValue: () => content,
  };
}

function createLanguageService(
  files: SandboxFiles,
  models: MirrorModel[],
  options: { tsover: boolean },
): LanguageService {
  const { extraLibs, compilerOptions } = createEditorTypeEnvironment(files, options);
  return new TypeScriptWorker(
    { getMirrorModels: () => models },
    {
      compilerOptions,
      extraLibs: Object.fromEntries(
        extraLibs.map(({ content, filePath }) => [filePath, { content, version: 1 }]),
      ),
    },
  ).getLanguageService();
}

function collectErrors(languageService: LanguageService, models: MirrorModel[]): FileDiagnostic[] {
  return models.flatMap((model) => {
    const content = model.getValue();
    return [
      ...languageService.getSyntacticDiagnostics(model.uri.toString()),
      ...languageService.getSemanticDiagnostics(model.uri.toString()),
    ]
      .filter((d) => d.category === 1 /* Error */)
      .map((d) => ({
        file: model.uri.path.slice(1),
        code: d.code,
        message: topLevelMessage(d),
        snippet: content.slice(d.start ?? 0, (d.start ?? 0) + (d.length ?? 0)),
      }));
  });
}

let exampleErrors: FileDiagnostic[];
let translatorErrors: FileDiagnostic[];

// The test reads the sources of the packages, so testing against the built packages adds nothing
describe.skipIf(isTestingBuiltTypegpu())('code editor types', () => {
  beforeAll(async () => {
    const files = await createStore().get(sandboxFilesAtom);

    const exampleModels = await Promise.all(
      Object.entries(tsContentLazy)
        .filter(([key]) => !key.includes('.tsnotover.'))
        // Same as the `path` that `CodeEditor.tsx` gives Monaco ('<category>/<example>/<file>',
        // or 'common/<file>')
        .map(async ([key, getContent]) => createModel(key.slice('./'.length), await getContent())),
    );
    // `tsover` is on by default in the examples
    exampleErrors = collectErrors(
      createLanguageService(files, exampleModels, { tsover: true }),
      exampleModels,
    );

    const translatorModels = [createModel(TRANSLATOR_TGSL_PATH, DEFAULT_TGSL)];
    translatorErrors = collectErrors(
      createLanguageService(files, translatorModels, { tsover: false }),
      translatorModels,
    );
  }, 120_000);

  it('has types for every module that the examples import', () => {
    const importersBySpecifier = new Map<string, Set<string>>();
    for (const d of exampleErrors) {
      if (!MODULE_NOT_FOUND_CODES.has(d.code)) {
        continue;
      }
      const specifier = d.snippet.slice(1, -1); // stripping the quotes
      importersBySpecifier.set(
        specifier,
        (importersBySpecifier.get(specifier) ?? new Set()).add(d.file),
      );
    }

    const isAllowed = (specifier: string, pattern: string) =>
      pattern.endsWith('/*') ? specifier.startsWith(pattern.slice(0, -1)) : specifier === pattern;

    const missing = [...importersBySpecifier]
      .filter(([specifier]) =>
        Object.keys(MODULES_WITHOUT_EDITOR_TYPES).every(
          (pattern) => !isAllowed(specifier, pattern),
        ),
      )
      .map(([specifier, files]) => `'${specifier}', imported by: ${[...files].join(', ')}`)
      .toSorted();

    expect(
      missing,
      `The code editor has no types for these modules. ${MISSING_TYPES_HINT}, or, if that is ` +
        'not possible, to MODULES_WITHOUT_EDITOR_TYPES in this test',
    ).toEqual([]);

    const stale = Object.keys(MODULES_WITHOUT_EDITOR_TYPES).filter((pattern) =>
      [...importersBySpecifier.keys()].every((specifier) => !isAllowed(specifier, pattern)),
    );

    expect(
      stale,
      'These modules now have types in the code editor (or no example imports them anymore). ' +
        'Remove them from MODULES_WITHOUT_EDITOR_TYPES',
    ).toEqual([]);
  });

  it("type-checks the translator's default program", () => {
    expect(
      translatorErrors.map((d) => `TS${d.code} ${d.message}`),
      `The translator's editor shows errors in its default program. ${MISSING_TYPES_HINT}`,
    ).toEqual([]);
  });
});

function topLevelMessage(diagnostic: Diagnostic): string {
  return typeof diagnostic.messageText === 'string'
    ? diagnostic.messageText
    : diagnostic.messageText.messageText;
}
