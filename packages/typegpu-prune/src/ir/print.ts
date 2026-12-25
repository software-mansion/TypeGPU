/** Prints the IR back as JS. Parenthesizes generously, as whatever minifies the bundle cleans up */

import { NodeTypeCatalog as N } from 'tinyest';
import { type Func, FuncFlag, JsNodeTypeCatalog as J, type ObjectMember } from './nodes.ts';

type Node = readonly unknown[] | string | boolean;

const isNode = (value: unknown): value is readonly unknown[] => Array.isArray(value);
const typeOf = (node: unknown) => (isNode(node) ? node[0] : undefined);

const ATOMS = new Set<unknown>([
  N.numericLiteral,
  N.stringLiteral,
  N.nullLiteral,
  N.booleanLiteral,
  N.templateLiteral,
  N.call,
  N.memberAccess,
  N.indexAccess,
  N.identifier,
  N.arrayExpr,
  J.captured,
  J.this,
  J.bigint,
  J.regex,
]);

const isIdentifierName = (name: string) => /^[A-Za-z_$][\w$]*$/.test(name);

export function printFunction(fn: Func, captured: (name: string) => string): string {
  /** An expression as an operand, a callee or the object of an access */
  const operand = (node: unknown): string => {
    const text = expr(node);
    if (!isNode(node)) {
      return text;
    }
    // Numbers can't be followed by a dot, and optional chains would swallow what comes after
    return ATOMS.has(node[0]) && node[0] !== N.numericLiteral ? text : `(${text})`;
  };

  const list = (nodes: unknown): string => (nodes as unknown[]).map(expr).join(', ');

  const array = (items: unknown[]): string =>
    // A comma after the last element adds nothing, so a hole there needs one more
    `[${list(items)}${typeOf(items.at(-1)) === J.hole ? ',' : ''}]`;

  const key = (value: unknown, computed: boolean): string => {
    if (computed) {
      return `[${expr(value)}]`;
    }
    const name = value as string;
    return isIdentifierName(name) ? name : JSON.stringify(name);
  };

  const params = (node: Func) => `(${node[2].map(pattern).join(', ')})`;

  const member = (item: ObjectMember): string => {
    if (item[0] === '...') {
      return `...${operand(item[1])}`;
    }
    const [kind, name, computed, value] = item;
    if (kind === 'p') {
      return `${key(name, computed)}: ${expr(value)}`;
    }
    const prefix = kind === 'g' ? 'get ' : kind === 's' ? 'set ' : '';
    const async = value[4] & FuncFlag.async ? 'async ' : '';
    return `${prefix}${async}${key(name, computed)}${params(value)} ${body(value)}`;
  };

  const body = (node: Func): string => {
    const directives = (node[5] ?? []).map((text) => `${JSON.stringify(text)};\n`).join('');
    const text = stmt(node[3]);
    return directives ? `{\n${directives}${text.slice(1).trimStart()}` : text;
  };

  const func = (node: Func): string => {
    const [, name, , content, flags] = node;
    const async = flags & FuncFlag.async ? 'async ' : '';
    if (!(flags & FuncFlag.arrow)) {
      return `${async}function ${name ?? ''}${params(node)} ${body(node)}`;
    }
    const isBlock = typeOf(content) === N.block;
    return `${async}${params(node)} => ${isBlock ? body(node) : `(${expr(content)})`}`;
  };

  const pattern = (node: unknown): string => {
    switch (typeOf(node)) {
      case J.objectPattern: {
        const [, props, rest] = node as [number, [unknown, boolean, unknown][], unknown];
        const parts = props.map(([k, computed, v]) => `${key(k, computed)}: ${pattern(v)}`);
        return `{ ${[...parts, ...(rest ? [`...${pattern(rest)}`] : [])].join(', ')} }`;
      }
      case J.arrayPattern:
        return `[${(node as [number, unknown[]])[1].map((v) => (v ? pattern(v) : '')).join(', ')}]`;
      case J.defaultPattern:
        return `${pattern((node as unknown[])[1])} = ${expr((node as unknown[])[2])}`;
      case J.restPattern:
        return `...${pattern((node as unknown[])[1])}`;
      default:
        return expr(node);
    }
  };

  const expr = (value: unknown): string => {
    if (typeof value === 'string') {
      return value;
    }
    if (typeof value === 'boolean') {
      return String(value);
    }
    const node = value as readonly unknown[];
    switch (node[0]) {
      case N.identifier:
        return node[1] as string;
      case N.numericLiteral:
        return node[1] as string;
      case N.stringLiteral:
        return JSON.stringify(node[1]);
      case N.booleanLiteral:
        return String(node[1]);
      case N.nullLiteral:
        return 'null';
      case N.templateLiteral: {
        const quasis = (node[1] as string[]).map((text) =>
          text
            .replace(/[\\`]|\$\{/g, (found) => `\\${found}`)
            // Would be read back as a line feed
            .replace(/\r/g, '\\r')
            // Halves of a pair are lost when the code is saved as UTF-8
            .replace(/\p{Surrogate}/gu, (half) => `\\u${half.charCodeAt(0).toString(16)}`),
        );
        const expressions = node[2] as unknown[];
        return `\`${quasis.map((text, i) => (i < expressions.length ? `${text}\${${expr(expressions[i])}}` : text)).join('')}\``;
      }
      case N.binaryExpr:
      case N.logicalExpr:
        return `${operand(node[1])} ${node[2]} ${operand(node[3])}`;
      case N.assignmentExpr:
        return `${pattern(node[1])} ${node[2]} ${expr(node[3])}`;
      case N.unaryExpr:
        return `${node[1]} ${operand(node[2])}`;
      case N.preUpdate:
        return `${node[1]}${operand(node[2])}`;
      case N.postUpdate:
        return `${operand(node[2])}${node[1]}`;
      case N.conditionalExpr:
        return `${operand(node[1])} ? ${operand(node[2])} : ${operand(node[3])}`;
      case N.call:
        return `${operand(node[1])}(${list(node[2])})`;
      case N.memberAccess:
        return `${operand(node[1])}.${expr(node[2])}`;
      case N.indexAccess:
        return `${operand(node[1])}[${expr(node[2])}]`;
      case N.arrayExpr:
        return array(node[1] as unknown[]);
      case N.objectExpr: {
        const props = node[1] as Record<string, Node> | [unknown, Node, boolean][];
        const entries = Array.isArray(props)
          ? props
          : Object.entries(props).map(([name, item]) => [name, item, false] as const);
        return `{ ${entries
          .map(([name, item, computed]) => `${key(name, computed)}: ${expr(item)}`)
          .join(', ')} }`;
      }
      case J.captured:
        return captured(node[1] as string);
      case J.func:
        return func(node as unknown as Func);
      case J.object:
        return `{ ${(node[1] as ObjectMember[]).map(member).join(', ')} }`;
      case J.spread:
        return `...${operand(node[1])}`;
      case J.await:
        return `await ${operand(node[1])}`;
      case J.new:
        return `new (${expr(node[1])})(${list(node[2])})`;
      case J.chain: {
        const [, kind, object, optional, rest] = node;
        // Links of the same chain go unparenthesized, so that it short-circuits as a whole
        const left = typeOf(object) === J.chain ? expr(object) : operand(object);
        if (kind === 'm') {
          return `${left}${optional ? '?.' : '.'}${rest}`;
        }
        return kind === 'i'
          ? `${left}${optional ? '?.' : ''}[${expr(rest)}]`
          : `${left}${optional ? '?.' : ''}(${list(rest)})`;
      }
      case J.sequence:
        return `(${list(node[1])})`;
      case J.bigint:
        return `${node[1]}n`;
      case J.regex:
        return `/${node[1]}/${node[2]}`;
      case J.this:
        return 'this';
      case J.hole:
        return '';
      case J.gpuFunction:
        throw new Error(
          "[@typegpu/prune] GPU functions can't be made at runtime. Define it outside of the runtime function.",
        );
      default:
        throw new Error(`[@typegpu/prune] Can't print an IR node of type ${String(node[0])}.`);
    }
  };

  /** A declaration without its semicolon, as in the head of a loop */
  const declaration = (node: readonly unknown[], inFor = false): string => {
    const value = (item: unknown) => {
      const text = expr(item);
      // In the head of a loop, `in` would make it a for-in
      return inFor && /\bin\b/.test(text) ? `(${text})` : text;
    };
    if (node[0] === N.const || node[0] === N.let) {
      const init = node.length > 2 ? ` = ${value(node[2])}` : '';
      return `${node[0] === N.const ? 'const' : 'let'} ${expr(node[1])}${init}`;
    }
    const [, kind, items] = node as [number, string, [unknown, unknown][]];
    return `${kind} ${items.map(([id, init]) => pattern(id) + (init === null ? '' : ` = ${value(init)}`)).join(', ')}`;
  };

  const head = (node: unknown): string => {
    const type = typeOf(node);
    return type === N.const || type === N.let || type === J.declare
      ? declaration(node as readonly unknown[], true)
      : pattern(node);
  };

  const block = (node: unknown): string =>
    typeOf(node) === N.block ? stmt(node) : `{ ${stmt(node)} }`;

  const stmt = (value: unknown): string => {
    const node = value as readonly unknown[];
    switch (typeOf(value)) {
      case N.block:
        return `{\n${(node[1] as unknown[]).map(stmt).join('\n')}\n}`;
      case N.return:
        return node.length > 1 ? `return ${expr(node[1])};` : 'return;';
      case N.if: {
        const alternate = node.length > 3 ? ` else ${block(node[3])}` : '';
        return `if (${expr(node[1])}) ${block(node[2])}${alternate}`;
      }
      case N.const:
      case N.let:
      case J.declare:
        return `${declaration(node)};`;
      case N.for: {
        const [, init, condition, update, content] = node;
        const part = (item: unknown) => (item === null ? '' : expr(item));
        return `for (${init === null ? '' : head(init)}; ${part(condition)}; ${part(update)}) ${block(content)}`;
      }
      case N.while:
        return `while (${expr(node[1])}) ${block(node[2])}`;
      case N.forOf:
        return `for (${head(node[1])} of ${expr(node[2])}) ${block(node[3])}`;
      case J.forIn:
        return `for (${head(node[1])} in ${expr(node[2])}) ${block(node[3])}`;
      case J.doWhile:
        return `do ${block(node[1])} while (${expr(node[2])});`;
      case N.continue:
        return 'continue;';
      case N.break:
        return 'break;';
      case N.switch:
        return `switch (${expr(node[1])}) {\n${(node[2] as [unknown, unknown[]][])
          .map(
            ([test, content]) =>
              `${test === null ? 'default' : `case ${expr(test)}`}:\n${content.map(stmt).join('\n')}`,
          )
          .join('\n')}\n}`;
      case J.throw:
        return `throw ${expr(node[1])};`;
      case J.try: {
        const [, content, param, handler, finalizer] = node;
        const caught = handler
          ? ` catch ${param ? `(${pattern(param)}) ` : ''}${block(handler)}`
          : '';
        return `try ${block(content)}${caught}${finalizer ? ` finally ${block(finalizer)}` : ''}`;
      }
      case J.empty:
        return ';';
      case J.func:
        // A function declaration, when it has a name
        return node[1] !== null ? func(node as unknown as Func) : `(${expr(value)});`;
      default: {
        const text = expr(value);
        return /^(?:\{|function|async function|let\b|class)/.test(text) ? `(${text});` : `${text};`;
      }
    }
  };

  return func(fn);
}
