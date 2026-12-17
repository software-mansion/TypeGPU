import { required } from './required.ts';
import { identifier, tokenize, type Token } from './lexer.ts';

export interface Node {
  tag: string;
  start: number;
  end: number;
  children: Node[];
  name?: Node;
  target?: Node;
}

export interface Module {
  source: string;
  declarations: Node[];
  directives: Node[];
}

export function spelling(module: Module, node: Node) {
  return module.source.slice(node.start, node.end);
}

export function* walk(node: Node): Generator<Node> {
  yield node;
  for (const child of node.children) yield* walk(child);
}

const precedence = new Map(
  ['||', '&&', '|', '^', '&', '== !=', '< > <= >=', '<< >>', '+ -', '* / %'].flatMap((ops, i) =>
    ops.split(' ').map((op) => [op, i + 1] as const),
  ),
);
const assignments = ['=', '+=', '-=', '*=', '/=', '%=', '<<=', '>>=', '&=', '|=', '^='];
const variableKinds = ['let', 'var', 'const', 'override'];

export function parse(source: string): Module {
  const tokens = tokenize(source);
  const globals = new Map<string, Node>();
  const references: Node[] = [];
  let locals = new Map<string, Node>();
  let nextLocal = 0;
  let index = 0;

  function peek() {
    return required(tokens[index]).value;
  }
  function position() {
    return required(tokens[index]).start;
  }
  function fail(expected: string): never {
    throw new Error(
      'Expected ' +
        expected +
        ' at ' +
        position() +
        ', got ' +
        JSON.stringify(source.slice(position(), position() + 55)),
    );
  }
  function take(value: string) {
    if (peek() !== value) return false;
    index++;
    return true;
  }
  function requireToken(value: string) {
    if (!take(value)) fail(value);
  }
  function word(): Token {
    if (!identifier.test(peek())) fail('identifier');
    return required(tokens[index++]);
  }
  function node(tag: string, start: number, children: Node[] = []): Node {
    return { tag, start, end: Math.max(start, tokens[index - 1]?.end ?? 0), children };
  }
  function atom() {
    const t = word();
    return node('atom:' + t.value, t.start);
  }
  function list(end: string, item: () => Node): Node[] {
    const children: Node[] = [];
    while (!take(end)) {
      children.push(item());
      if (!take(',')) {
        requireToken(end);
        break;
      }
    }
    return children;
  }
  function scoped<T>(body: () => T) {
    const outer = locals;
    locals = new Map(outer);
    const result = body();
    locals = outer;
    return result;
  }

  function reference() {
    const t = word();
    const local = locals.get(t.value);
    const ref = node(local?.tag ?? 'free:' + t.value, t.start);
    if (local) ref.target = local;
    else references.push(ref);
    return ref;
  }
  function template(head: string) {
    const start = position();
    requireToken('template<');
    let slot = 0;
    return node(
      'template',
      start,
      list('template>', () => {
        const arg = slot++;
        if (head === 'var' || (head === 'ptr' && arg !== 1) || head.startsWith('texture_storage_'))
          return atom();
        return expression();
      }),
    );
  }
  function typedName() {
    const head = peek();
    const ref = reference();
    return peek() === 'template<' ? node('generic', ref.start, [ref, template(head)]) : ref;
  }
  function type() {
    return node('type', position(), [typedName()]);
  }

  function primary(): Node {
    const start = position();
    const op = peek();
    if (['!', '~', '-', '*', '&'].includes(op)) {
      index++;
      return node('unary:' + op, start, [primary()]);
    }
    let base: Node;
    if (take('(')) {
      base = expression();
      requireToken(')');
      // Keep leaf spans intact for alpha-renaming and diagnostics.
      base = node('group', start, [base]);
    } else if (identifier.test(op)) {
      base = op === 'true' || op === 'false' ? atom() : typedName();
    } else if (/^\.?\d/.test(op)) {
      index++;
      base = node('literal:' + op, start);
    } else {
      // Three.js emits fragments with empty operands during its analysis pass.
      if (!['[', '.', ',', '+', ')', '='].includes(op)) fail('expression');
      base = node('missing operand', start);
    }
    for (;;) {
      if (take('(')) base = node('call', start, [base, ...list(')', () => expression())]);
      else if (take('.')) base = node('field', start, [base, atom()]);
      else if (take('[')) {
        const subscript = expression();
        requireToken(']');
        base = node('index', start, [base, subscript]);
      } else return base;
    }
  }
  function expression(min = 1): Node {
    let lhs = primary();
    while ((precedence.get(peek()) ?? 0) >= min) {
      const op = required(tokens[index++]).value;
      lhs = node('binary:' + op, lhs.start, [lhs, expression(required(precedence.get(op)) + 1)]);
    }
    return lhs;
  }

  function attributes() {
    const attrs: Node[] = [];
    while (peek() === '@') {
      const start = position();
      index++;
      const name = word().value;
      const args: Node[] = [];
      if (name === 'diagnostic') {
        args.push(diagnostic());
      } else if (
        !['vertex', 'fragment', 'compute', 'invariant', 'must_use', 'const'].includes(name) &&
        take('(')
      ) {
        args.push(
          ...list(')', () => (['builtin', 'interpolate'].includes(name) ? atom() : expression())),
        );
      }
      attrs.push(node('@' + name, start, args));
    }
    return attrs;
  }
  function diagnostic() {
    const start = position();
    requireToken('(');
    const args = [atom()];
    requireToken(',');
    args.push(atom());
    if (take('.')) args.push(atom());
    take(',');
    requireToken(')');
    return node('diagnostic', start, args);
  }
  function binding(global: boolean, entry = false) {
    const t = word();
    return node(global ? (entry ? 'entry:' + t.value : 'global') : 'local:' + nextLocal++, t.start);
  }
  function bindLocal(name: Node) {
    locals.set(source.slice(name.start, name.end), name);
  }
  function variable(global: boolean) {
    const start = position();
    const kind = word().value;
    const children = [];
    if (peek() === 'template<') children.push(template(kind));
    const name = binding(global);
    children.push(name);
    if (take(':')) children.push(node('annotation', required(tokens[index - 1]).start, [type()]));
    if (take('=')) children.push(node('init', position(), [expression()]));
    if (!global) bindLocal(name);
    return { ...node(kind, start, children), name };
  }
  function update() {
    const start = position();
    if (variableKinds.includes(peek())) return variable(false);
    const lhs = expression();
    const op = peek();
    if (assignments.includes(op)) {
      index++;
      // Three's analysis pass can emit a store before its RHS exists.
      const rhs = peek() === ';' ? node('missing operand', position()) : expression();
      return node('assign:' + op, start, [lhs, rhs]);
    }
    if (take('++') || take('--')) return node(op, start, [lhs]);
    return node('expression', start, [lhs]);
  }
  function block(): Node {
    return scoped(() => {
      const start = position();
      const children = attributes();
      requireToken('{');
      while (!take('}')) children.push(statement());
      return node('block', start, children);
    });
  }
  function forLoop(): Node[] {
    requireToken('(');
    const init = peek() === ';' ? node('empty', position()) : update();
    requireToken(';');
    const condition = peek() === ';' ? node('empty', position()) : expression();
    requireToken(';');
    const step = peek() === ')' ? node('empty', position()) : update();
    requireToken(')');
    return [init, condition, step, block()];
  }
  function switchBody(): Node[] {
    const children = [expression(), ...attributes()];
    requireToken('{');
    while (!take('}')) {
      const start = position();
      const selectors: Node[] = [];
      if (take('case')) {
        do {
          selectors.push(peek() === 'default' ? atom() : expression());
        } while (take(',') && ![':', '{', '@'].includes(peek()));
      } else if (peek() === 'default') {
        // `default:` is `case default:`
        selectors.push(atom());
      } else {
        requireToken('default');
      }
      const colon = take(':');
      children.push(node(colon ? 'case:' : 'case', start, [...selectors, block()]));
    }
    return children;
  }
  function statement(): Node {
    const start = position();
    const children = attributes();
    const op = peek();
    if (take('if')) {
      children.push(expression(), block());
      if (take('else')) children.push(peek() === 'if' ? statement() : block());
    } else if (take('for')) {
      children.push(...scoped(forLoop));
    } else if (take('switch')) {
      children.push(...switchBody());
    } else if (take('while')) {
      children.push(expression(), block());
    } else if (take('loop') || take('continuing')) {
      children.push(block());
    } else if (op === '{') {
      children.push(block());
    } else {
      if (take('return') || take('const_assert')) {
        if (peek() !== ';') children.push(expression());
      } else if (take('break')) {
        if (take('if')) children.push(expression());
      } else if (!take('continue') && !take('discard') && peek() !== ';') {
        children.push(update());
        requireToken(';');
        return node('statement', start, children);
      }
      requireToken(';');
    }
    return node('statement:' + op, start, children);
  }
  function parameter() {
    const start = position();
    const attrs = attributes();
    const name = binding(false);
    requireToken(':');
    return { ...node('param', start, [...attrs, name, type()]), name };
  }
  function member() {
    const start = position();
    const attrs = attributes();
    const name = atom();
    requireToken(':');
    return node('member', start, [...attrs, name, type()]);
  }
  function declaration() {
    const start = position();
    const children = attributes();
    const kind = peek();
    let name: Node | undefined;
    if (take('fn')) {
      name = binding(
        true,
        children.some((a) => ['@compute', '@vertex', '@fragment'].includes(a.tag)),
      );
      requireToken('(');
      const params = list(')', parameter);
      children.push(name, ...params);
      if (take('->')) children.push(...attributes(), type());
      for (const param of params) bindLocal(required(param.name));
      if (peek() === '{' || (peek() === '@' && tokens[index + 1]?.value === 'diagnostic'))
        children.push(block());
      else children.push(node('missing body', position()));
    } else if (take('struct')) {
      name = binding(true);
      requireToken('{');
      children.push(name, ...list('}', member));
    } else if (take('alias')) {
      name = binding(true);
      requireToken('=');
      children.push(name, type());
      requireToken(';');
    } else if (variableKinds.includes(kind)) {
      const v = variable(true);
      name = v.name;
      children.push(v);
      if (!take(';')) children.push(node('missing semicolon', position()));
    } else if (take('const_assert')) {
      children.push(expression());
      requireToken(';');
    } else if (take(';')) {
      return node('empty', start);
    } else {
      // Template resolves can return a bare type or expression after declarations.
      children.push(update());
      if (start === position()) fail('global item');
      return node(take(';') ? 'fragment;' : 'fragment', start, children);
    }
    const decl = node(kind, start, children);
    if (name) {
      decl.name = name;
      const text = source.slice(name.start, name.end);
      if (globals.has(text)) fail('unique declaration');
      globals.set(text, decl);
    }
    return decl;
  }

  const declarations: Node[] = [];
  const directives: Node[] = [];
  while (peek()) {
    nextLocal = 0;
    locals.clear();
    const start = position();
    const kind = peek();
    if (!['enable', 'requires', 'diagnostic'].includes(kind)) {
      declarations.push(declaration());
      continue;
    }
    const first = index++;
    try {
      if (kind === 'diagnostic') {
        const d = diagnostic();
        requireToken(';');
        directives.push(node(kind, start, [d]));
      } else directives.push(node(kind, start, list(';', atom)));
    } catch (error) {
      // Raw template fixtures intentionally resemble directives. Preserve
      // every token through the semicolon, including invalid punctuation.
      index = first;
      while (peek() && ![';', '{', '}'].includes(peek())) index++;
      if (!take(';')) throw error;
      const raw = tokens.slice(first, index).map((token) => token.value);
      directives.push(node('invalid directive:' + JSON.stringify(raw), start));
    }
  }
  for (const ref of references) {
    const decl = globals.get(source.slice(ref.start, ref.end));
    if (decl) {
      ref.tag = 'reference';
      ref.target = decl;
    }
  }
  return { source, declarations, directives };
}
