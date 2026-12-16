import type * as acorn from 'acorn';
import type * as babel from '@babel/types';
import * as tinyest from 'tinyest';
import type { Context, JsNode, Transpile, Transpilers } from './types.ts';
import { extractBindingNames, parseObjectPattern } from './patterns.ts';

const { NodeTypeCatalog: NODE } = tinyest;

type SharedTranspilers = Extract<babel.Node['type'], acorn.AnyNode['type']>;

export const baseTranspilers = {
  Program(ctx, node, transpile) {
    const body = node.body[0];

    if (!body) {
      throw new Error('tgpu.fn was not implemented correctly.');
    }

    return transpile(ctx, body);
  },

  ExpressionStatement(ctx, node, transpile) {
    return transpile(ctx, node.expression);
  },

  ArrowFunctionExpression() {
    throw new Error('Arrow functions are not supported inside TGSL.');
  },

  BlockStatement(ctx, node, transpile) {
    ctx.stack.push({ declaredNames: [] });

    try {
      return [
        NODE.block,
        node.body.map((statement) => transpile(ctx, statement) as tinyest.Statement),
      ] as const;
    } finally {
      ctx.stack.pop();
    }
  },

  ReturnStatement(ctx, node, transpile) {
    return node.argument
      ? [NODE.return, transpile(ctx, node.argument) as tinyest.Expression]
      : [NODE.return];
  },

  Identifier(ctx, node) {
    if (ctx.opts.verboseNodes) {
      return [NODE.identifier, node.name];
    }
    return node.name;
  },

  ThisExpression() {
    return 'this';
  },

  BinaryExpression(ctx, node, transpile) {
    const left = transpile(ctx, node.left) as tinyest.Expression;
    const right = transpile(ctx, node.right) as tinyest.Expression;

    return [NODE.binaryExpr, left, node.operator as tinyest.BinaryOperator, right];
  },

  TemplateLiteral(ctx, node, transpile) {
    const expressions = node.expressions.map((expr) => transpile(ctx, expr) as tinyest.Expression);
    const quasis = node.quasis.map((quasi) => {
      if (quasi.value.cooked === null || quasi.value.cooked === undefined) {
        throw new Error(`Template literal contains an invalid escape sequence: ${quasi.value.raw}`);
      }
      return quasi.value.cooked;
    });
    return [NODE.templateLiteral, quasis, expressions];
  },

  LogicalExpression(ctx, node, transpile) {
    const left = transpile(ctx, node.left) as tinyest.Expression;
    const right = transpile(ctx, node.right) as tinyest.Expression;

    return [NODE.logicalExpr, left, node.operator as tinyest.LogicalOperator, right];
  },

  AssignmentExpression(ctx, node, transpile) {
    if (node.left.type === 'ObjectPattern' || node.left.type === 'ArrayPattern') {
      throw new Error('Destructuring assignments are not supported.');
    }

    const left = transpile(ctx, node.left) as tinyest.Expression;
    const right = transpile(ctx, node.right) as tinyest.Expression;

    return [NODE.assignmentExpr, left, node.operator as tinyest.AssignmentOperator, right];
  },

  UnaryExpression(ctx, node, transpile) {
    const wgslOp = node.operator;
    const argument = transpile(ctx, node.argument) as tinyest.Expression;

    return [NODE.unaryExpr, wgslOp, argument] as tinyest.UnaryExpression;
  },

  MemberExpression(ctx, node, transpile) {
    const object = transpile(ctx, node.object) as tinyest.Expression;

    // If the property is computed, it could potentially be an external identifier.
    if (node.computed) {
      const property = transpile(ctx, node.property) as tinyest.Expression;
      return [NODE.indexAccess, object, property];
    }

    // If the property is not computed, we don't want to register identifiers as external.
    ctx.ignoreExternalDepth++;
    const property = transpile(ctx, node.property) as tinyest.Identifier;
    ctx.ignoreExternalDepth--;

    return [NODE.memberAccess, object, property];
  },

  UpdateExpression(ctx, node, transpile) {
    const operator = node.operator;
    const argument = transpile(ctx, node.argument) as tinyest.Expression;

    if (node.prefix) {
      throw new Error('Prefix update expressions are not supported in WGSL.');
    }

    return [NODE.postUpdate, operator, argument];
  },

  ConditionalExpression(ctx, node, transpile) {
    const test = transpile(ctx, node.test) as tinyest.Expression;
    const consequent = transpile(ctx, node.consequent) as tinyest.Expression;
    const alternative = transpile(ctx, node.alternate) as tinyest.Expression;

    return [NODE.conditionalExpr, test, consequent, alternative];
  },

  CallExpression(ctx, node, transpile) {
    const callee = transpile(ctx, node.callee) as tinyest.Expression;
    const args = node.arguments.map((argument) => transpile(ctx, argument) as tinyest.Expression);

    return [NODE.call, callee, args];
  },

  ArrayExpression(ctx, node, transpile) {
    return [
      NODE.arrayExpr,
      node.elements.map((element) => {
        if (!element || element.type === 'SpreadElement') {
          throw new Error('Spread elements are not supported in TGSL.');
        }
        return transpile(ctx, element) as tinyest.Expression;
      }),
    ];
  },

  ObjectPattern(ctx, node, transpile) {
    return parseObjectPattern(node, (id) => {
      ctx.ignoreExternalDepth++;
      const binding = transpile(ctx, id) as tinyest.Identifier;
      ctx.ignoreExternalDepth--;
      return binding;
    });
  },

  VariableDeclaration(ctx, node, transpile) {
    if (node.declarations.length !== 1 || !node.declarations[0]) {
      throw new Error('Currently only one declaration in a statement is supported.');
    }

    const decl = node.declarations[0];
    let binding: tinyest.Identifier | tinyest.ObjectPattern;
    if (decl.id.type === 'Identifier') {
      ctx.ignoreExternalDepth++;
      binding = transpile(ctx, decl.id) as tinyest.Identifier;
      ctx.ignoreExternalDepth--;
    } else if (decl.id.type === 'ObjectPattern') {
      binding = transpile(ctx, decl.id) as tinyest.ObjectPattern;
    } else {
      throw new Error(`Unsupported binding pattern: ${decl.id.type}`);
    }

    ctx.stack[ctx.stack.length - 1]?.declaredNames.push(...extractBindingNames(binding));

    const init = decl.init ? (transpile(ctx, decl.init) as tinyest.Expression) : undefined;

    if (node.kind === 'var') {
      throw new Error('`var` declarations are not supported.');
    }

    if (node.kind === 'const') {
      return init !== undefined ? [NODE.const, binding, init] : [NODE.const, binding];
    }

    return init !== undefined ? [NODE.let, binding, init] : [NODE.let, binding];
  },

  IfStatement(ctx, node, transpile) {
    const test = transpile(ctx, node.test) as tinyest.Expression;
    const consequent = transpile(ctx, node.consequent) as tinyest.Statement;
    const alternate = node.alternate
      ? (transpile(ctx, node.alternate) as tinyest.Statement)
      : undefined;

    return alternate ? [NODE.if, test, consequent, alternate] : [NODE.if, test, consequent];
  },

  ForStatement(ctx, node, transpile) {
    if (
      node.init?.type === 'VariableDeclaration' &&
      node.init.declarations.some((declaration) => declaration.id.type === 'ObjectPattern')
    ) {
      throw new Error('Object destructuring in for loop initializers is not supported.');
    }

    ctx.stack.push({ declaredNames: [] });

    const init = node.init ? (transpile(ctx, node.init) as tinyest.Statement) : null;
    const condition = node.test ? (transpile(ctx, node.test) as tinyest.Expression) : null;
    const update = node.update ? (transpile(ctx, node.update) as tinyest.Statement) : null;
    const body = transpile(ctx, node.body) as tinyest.Statement;

    ctx.stack.pop();

    return [NODE.for, init, condition, update, body];
  },

  WhileStatement(ctx, node, transpile) {
    const condition = transpile(ctx, node.test) as tinyest.Expression;
    const body = transpile(ctx, node.body) as tinyest.Statement;

    return [NODE.while, condition, body];
  },

  ForOfStatement(ctx, node, transpile) {
    if (
      node.left.type === 'ObjectPattern' ||
      (node.left.type === 'VariableDeclaration' &&
        node.left.declarations.some((declaration) => declaration.id.type === 'ObjectPattern'))
    ) {
      throw new Error('Object destructuring in for...of loops is not supported.');
    }

    ctx.stack.push({ declaredNames: [] });

    const loopVar = transpile(ctx, node.left) as tinyest.Const | tinyest.Let;
    const iterable = transpile(ctx, node.right) as tinyest.Expression;
    const body = transpile(ctx, node.body) as tinyest.Statement;

    ctx.stack.pop();

    return [NODE.forOf, loopVar, iterable, body];
  },

  ContinueStatement() {
    return [NODE.continue];
  },

  BreakStatement() {
    return [NODE.break];
  },

  SwitchStatement(ctx, node, transpile) {
    const discriminant = transpile(ctx, node.discriminant) as tinyest.Expression;

    ctx.stack.push({ declaredNames: [] });
    const cases = node.cases.map((c) => {
      const test = c.test ? (transpile(ctx, c.test) as tinyest.Expression) : null;
      const consequent = c.consequent.map((s) => transpile(ctx, s) as tinyest.Statement);

      return [test, consequent] as const;
    });
    ctx.stack.pop();

    return [NODE.switch, discriminant, cases];
  },
} satisfies Pick<Transpilers<JsNode>, SharedTranspilers>;

