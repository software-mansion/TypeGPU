/** Turns a JS (or TS) function into the IR. Unlike tinyest-for-wgsl, it covers what CPU code uses */

import * as t from '@babel/types';
import { NodeTypeCatalog as N } from 'tinyest';
import {
  type Expr,
  type Func,
  FuncFlag,
  JsNodeTypeCatalog as J,
  type ObjectMember,
  type Pattern,
  type Stmt,
} from './nodes.ts';

export class UnsupportedSyntaxError extends Error {
  readonly node: t.Node;
  constructor(what: string, node: t.Node) {
    super(what);
    this.node = node;
  }
}

export interface FromJsOptions {
  /** The capture an identifier refers to, if it refers to something outside of the function */
  captured(node: t.Identifier): string | undefined;
  /** The capture a member access as a whole refers to, such as `d.vec3f` of an imported `d` */
  capturedMember(node: t.MemberExpression): string | undefined;
  /**
   * What a call can be replaced with, when all or some of it can be evaluated at build time:
   * a capture, and the arguments left to call it with
   */
  fold(node: t.CallExpression): { captured: string; rest?: t.Expression } | undefined;
  /**
   * What a call stands for, if it's one that only matters at build time: `runtime(fn)` is `fn`,
   * and `runtime.init(fn)` is `fn()`
   */
  unwrapCall(node: t.CallExpression): t.Expression | undefined;
  /** For a function that runs on the GPU, what makes it at build time, and the variables that needs */
  gpuFunction?(node: t.Node): { captured: string; uses: string[] } | undefined;
}

/** Statements that leave nothing behind. Enums and namespaces do, so they aren't among them */
function isTypeOnly(node: t.Statement): boolean {
  return (
    t.isTSTypeAliasDeclaration(node) ||
    t.isTSInterfaceDeclaration(node) ||
    t.isTSDeclareFunction(node) ||
    ('declare' in node && node.declare === true)
  );
}

