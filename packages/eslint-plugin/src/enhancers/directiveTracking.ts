import type { TSESTree } from '@typescript-eslint/utils';
import type { RuleListener } from '@typescript-eslint/utils/ts-eslint';
import type { RuleEnhancer } from '../enhanceRule.ts';

export type FunctionNode =
  | TSESTree.FunctionDeclaration
  | TSESTree.FunctionExpression
  | TSESTree.ArrowFunctionExpression;

export type DirectiveData = {
  /** Nested arrow functions are a part of the 'use gpu' function around them */
  getEnclosingTypegpuFunction: () => FunctionNode | undefined;
  /** Same as above, but starts the search outside of the current function */
  getOuterTypegpuFunction: () => FunctionNode | undefined;
};

type StackEntry = { node: FunctionNode; directives: string[] };

/**
 * A RuleEnhancer that tracks whether the current node is inside a 'use gpu' function.
 *
 * @privateRemarks
 * Should the need arise, the API could be updated to expose:
 * - a list of directives of the current function,
 * - directives of other visited functions,
 * - top level directives.
 */
export const directiveTracking: RuleEnhancer<DirectiveData> = () => {
  const stack: StackEntry[] = [];

  const visitors: RuleListener = {
    FunctionDeclaration(node) {
      stack.push({ node, directives: getDirectives(node) });
    },
    FunctionExpression(node) {
      stack.push({ node, directives: getDirectives(node) });
    },
    ArrowFunctionExpression(node) {
      stack.push({ node, directives: getDirectives(node) });
    },

    'FunctionDeclaration:exit'() {
      stack.pop();
    },
    'FunctionExpression:exit'() {
      stack.pop();
    },
    'ArrowFunctionExpression:exit'() {
      stack.pop();
    },
  };

  return {
    visitors,
    state: {
      getEnclosingTypegpuFunction: () => findTypegpuFunction(stack),
      getOuterTypegpuFunction: () => findTypegpuFunction(stack.slice(0, -1)),
    },
  };
};

function findTypegpuFunction(stack: StackEntry[]): FunctionNode | undefined {
  const boundary = stack.findLast(
    ({ node, directives }) =>
      directives.includes('use gpu') || node.type !== 'ArrowFunctionExpression',
  );
  return boundary?.directives.includes('use gpu') ? boundary.node : undefined;
}

function getDirectives(
  node:
    | TSESTree.FunctionDeclaration
    | TSESTree.FunctionExpression
    | TSESTree.ArrowFunctionExpression,
): string[] {
  const body = node.body;
  if (body.type !== 'BlockStatement') {
    return [];
  }

  const directives: string[] = [];
  for (const statement of body.body) {
    if (statement.type === 'ExpressionStatement' && statement.directive) {
      directives.push(statement.directive);
    } else {
      break;
    }
  }

  return directives;
}
