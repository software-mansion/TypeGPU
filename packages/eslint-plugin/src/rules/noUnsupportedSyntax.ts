import type { TSESTree } from '@typescript-eslint/utils';
import { enhanceRule } from '../enhanceRule.ts';
import { directiveTracking } from '../enhancers/directiveTracking.ts';
import { createRule } from '../ruleCreator.ts';

export const noUnsupportedSyntax = createRule({
  name: 'no-unsupported-syntax',
  meta: {
    type: 'problem',
    docs: {
      description: `Disallow JS syntax that will not be parsed into valid WGSL.`,
    },
    messages: {
      unexpected:
        "'{{snippet}}' will not parse into valid WGSL because it uses unsupported syntax: {{syntax}}.",
    },
    schema: [],
  },
  defaultOptions: [],

  create: enhanceRule({ directives: directiveTracking }, (context, state) => {
    const { directives } = state;

    function report(node: TSESTree.Node, syntax: string) {
      context.report({
        node,
        messageId: 'unexpected',
        data: { snippet: context.sourceCode.getText(node), syntax },
      });
    }

    function validateFunctionParameters(
      node:
        | TSESTree.ArrowFunctionExpression
        | TSESTree.FunctionExpression
        | TSESTree.FunctionDeclaration,
    ) {
      if (directives.getEnclosingTypegpuFunction() !== node) {
        return;
      }

      for (const parameter of node.params) {
        if (
          parameter.type !== 'Identifier' &&
          parameter.type !== 'ObjectPattern' &&
          parameter.type !== 'ArrayPattern' && // Unsupported, reported by ArrayPattern visitor
          parameter.type !== 'AssignmentPattern' && // Unsupported, reported by AssignmentPattern visitor
          parameter.type !== 'RestElement' // Unsupported, reported by RestElement visitor
        ) {
          report(parameter, 'unsupported function parameter binding pattern');
        }
      }
    }

    return {
      ArrayPattern(node) {
        if (!directives.getEnclosingTypegpuFunction()) {
          return;
        }

        // The outer pattern reports unsupported nested destructuring
        if (hasEnclosingArrayOrRestPattern(node)) {
          return;
        }

        report(node, 'array destructuring');
      },

      ArrowFunctionExpression(node) {
        validateFunctionParameters(node);
        if (directives.getDirectiveStack().at(-2)?.directives.includes('use gpu')) {
          report(node, 'arrow function');
        }
      },

      AssignmentExpression(node) {
        if (!directives.getEnclosingTypegpuFunction()) {
          return;
        }
        if (unsupportedAssignmentOps.includes(node.operator)) {
          report(node, `assignment expression '${node.operator}'`);
        }
      },

      AssignmentPattern(node) {
        const gpuFunction = directives.getEnclosingTypegpuFunction();
        if (!gpuFunction) {
          return;
        }
        report(
          node,
          node.parent === gpuFunction
            ? 'assignment pattern (default parameter)'
            : 'default value in destructuring',
        );
      },

      AwaitExpression(node) {
        if (!directives.getEnclosingTypegpuFunction()) {
          return;
        }
        report(node, 'await expression');
      },

      BinaryExpression(node) {
        if (!directives.getEnclosingTypegpuFunction()) {
          return;
        }
        if (unsupportedBinaryOps.includes(node.operator)) {
          report(node, `binary operator '${node.operator}'`);
        }
      },

      ChainExpression(node) {
        if (!directives.getEnclosingTypegpuFunction()) {
          return;
        }
        report(node, 'chain expression');
      },

      ClassDeclaration(node) {
        if (!directives.getEnclosingTypegpuFunction()) {
          return;
        }
        report(node, 'class declaration');
      },

      ClassExpression(node) {
        if (!directives.getEnclosingTypegpuFunction()) {
          return;
        }
        report(node, 'class expression');
      },

      DoWhileStatement(node) {
        if (!directives.getEnclosingTypegpuFunction()) {
          return;
        }
        report(node, 'do-while loop');
      },

      ForInStatement(node) {
        if (!directives.getEnclosingTypegpuFunction()) {
          return;
        }
        report(node, 'for-in loop');
      },

      FunctionDeclaration(node) {
        validateFunctionParameters(node);
        if (directives.getDirectiveStack().at(-2)?.directives.includes('use gpu')) {
          report(node, 'function declaration');
        }
      },

      FunctionExpression(node) {
        validateFunctionParameters(node);
        if (directives.getDirectiveStack().at(-2)?.directives.includes('use gpu')) {
          report(node, 'function expression');
        }
      },

      Literal(node) {
        if (!directives.getEnclosingTypegpuFunction()) {
          return;
        }
        if ('regex' in node && node.regex) {
          report(node, 'regular expression literal');
        }
      },

      LogicalExpression(node) {
        if (!directives.getEnclosingTypegpuFunction()) {
          return;
        }
        if (node.operator === '??') {
          report(node, 'nullish coalescing');
        }
      },

      NewExpression(node) {
        if (!directives.getEnclosingTypegpuFunction()) {
          return;
        }
        report(node, `'new' expression`);
      },

      ObjectPattern(node) {
        const gpuFunction = directives.getEnclosingTypegpuFunction();
        if (!gpuFunction) {
          return;
        }

        if (hasEnclosingArrayOrRestPattern(node)) {
          return;
        }

        const enclosingObjectPattern = getEnclosingObjectPattern(node);
        if (enclosingObjectPattern) {
          if (!getEnclosingObjectPattern(enclosingObjectPattern)) {
            report(node, 'nested object destructuring');
          }
        } else {
          // Unwrap default parameters (e.g. `({ a } = fallback) => {}`) so AssignmentPattern reports the default value.
          const target =
            node.parent.type === 'AssignmentPattern' && node.parent.left === node
              ? node.parent
              : node;
          const parent = target.parent;

          if (parent === gpuFunction) {
            // Supported function parameter
          } else if (
            parent.type === 'VariableDeclarator' &&
            parent.parent.type === 'VariableDeclaration'
          ) {
            const declaration = parent.parent;
            const declarationParent = declaration.parent;

            if (
              declarationParent.type === 'BlockStatement' ||
              declarationParent.type === 'SwitchCase'
            ) {
              // Supported variable declaration
            } else if (
              declarationParent.type === 'ForStatement' &&
              declarationParent.init === declaration
            ) {
              report(node, 'object destructuring in for loop initializer');
            } else if (
              declarationParent.type === 'ForOfStatement' &&
              declarationParent.left === declaration
            ) {
              report(node, 'object destructuring in for...of loop');
            } else if (declarationParent.type === 'ForInStatement' || declaration.kind === 'var') {
              // Already reported by ForInStatement / VariableDeclaration
            } else {
              report(node, 'unsupported object destructuring');
            }
          } else if (parent.type === 'AssignmentExpression' && parent.left === target) {
            report(node, 'destructuring assignment');
          } else if (parent.type === 'ForOfStatement' && parent.left === target) {
            report(node, 'object destructuring in for...of loop');
          } else if (parent.type === 'ForInStatement' || parent.type === 'CatchClause') {
            // Already reported by ForInStatement / TryStatement
          } else {
            report(node, 'unsupported object destructuring');
          }
        }

        for (const prop of node.properties) {
          if (prop.type === 'RestElement') {
            // Reported by RestElement visitor
            continue;
          }

          if (prop.computed) {
            report(prop, 'computed property in object destructuring');
          } else if (prop.key.type !== 'Identifier') {
            report(prop, 'non-identifier property key in object destructuring');
          }

          const bindingTarget =
            prop.value.type === 'AssignmentPattern' ? prop.value.left : prop.value;
          if (
            bindingTarget.type !== 'Identifier' &&
            bindingTarget.type !== 'ObjectPattern' && // Reported as nested object destructuring
            bindingTarget.type !== 'ArrayPattern' && // Reported by ArrayPattern visitor
            bindingTarget.type !== 'MemberExpression' // Only valid in destructuring assignment, already reported on the pattern
          ) {
            report(prop, 'unsupported object destructuring property');
          }
        }
      },

      RestElement(node) {
        const gpuFunction = directives.getEnclosingTypegpuFunction();
        if (!gpuFunction) {
          return;
        }

        if (hasEnclosingArrayOrRestPattern(node)) {
          return;
        }

        if (node.parent === gpuFunction) {
          report(node, 'rest parameter');
          return;
        }

        report(node, 'rest element');
      },

      SequenceExpression(node) {
        if (!directives.getEnclosingTypegpuFunction()) {
          return;
        }
        report(node, 'sequence expression (comma operator)');
      },

      SpreadElement(node) {
        if (!directives.getEnclosingTypegpuFunction()) {
          return;
        }
        report(node, 'spread element');
      },

      TemplateLiteral(node) {
        if (!directives.getEnclosingTypegpuFunction()) {
          return;
        }
        report(node, 'template literal');
      },

      ThrowStatement(node) {
        if (!directives.getEnclosingTypegpuFunction()) {
          return;
        }
        report(node, 'throw statement');
      },

      TryStatement(node) {
        if (!directives.getEnclosingTypegpuFunction()) {
          return;
        }
        report(node, 'try-catch statement');
      },

      UnaryExpression(node) {
        if (!directives.getEnclosingTypegpuFunction()) {
          return;
        }
        if (unsupportedUnaryOps.includes(node.operator)) {
          report(node, `unary operator '${node.operator}'`);
        }
      },

      UpdateExpression(node) {
        if (!directives.getEnclosingTypegpuFunction()) {
          return;
        }
        if (node.prefix) {
          report(node, 'prefix update expression');
        }
      },

      VariableDeclaration(node) {
        if (!directives.getEnclosingTypegpuFunction()) {
          return;
        }
        if (node.kind === 'var') {
          report(node, `'var' declaration`);
        }
        if (node.declarations.length > 1) {
          report(node, 'multiple variable declarations in one statement');
        }
      },

      YieldExpression(node) {
        if (!directives.getEnclosingTypegpuFunction()) {
          return;
        }
        report(node, 'yield expression');
      },
    };
  }),
});