export function transpileAcornProperty(
  ctx: Context,
  node: acorn.Property,
  transpile: Transpile<acorn.AnyNode>,
): tinyest.ObjectProperty {
  if (node.computed) {
    const key = transpile(ctx, node.key) as tinyest.Expression;
    const value = transpile(ctx, node.value) as tinyest.Expression;

    return [key, value, true];
  }

  if (
    (node.key.type !== 'Identifier' && node.key.type !== 'Literal') ||
    (node.key.type === 'Literal' && (node.key.raw === null || node.key.regex))
  ) {
    throw new Error(`Unsupported non-computed object property key.`);
  }

  const key = node.key.type === 'Identifier' ? node.key.name : String(node.key.value);
  const value = transpile(ctx, node.value) as tinyest.Expression;
  return [key, value, false];
}

const acornSpecificTranspilers = {
  Literal(ctx, node) {
    if (node.regex) {
      throw new Error('Regular expression literals are not representable in WGSL.');
    }
    if (node.raw === 'null') {
      return [NODE.nullLiteral];
    }
    if (typeof node.value === 'boolean') {
      if (ctx.opts.verboseNodes) {
        return [NODE.booleanLiteral, node.value];
      }
      return node.value;
    }
    if (typeof node.value === 'string') {
      return [NODE.stringLiteral, node.value];
    }
    if (node.bigint) {
      console.warn('BigInt literals are represented as numbers - loss of precision may occur.');
    }
    return [NODE.numericLiteral, String(Number(node.value))];
  },

  ObjectExpression(ctx, node, transpile) {
    const objectProperties = node.properties.map((prop) => {
      // TODO: Handle SpreadElement
      if (prop.type === 'SpreadElement') {
        throw new Error('Spread elements are not supported in TGSL.');
      }

      // TODO: Handle Object method
      if (prop.method) {
        throw new Error('Object method elements are not supported in TGSL.');
      }

      return transpileAcornProperty(ctx, prop, transpile);
    });

    if (objectProperties.some((prop) => /* computed */ prop[2])) {
      return [NODE.objectExpr, objectProperties] as tinyest.ObjectExpression;
    }

    const obj: Record<string, tinyest.Expression> = {};
    const seenKeys = new Set<string>();

    for (const prop of objectProperties) {
      const key = prop[0] as string;
      if (seenKeys.has(key)) {
        throw new Error(`Duplicate object property key: '${key}'.`);
      }
      seenKeys.add(key);
      obj[key] = /* value */ prop[1];
    }

    return [NODE.objectExpr, obj] as tinyest.ObjectExpression;
  },
} satisfies Transpilers<acorn.AnyNode>;

