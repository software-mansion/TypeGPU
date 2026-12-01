/**
 * Type-checks the code shown in the docs' code editors (every example, in both tsover modes, and
 * the translator's default program) and fails on any error. The editors are read-only and Monaco
 * doesn't render diagnostics there, so without this check, errors (and types that silently became
 * `any`) go unnoticed.
 *
 * Nothing about the editors' setup is copied here: the sandbox files and compiler options come from
 * the same functions that `CodeEditor.tsx` uses, and type-checking runs in the same TypeScript
 * worker (and TypeScript build) that Monaco runs in the browser.
 *
 * Run with `pnpm --filter typegpu-docs test:editor-types`, which generates the `.tsnotover.ts`
 * files first.
 */
import { createStore } from 'jotai';
import {
  type MirrorModel,
  TypeScriptWorker,
} from 'tsover-monaco-editor/esm/vs/language/typescript/tsWorker.js';
import type { Diagnostic, LanguageService } from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_TGSL,
  TRANSLATOR_TGSL_PATH,
} from '../../src/components/translator/lib/constants.ts';
import { tsContentLazy, tsnotoverContentLazy } from '../../src/examples/importers.ts';
import { type SandboxFiles, sandboxFilesAtom } from '../../src/utils/examples/sandboxFiles.ts';
import { createEditorTypeEnvironment } from '../../src/utils/liveEditor/embeddedTypeScript.ts';

const MODULE_NOT_FOUND_CODES = new Set([
  2307, // Cannot find module 'x' or its corresponding type declarations.
  2792, // Cannot find module 'x'. Did you mean to set the 'moduleResolution' option to 'nodenext'...
  7016, // Could not find a declaration file for module 'x'.
]);

const MISSING_TYPES_HINT =
  'If a module has no types in the editor, expose its package by adding it to the globs in ' +
  'src/utils/examples/sandboxFiles.ts.';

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

/** One line per error: `<file>:<line>:<column> TS<code> <message>` */
function formatErrors(languageService: LanguageService, models: MirrorModel[]): string[] {
  return models.flatMap((model) => {
    const content = model.getValue();
    return [
      ...languageService.getSyntacticDiagnostics(model.uri.toString()),
      ...languageService.getSemanticDiagnostics(model.uri.toString()),
    ]
      .filter((d) => d.category === 1 /* Error */)
      .map((d) => {
        const before = content.slice(0, d.start ?? 0).split('\n');
        const position = `${before.length}:${(before.at(-1)?.length ?? 0) + 1}`;
        return `${model.uri.path.slice(1)}:${position} TS${d.code} ${topLevelMessage(d)}`;
      });
  });
}

function errorMessage(errors: string[]): string {
  const hint = errors.some((e) => MODULE_NOT_FOUND_CODES.has(Number(/ TS(\d+) /.exec(e)?.[1])))
    ? ` ${MISSING_TYPES_HINT}`
    : '';
  return `The code editor shows type errors.${hint}`;
}

/** Example files, keyed by the `path` that `CodeEditor.tsx` gives Monaco */
let exampleFiles: { path: string; content: string; tsnotoverContent: string | undefined }[];
let sandboxFiles: SandboxFiles;

describe('code editor types', () => {
  beforeAll(async () => {
    sandboxFiles = await createStore().get(sandboxFilesAtom);

    const tsnotover = new Map(
      await Promise.all(
        Object.entries(tsnotoverContentLazy).map(
          async ([key, load]) => [key.replace('.tsnotover.', '.'), await load()] as const,
        ),
      ),
    );

    exampleFiles = await Promise.all(
      Object.entries(tsContentLazy)
        .filter(([key]) => !key.includes('.tsnotover.'))
        .map(async ([key, load]) => ({
          // '<category>/<example>/<file>', or 'common/<file>'
          path: key.slice('./'.length),
          content: await load(),
          tsnotoverContent: tsnotover.get(key),
        })),
    );

    if (tsnotover.size === 0) {
      throw new Error(
        'No .tsnotover.ts files found. Run `pnpm --filter typegpu-docs test:editor-types`, ' +
          'which generates them first.',
      );
    }
  }, 120_000);

  it('shows no errors in the examples, with tsover enabled', () => {
    const models = exampleFiles.map((f) => createModel(f.path, f.content));
    const errors = formatErrors(
      createLanguageService(sandboxFiles, models, { tsover: true }),
      models,
    );
    expect(errors, errorMessage(errors)).toEqual([]);
  });

  it('shows no errors in the examples, with tsover disabled', () => {
    // `CodeEditor.tsx` shows the tsnotover variant of a file (if there is one) under the original path
    const models = exampleFiles.map((f) => createModel(f.path, f.tsnotoverContent ?? f.content));
    const errors = formatErrors(
      createLanguageService(sandboxFiles, models, { tsover: false }),
      models,
    );
    expect(errors, errorMessage(errors)).toEqual([]);
  });

  it("shows no errors in the translator's default program", () => {
    const models = [createModel(TRANSLATOR_TGSL_PATH, DEFAULT_TGSL)];
    const errors = formatErrors(
      createLanguageService(sandboxFiles, models, { tsover: false }),
      models,
    );
    expect(errors, errorMessage(errors)).toEqual([]);
  });
});

function topLevelMessage(diagnostic: Diagnostic): string {
  return typeof diagnostic.messageText === 'string'
    ? diagnostic.messageText
    : diagnostic.messageText.messageText;
}
