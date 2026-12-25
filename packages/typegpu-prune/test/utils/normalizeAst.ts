/** Compares functions by their syntax tree, ignoring what has no meaning at runtime */

import * as parser from '@babel/parser';
import * as t from '@babel/types';

const META = new Set([
  'type',
  'start',
  'end',
  'loc',
  'range',
  'extra',
  'leadingComments',
  'trailingComments',
  'innerComments',
  // The root of parseExpression() has these
  'comments',
  'errors',
  'shorthand',
  'typeAnnotation',
  'returnType',
  'typeParameters',
  'typeArguments',
  'superTypeParameters',
  'optional',
  'definite',
  'declare',
  'expression',
  'accessibility',
]);

const BODIES: Record<string, string[]> = {
  IfStatement: ['consequent', 'alternate'],
  ForStatement: ['body'],
  ForInStatement: ['body'],
  ForOfStatement: ['body'],
  WhileStatement: ['body'],
  DoWhileStatement: ['body'],
};

const isNode = (value: unknown): value is t.Node =>
  typeof value === 'object' && value !== null && typeof (value as t.Node).type === 'string';

/** Declarations without a value: types only. Enums and namespaces have one, so they aren't here */
const isTypeOnly = (node: t.Node) =>
  t.isTSTypeAliasDeclaration(node) ||
  t.isTSInterfaceDeclaration(node) ||
  t.isTSDeclareFunction(node);

/** A tree to compare or to show the difference of. Equal trees mean functions that do the same */
export function normalizeAst(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node
      .filter((item) => !isNode(item) || !isTypeOnly(item))
      .map((item) => normalizeAst(item));
  }
  if (!isNode(node)) {
    // Numbers are compared by value, and -0 is an unary minus
    return typeof node === 'bigint' ? `${node}n` : node;
  }
  switch (node.type) {
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
    case 'TSNonNullExpression':
    case 'TSTypeAssertion':
    case 'TSInstantiationExpression':
    case 'ParenthesizedExpression':
      return normalizeAst(node.expression);
    case 'TemplateElement':
      return ['TemplateElement', node.value.cooked];
    case 'ExpressionStatement':
      return ['ExpressionStatement', normalizeAst(node.expression)];
    default:
  }
  const result: Record<string, unknown> = { type: node.type };
  if ('optional' in node && node.type.startsWith('Optional')) {
    result.optional = node.optional;
  }
  if ('typeArguments' in node && node.type.startsWith('TS')) {
    result.ts = true;
  }
  for (const [key, value] of Object.entries(node)) {
    if (META.has(key) || value === undefined) {
      continue;
    }
    if (key === 'key' && !(node as t.ObjectProperty).computed) {
      const name = value as t.Node;
      result.key =
        t.isIdentifier(name) || t.isStringLiteral(name) || t.isNumericLiteral(name)
          ? String(t.isIdentifier(name) ? name.name : name.value)
          : normalizeAst(name);
      continue;
    }
    if (BODIES[node.type]?.includes(key) && isNode(value) && !t.isBlockStatement(value)) {
      result[key] = normalizeAst(t.blockStatement([value as t.Statement]));
      continue;
    }
    if (key === 'params' && Array.isArray(value)) {
      // `this` is only a type
      result.params = normalizeAst(value.filter((p) => !t.isIdentifier(p, { name: 'this' })));
      continue;
    }
    result[key] = normalizeAst(value);
  }
  // Fields that some ways of making a node leave out
  for (const key of Object.keys(result)) {
    if (result[key] === null || result[key] === false) {
      delete result[key];
    }
  }
  return result;
}

export function parseExpression(code: string): t.Expression {
  return parser.parseExpression(code, { sourceType: 'module' });
}

/** Where two normalized trees first differ */
export function diffAst(a: unknown, b: unknown, path = ''): string | undefined {
  if (Object.is(a, b)) {
    return undefined;
  }
  if (typeof a === 'object' && typeof b === 'object' && a !== null && b !== null) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const found = diffAst(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
        `${path}.${key}`,
      );
      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  }
  const show = (value: unknown) => JSON.stringify(value)?.slice(0, 80) ?? 'nothing';
  return `${path}: ${show(a)} became ${show(b)}`;
}
