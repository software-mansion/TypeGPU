import type { Node } from 'oxc-parser';
import type { Flavor } from 'tsflavor';
import { transform } from './transform.ts';

function insert(start: number, text: string) {
  return { start, end: start, text };
}

function unwrap(node: Node): Node {
  if (
    (node.type === 'ExportNamedDeclaration' || node.type === 'ExportDefaultDeclaration') &&
    node.declaration
  )
    return unwrap(node.declaration);
  if (
    node.type === 'VariableDeclaration' &&
    node.declarations.length === 1 &&
    node.declarations[0]?.init
  )
    return unwrap(node.declarations[0].init);
  if (node.type === 'ParenthesizedExpression' || node.type === 'ExpressionStatement')
    return unwrap(node.expression);
  return node;
}

const typegpu: Flavor = {
  expand(node) {
    const fn = unwrap(node);
    if (
      (fn.type !== 'FunctionDeclaration' &&
        fn.type !== 'FunctionExpression' &&
        fn.type !== 'ArrowFunctionExpression') ||
      !fn.body
    )
      throw new Error('Expected a function, arrow or a single function binding');
    if (fn.async || fn.generator) throw new Error('Shaders must be synchronous and cannot yield');
    const { body } = fn;
    if (body.type === 'BlockStatement') {
      for (const statement of body.body) {
        if (statement.type !== 'ExpressionStatement' || statement.directive == null) break;
        if (statement.directive === 'use gpu') return [];
      }
      return [insert(body.start + 1, " 'use gpu'; ")];
    }
    return [insert(body.start, "{ 'use gpu'; return "), insert(body.end, '; }')];
  },
  project(source, { lang }) {
    return transform(source, lang);
  },
};

export default typegpu;