export const acornTranspilers = {
  ...(baseTranspilers as Pick<Transpilers<acorn.AnyNode>, SharedTranspilers>),
  ...acornSpecificTranspilers,
} satisfies Transpilers<acorn.AnyNode>;

const tsFallthrough = (
  ctx: Context,
  node: { expression: babel.Expression },
  transpile: Transpile<babel.Node>,
) => {
  return transpile(ctx, node.expression);
};

export function transpileBabelObjectProperty(
  ctx: Context,
  node: babel.ObjectProperty,
  transpile: Transpile<babel.Node>,
): tinyest.ObjectProperty {
  if (node.computed) {
    const key = transpile(ctx, node.key) as tinyest.Expression;
    const value = transpile(ctx, node.value) as tinyest.Expression;

    return [key, value, true];
  }

  let key: string;
  switch (node.key.type) {
    case 'Identifier':
      key = node.key.name;
      break;
    case 'StringLiteral':
    case 'NumericLiteral':
    case 'BigIntLiteral':
      key = String(node.key.value);
      break;
    default:
      throw new Error(`Unsupported non-computed object property key.`);
  }

  const value = transpile(ctx, node.value) as tinyest.Expression;
  return [key, value, false];
}

const babelSpecificTranspilers = {
  NumericLiteral(_ctx, node) {
    return [NODE.numericLiteral, String(node.value)];
  },

  BigIntLiteral(_ctx, node) {
    console.warn('BigInt literals are represented as numbers - loss of precision may occur.');
    return [NODE.numericLiteral, String(Number(node.value))];
  },

  BooleanLiteral(ctx, node) {
    if (ctx.opts.verboseNodes) {
      return [NODE.booleanLiteral, node.value];
    }
    return node.value;
  },

  StringLiteral(_ctx, node) {
    return [NODE.stringLiteral, node.value];
  },

  NullLiteral() {
    return [NODE.nullLiteral];
  },

  ObjectExpression(ctx, node, transpile) {
    const objectProperties = node.properties.map((prop) => {
      // TODO: Handle SpreadElement
      if (prop.type === 'SpreadElement') {
        throw new Error('Spread elements are not supported in TGSL.');
      }
      // TODO: Handle Object method
      if (prop.type === 'ObjectMethod') {
        throw new Error('Object method elements are not supported in TGSL.');
      }

      return transpileBabelObjectProperty(ctx, prop, transpile);
    });

    if (objectProperties.some((prop) => /* computed */ prop[2])) {
      return [NODE.objectExpr, objectProperties] as tinyest.ObjectExpression;
    }

    const obj: Record<string, tinyest.Expression> = {};
    const seenKeys = new Set<string>();

    for (const prop of objectProperties) {
      const key = prop[0] as string;
      if (seenKeys.has(key)) {
        throw new Error(`Duplicate object property key: '${key}'.`);
      }
      seenKeys.add(key);
      obj[key] = /* value */ prop[1];
    }

    return [NODE.objectExpr, obj] as tinyest.ObjectExpression;
  },

  TSAsExpression: tsFallthrough,
  TSSatisfiesExpression: tsFallthrough,
  TSNonNullExpression: tsFallthrough,
} satisfies Transpilers<babel.Node>;

export const babelTranspilers = {
  ...(baseTranspilers as Pick<Transpilers<babel.Node>, SharedTranspilers>),
  ...babelSpecificTranspilers,
} satisfies Transpilers<babel.Node>;