const unsupportedAssignmentOps = ['&&=', '**=', '||=', '??='];
const unsupportedBinaryOps = ['==', '!=', 'in', 'instanceof', '|>'];
const unsupportedUnaryOps = ['+', 'typeof', 'void', 'delete'];

function hasEnclosingArrayOrRestPattern(node: TSESTree.Node): boolean {
  let current: TSESTree.Node = node;
  while (current.parent) {
    const parent = current.parent;
    if (parent.type === 'ArrayPattern' || parent.type === 'RestElement') {
      return true;
    }
    if (
      (parent.type === 'AssignmentPattern' && parent.left === current) ||
      (parent.type === 'Property' &&
        parent.value === current &&
        parent.parent.type === 'ObjectPattern') ||
      parent.type === 'ObjectPattern'
    ) {
      current = parent;
      continue;
    }
    break;
  }
  return false;
}

function getEnclosingObjectPattern(
  node: TSESTree.ObjectPattern,
): TSESTree.ObjectPattern | undefined {
  const target =
    node.parent.type === 'AssignmentPattern' && node.parent.left === node ? node.parent : node;
  if (
    target.parent.type === 'Property' &&
    target.parent.value === target &&
    target.parent.parent.type === 'ObjectPattern'
  ) {
    return target.parent.parent;
  }
  return undefined;
}
