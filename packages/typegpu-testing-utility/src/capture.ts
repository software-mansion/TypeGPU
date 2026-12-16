import {
  UnknownData,
  WgslGenerator,
  type Snippet,
  dualImpl,
  resolveWithGenerator,
  isResolved,
  flattenWgsl,
  createFlattenState,
  withValue,
  type wgsir,
} from 'typegpu/~internal';
import * as tinyest from 'tinyest';
import type { TgpuFn } from 'typegpu';

const { NodeTypeCatalog: NODE } = tinyest;

export class CapturingGenerator extends WgslGenerator {
  public capturedSnippets: Snippet[] = [];

  protected _expression(expression: tinyest.Expression): Snippet {
    if (Array.isArray(expression) && expression[0] === NODE.call) {
      const [_, calleeNode, argNodes] = expression;
      const callee = this._expression(calleeNode);
      if (callee.value === CAPTURE) {
        const snippet = this._expression(argNodes[0]);
        this.capturedSnippets.push(snippet);
        return snippet;
      }
    }
    return super._expression(expression);
  }
}

export const CAPTURE = dualImpl({
  name: 'CAPTURE',
  signature: (arg) => ({ argTypes: [arg], returnType: arg }),
  normalImpl: <T>(expr: T): T => expr,
  codegenImpl: (ctx, [expr]) => ctx.resolveSnippet(expr).value,
  sideEffects: false,
});

/**
 * The WGSL that a node extracted from `module` flattens to, with the same names it gets in the
 * module's code.
 */
function flattenInModule(node: wgsir.Node, module: wgsir.Module): string {
  const { code, declarations } = flattenWgsl(
    { ...module, template: [node] },
    createFlattenState('strict'),
  );
  // The template is placed right after the declarations
  return code.slice(declarations.map((decl) => decl.code).join('\n\n').length);
}

/**
 * Snippets passed to `CAPTURE`, with the IR of runtime values flattened to WGSL.
 */
export function captureSnippets(fn: TgpuFn | (() => unknown)): Snippet[] {
  const generator = new CapturingGenerator();

  const { module } = resolveWithGenerator([fn], generator);

  return generator.capturedSnippets.map((snippet) =>
    isResolved(snippet) ? withValue(flattenInModule(snippet.value, module), snippet) : snippet,
  );
}

export function simplifyType(snippet: Snippet) {
  return {
    value: snippet.value,
    dataType: snippet.dataType === UnknownData ? 'UnknownData' : snippet.dataType.type,
    origin: snippet.origin,
    possibleSideEffects: snippet.possibleSideEffects,
  };
}