export function functionToIR(
  fn: t.ArrowFunctionExpression | t.FunctionExpression | t.FunctionDeclaration | t.ObjectMethod,
  options: FromJsOptions,
): Func {
  /** How many functions with a `this` of their own there are around, which arrows aren't */
  let owners = 0;
  const unsupported = (what: string, node: t.Node): never => {
    throw new UnsupportedSyntaxError(what, node);
  };

  const func = (
    node: t.ArrowFunctionExpression | t.FunctionExpression | t.FunctionDeclaration | t.ObjectMethod,
  ): Func => {
    if (node.generator) {
      unsupported('Generators', node);
    }
    const directives = t.isBlockStatement(node.body) ? node.body.directives : [];
    for (const directive of directives) {
      if (directive.value.value === 'use gpu') {
        unsupported("Functions with the 'use gpu' directive", directive);
      }
    }
    const arrow = t.isArrowFunctionExpression(node);
    const name = 'id' in node ? (node.id?.name ?? null) : null;
    owners += arrow ? 0 : 1;
    const parts: Func = [
      J.func,
      name,
      // A parameter named `this` is only a type
      node.params
        .filter((param) => !t.isIdentifier(param, { name: 'this' }))
        .map((param) => pattern(param)),
      t.isBlockStatement(node.body) ? (stmt(node.body) as never) : expr(node.body),
      (arrow ? FuncFlag.arrow : 0) | (node.async ? FuncFlag.async : 0),
    ];
    owners -= arrow ? 0 : 1;
    return directives.length > 0
      ? ([...parts, directives.map(({ value }) => value.value)] as unknown as Func)
      : parts;
  };

  const identifier = (node: t.Identifier): Expr => {
    if (node.name === 'arguments') {
      return owners > 0 ? node.name : unsupported("'arguments' of a function around", node);
    }
    const name = options.captured(node);
    if (name !== undefined) {
      return [J.captured, name];
    }
    return node.name;
  };

  const key = (node: t.Node, computed: boolean): string | Expr => {
    if (computed) {
      return expr(node as t.Expression);
    }
    if (t.isIdentifier(node)) {
      return node.name;
    }
    if (t.isStringLiteral(node) || t.isNumericLiteral(node)) {
      return String(node.value);
    }
    return unsupported(`Keys of type ${node.type}`, node);
  };

  const pattern = (node: t.Node): Pattern => {
    if (t.isIdentifier(node)) {
      return identifier(node) as Pattern;
    }
    if (t.isAssignmentPattern(node)) {
      return [J.defaultPattern, pattern(node.left), expr(node.right)];
    }
    if (t.isRestElement(node)) {
      return [J.restPattern, pattern(node.argument)];
    }
    if (t.isArrayPattern(node)) {
      return [J.arrayPattern, node.elements.map((item) => (item ? pattern(item) : null))];
    }
    if (t.isObjectPattern(node)) {
      const rest = node.properties.find((prop) => t.isRestElement(prop));
      return [
        J.objectPattern,
        node.properties.flatMap((prop) =>
          t.isObjectProperty(prop)
            ? [[key(prop.key, prop.computed), prop.computed, pattern(prop.value)] as const]
            : [],
        ),
        rest ? pattern((rest as t.RestElement).argument) : null,
      ];
    }
    if (t.isExpression(node)) {
      // The target of a destructuring assignment, such as `[a.b] = c`
      return expr(node) as Pattern;
    }
    return unsupported(`Parameters of type ${node.type}`, node);
  };

  const args = (nodes: t.CallExpression['arguments']): Expr[] =>
    nodes.map((node) => {
      if (t.isSpreadElement(node)) {
        return [J.spread, expr(node.argument)];
      }
      return t.isExpression(node) ? expr(node) : unsupported(`${node.type} as an argument`, node);
    });

  const object = (node: t.ObjectExpression): Expr => {
    const plain: Record<string, Expr> = {};
    const isPlain = node.properties.every((prop) => {
      if (!t.isObjectProperty(prop) || prop.computed) {
        return false;
      }
      const name = key(prop.key, false) as string;
      // Integer-like keys would change places in a record, and `__proto__` sets the prototype
      return !/^\d/.test(name) && name !== '__proto__' && !Object.hasOwn(plain, name)
        ? ((plain[name] = expr(prop.value as t.Expression)), true)
        : false;
    });
    if (isPlain) {
      return [N.objectExpr, plain] as Expr;
    }
    return [
      J.object,
      node.properties.map((prop): ObjectMember => {
        if (t.isSpreadElement(prop)) {
          return ['...', expr(prop.argument)];
        }
        if (t.isObjectMethod(prop)) {
          const kind = prop.kind === 'get' ? 'g' : prop.kind === 'set' ? 's' : 'm';
          return [kind, key(prop.key, prop.computed), prop.computed, func(prop)];
        }
        const value = expr(prop.value as t.Expression);
        return ['p', key(prop.key, prop.computed), prop.computed, value];
      }),
    ];
  };

  const expr = (node: t.Expression | t.PrivateName | t.Super | t.V8IntrinsicIdentifier): Expr => {
    switch (node.type) {
      case 'TSAsExpression':
      case 'TSSatisfiesExpression':
      case 'TSNonNullExpression':
      case 'TSTypeAssertion':
      case 'TSInstantiationExpression':
      case 'ParenthesizedExpression':
        return expr(node.expression);
      case 'Identifier':
        return identifier(node);
      case 'ThisExpression':
        return owners > 0 ? [J.this] : unsupported("'this' of a function around", node);
      case 'NumericLiteral':
        return [N.numericLiteral, String(node.value)];
      case 'StringLiteral':
        return [N.stringLiteral, node.value];
      case 'BooleanLiteral':
        return node.value;
      case 'NullLiteral':
        return [N.nullLiteral];
      case 'BigIntLiteral':
        return [J.bigint, node.value];
      case 'RegExpLiteral':
        return [J.regex, node.pattern, node.flags];
      case 'TemplateLiteral':
        return [
          N.templateLiteral,
          node.quasis.map((quasi) => quasi.value.cooked ?? ''),
          node.expressions.map((item) => expr(item as t.Expression)),
        ] as Expr;
      case 'BinaryExpression':
        return [N.binaryExpr, expr(node.left), node.operator, expr(node.right)] as Expr;
      case 'LogicalExpression':
        return [N.logicalExpr, expr(node.left), node.operator, expr(node.right)] as Expr;
      case 'UnaryExpression':
        return [N.unaryExpr, node.operator, expr(node.argument)] as Expr;
      case 'UpdateExpression':
        return [
          node.prefix ? N.preUpdate : N.postUpdate,
          node.operator,
          expr(node.argument),
        ] as Expr;
      case 'AssignmentExpression':
        return [N.assignmentExpr, pattern(node.left), node.operator, expr(node.right)] as Expr;
      case 'ConditionalExpression':
        return [
          N.conditionalExpr,
          expr(node.test),
          expr(node.consequent),
          expr(node.alternate),
        ] as Expr;
      case 'SequenceExpression':
        return [J.sequence, node.expressions.map((item) => expr(item))];
      case 'MemberExpression': {
        const whole = options.capturedMember(node);
        if (whole !== undefined) {
          return [J.captured, whole];
        }
        if (node.computed) {
          return [N.indexAccess, expr(node.object), expr(node.property)] as Expr;
        }
        if (!t.isIdentifier(node.property)) {
          return unsupported('Private members', node);
        }
        return [N.memberAccess, expr(node.object), node.property.name] as Expr;
      }
      case 'OptionalMemberExpression':
        return node.computed
          ? [J.chain, 'i', expr(node.object), node.optional, expr(node.property as t.Expression)]
          : [J.chain, 'm', expr(node.object), node.optional, (node.property as t.Identifier).name];
      case 'OptionalCallExpression':
        return [J.chain, 'c', expr(node.callee), node.optional, args(node.arguments)];
      case 'CallExpression': {
        const unwrapped = options.unwrapCall(node);
        if (unwrapped) {
          return expr(unwrapped);
        }
        if (t.isIdentifier(node.callee, { name: 'eval' })) {
          // It would look for variables by the names they had
          return unsupported('eval()', node);
        }
        const gpu = options.gpuFunction?.(node);
        if (gpu) {
          return [J.gpuFunction, gpu.captured, gpu.uses];
        }
        const folded = options.fold(node);
        if (folded) {
          const callee: Expr = [J.captured, folded.captured];
          return folded.rest ? ([N.call, callee, [expr(folded.rest)]] as unknown as Expr) : callee;
        }
        return [N.call, expr(node.callee as t.Expression), args(node.arguments)] as Expr;
      }
      case 'NewExpression':
        return [J.new, expr(node.callee as t.Expression), args(node.arguments)];
      case 'ArrayExpression':
        return [
          N.arrayExpr,
          node.elements.map((item) =>
            item === null
              ? [J.hole]
              : t.isSpreadElement(item)
                ? [J.spread, expr(item.argument)]
                : expr(item),
          ),
        ] as Expr;
      case 'ObjectExpression':
        return object(node);
      case 'ArrowFunctionExpression':
      case 'FunctionExpression': {
        const gpu = options.gpuFunction?.(node);
        return gpu ? [J.gpuFunction, gpu.captured, gpu.uses] : func(node);
      }
      case 'AwaitExpression':
        return [J.await, expr(node.argument)];
      case 'ClassExpression':
        return unsupported('Classes declared inside', node);
      case 'TaggedTemplateExpression':
        return unsupported('Tagged templates', node);
      case 'MetaProperty':
        return unsupported(`${node.meta.name}.${node.property.name}`, node);
      default:
        return unsupported(node.type, node);
    }
  };

  const stmt = (node: t.Statement): Stmt => {
    switch (node.type) {
      case 'BlockStatement':
        return [
          N.block,
          node.body.filter((item) => !isTypeOnly(item)).map((item) => stmt(item)),
        ] as Stmt;
      case 'ExpressionStatement':
        return expr(node.expression) as Stmt;
      case 'EmptyStatement':
        return [J.empty];
      case 'ReturnStatement':
        return (node.argument ? [N.return, expr(node.argument)] : [N.return]) as Stmt;
      case 'IfStatement':
        return [
          N.if,
          expr(node.test),
          stmt(node.consequent),
          ...(node.alternate ? [stmt(node.alternate)] : []),
        ] as unknown as Stmt;
      case 'VariableDeclaration': {
        const [first, ...others] = node.declarations;
        if (first && others.length === 0 && t.isIdentifier(first.id) && node.kind !== 'var') {
          const type = node.kind === 'const' ? N.const : N.let;
          return (
            first.init ? [type, first.id.name, expr(first.init)] : [type, first.id.name]
          ) as Stmt;
        }
        if (node.kind !== 'let' && node.kind !== 'const' && node.kind !== 'var') {
          return unsupported(`'${node.kind}' declarations`, node);
        }
        return [
          J.declare,
          node.kind,
          node.declarations.map(
            (decl) => [pattern(decl.id), decl.init ? expr(decl.init) : null] as const,
          ),
        ];
      }
      case 'FunctionDeclaration': {
        const gpu = options.gpuFunction?.(node);
        return gpu
          ? ([N.const, node.id?.name ?? '', [J.gpuFunction, gpu.captured, gpu.uses]] as never)
          : (func(node) as Stmt);
      }
      case 'ForStatement':
        return [
          N.for,
          node.init
            ? t.isStatement(node.init)
              ? stmt(node.init)
              : expr(node.init as t.Expression)
            : null,
          node.test ? expr(node.test) : null,
          node.update ? expr(node.update) : null,
          stmt(node.body),
        ] as Stmt;
      case 'ForOfStatement':
        if (node.await) {
          unsupported('for await', node);
        }
        return [
          N.forOf,
          t.isVariableDeclaration(node.left) ? stmt(node.left) : pattern(node.left),
          expr(node.right),
          stmt(node.body),
        ] as Stmt;
      case 'ForInStatement':
        return [
          J.forIn,
          (t.isVariableDeclaration(node.left) ? stmt(node.left) : pattern(node.left)) as Stmt,
          expr(node.right),
          stmt(node.body),
        ];
      case 'WhileStatement':
        return [N.while, expr(node.test), stmt(node.body)] as Stmt;
      case 'DoWhileStatement':
        return [J.doWhile, stmt(node.body), expr(node.test)];
      case 'BreakStatement':
      case 'ContinueStatement':
        if (node.label) {
          unsupported('Labels', node);
        }
        return node.type === 'BreakStatement' ? [N.break] : [N.continue];
      case 'SwitchStatement':
        return [
          N.switch,
          expr(node.discriminant),
          node.cases.map(
            (item) =>
              [item.test ? expr(item.test) : null, item.consequent.map((s) => stmt(s))] as const,
          ),
        ] as Stmt;
      case 'ThrowStatement':
        return [J.throw, expr(node.argument)];
      case 'TryStatement':
        return [
          J.try,
          stmt(node.block),
          node.handler?.param ? pattern(node.handler.param) : null,
          node.handler ? stmt(node.handler.body) : null,
          node.finalizer ? stmt(node.finalizer) : null,
        ];
      case 'TSEnumDeclaration':
        return unsupported('Enums declared inside', node);
      case 'LabeledStatement':
        return unsupported('Labels', node);
      case 'ClassDeclaration':
        return unsupported('Classes declared inside', node);
      default:
        return unsupported(node.type, node);
    }
  };

  return func(fn);
}
