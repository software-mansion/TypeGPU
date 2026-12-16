import type * as tinyest from 'tinyest';
import { NodeTypeCatalog as NODE } from 'tinyest';
import { type Assertion, expect } from 'vitest';
import type { d, TgpuFn } from 'typegpu';
import {
  type Snippet,
  UnknownData,
  type Origin,
  WgslGenerator,
  type FunctionDefinitionOptions,
  resolveWithGenerator,
  type wgsir,
  isResolved,
  describeNode,
} from 'typegpu/~internal';

class ExtractingGenerator extends WgslGenerator {
  #fnDepth: number;

  returnedSnippet: Snippet | undefined;

  constructor() {
    super();
    this.#fnDepth = 0;
  }

  public functionDefinition(options: FunctionDefinitionOptions): wgsir.FnDecl {
    this.#fnDepth++;
    try {
      return super.functionDefinition(options);
    } finally {
      this.#fnDepth--;
    }
  }

  public _return(statement: tinyest.Return): wgsir.ReturnNode {
    if (this.#fnDepth === 1) {
      if (this.returnedSnippet) {
        throw new Error('Cannot inspect multiple return values');
      }
      if (statement[1] === undefined) {
        throw new Error('Cannot inspect if nothing is returned');
      }
      const expectedReturnType = this.ctx.topFunctionReturnType;
      this.returnedSnippet = expectedReturnType
        ? this._expressionWithTypeConversion(statement[1], expectedReturnType)
        : this._expression(statement[1]);
      return super._return([NODE.return]);
    }

    // Proceed as usual
    return super._return(statement);
  }
}

export function extractSnippetFromFn(cb: TgpuFn | (() => unknown)): Snippet {
  const generator = new ExtractingGenerator();

  resolveWithGenerator([cb], generator);

  if (!generator.returnedSnippet) {
    throw new Error('Something must be returned to be inspected');
  }

  return generator.returnedSnippet;
}

export function expectSnippetOf(
  cb: () => unknown,
): Assertion<[unknown, d.BaseData | UnknownData, Origin]> {
  const snippet = extractSnippetFromFn(cb);
  // IR is compared by its WGSL-like description, spelled with name hints
  const value = isResolved(snippet) ? describeNode(snippet.value) : snippet.value;
  return expect([value, snippet.dataType, snippet.origin]);
}

export function expectDataTypeOf(cb: () => unknown): Assertion<d.BaseData | UnknownData> {
  return expect<d.BaseData | UnknownData>(extractSnippetFromFn(cb).dataType);
}

export function expectSideEffects(cb: () => unknown): Assertion<boolean> {
  return expect<boolean>(extractSnippetFromFn(cb).possibleSideEffects);
}
