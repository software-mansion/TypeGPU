// The TypeScript worker that the example code editor runs, used by `example-editor-types.test.ts`
// to type-check examples in Node. `tsover-monaco-editor` doesn't ship types for this entry point.
declare module 'tsover-monaco-editor/esm/vs/language/typescript/tsWorker.js' {
  import type { LanguageService } from 'typescript';
  import type { typescript } from 'tsover-monaco-editor';

  export interface MirrorModel {
    readonly uri: { readonly path: string; toString(skipEncoding?: boolean): string };
    readonly version: number;
    getValue(): string;
  }

  export class TypeScriptWorker {
    constructor(
      ctx: { getMirrorModels(): MirrorModel[] },
      createData: {
        compilerOptions: typescript.CompilerOptions;
        extraLibs: Record<string, { content: string; version: number }>;
      },
    );
    getLanguageService(): LanguageService;
  }
}
