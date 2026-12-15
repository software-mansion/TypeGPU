import {
  parseSync,
  rawTransferSupported,
  visitorKeys,
  type ArrowFunctionExpression,
  type CallExpression,
  type Expression,
  type Function as FunctionNode,
  type FunctionBody,
  type Node,
  type Program,
  type Span,
  type TSType,
} from 'oxc-parser';
import { abstractInt, Scalars } from './scalars.ts';

// Oxc's native bindings can transfer an AST directly instead of serializing
// every node to JSON. Use the standard API on platforms without raw transfer.
const parseOptions = { lang: 'ts', experimentalRawTransfer: rawTransferSupported() } as const;

export type Mapping = [generated: number, size: number, original: number, length: number, kind: 0];
export type Output = { text: string; mappings: Mapping[] };

export function transform(source: string): Output {
  if (source.includes('use gpu')) {
    const { program } = parseSync('shader.ts', source, parseOptions);
    if (program.body.length) return new Mapper(source, program).run(program);
  }
  // A fatal parse error leaves no AST. Preserve the source for TS recovery.
  const n = source.length;
  return { text: source, mappings: n ? [[0, n, 0, n, 0]] : [] };
}

// Walk only Oxc's declared child slots, in source order. The same traversal
// can collect names from types as well as expressions for generic signatures.
function children(node: Node, visit: (child: Node) => void, names = false): void {
  for (const key of visitorKeys[node.type] ?? []) {
    if (
      !names &&
      (key === 'key' ||
        key === 'typeAnnotation' ||
        key === 'typeArguments' ||
        key === 'typeParameters' ||
        key === 'returnType')
    )
      continue;
    const value = node[key as keyof Node] as Node | (Node | null)[] | null;
    if (Array.isArray(value)) {
      for (const child of value) if (child) visit(child);
    } else if (value) visit(value);
  }
}

function builtinImports(program: Program) {
  const names = new Map<string, string>();
  for (const stmt of program.body) {
    if (stmt.type !== 'ImportDeclaration') continue;
    const module = stmt.source.value;
    for (const spec of stmt.specifiers) {
      if (spec.type === 'ImportNamespaceSpecifier' && module === 'typegpu/std') {
        names.set(spec.local.name, '*');
      } else if (spec.type === 'ImportSpecifier') {
        const name = spec.imported.type === 'Identifier' ? spec.imported.name : spec.imported.value;
        if (module === 'typegpu' && name === 'std') names.set(spec.local.name, '*');
        if (module === 'typegpu/std') names.set(spec.local.name, name);
      }
    }
  }
  return names;
}

function gpuDirectiveEnd(body: FunctionBody): number {
  let gpu = false,
    end = 0;
  for (const stmt of body.body) {
    if (stmt.type !== 'ExpressionStatement' || stmt.directive == null) break;
    if (stmt.directive === 'use gpu') gpu = true;
    end = stmt.end;
  }
  return gpu ? end : 0;
}

type Shader = FunctionNode | ArrowFunctionExpression;
function broadParameter(type: TSType, source: string) {
  if (type.type === 'TSNumberKeyword') return 'numeric';
  if (
    type.type === 'TSTypeReference' &&
    /(?:^|\.)vecBase$/.test(source.slice(type.start, type.end))
  )
    return 'vector';
  if (type.type !== 'TSUnionType') return;
  let numeric = false;
  for (const t of type.types) {
    const name = source.slice(t.start, t.end).split('.').pop() ?? '';
    if (/^(?:f32|f16|i32|u32)$/.test(name)) numeric = true;
    else if (!/^v[2-4][fhui]$/.test(name)) return;
  }
  return numeric ? 'numeric' : 'vector';
}

function genericNames(fn: Shader, count: number) {
  const used = new Set<string>();
  function collect(node: Node) {
    if (node.type === 'Identifier') used.add(node.name);
    children(node, collect, true);
  }
  collect(fn);
  const names: string[] = [];
  if (count === 1 && !used.has('T')) return ['T'];
  for (let i = 0; names.length < count; i++) {
    const name = 'T' + i;
    if (!used.has(name)) names.push(name);
  }
  return names;
}

// Oxc's ESTree nodes omit punctuation spans. Skip only trivia at known
// expression boundaries so comments containing '+', '?', etc. stay mapped.
const trivia = /(?:\s+|\/\*[^]*?\*\/|\/\/[^\r\n\u2028\u2029]*)*/y;
function tokenAfter(source: string, end: number) {
  trivia.lastIndex = end;
  trivia.test(source);
  return trivia.lastIndex;
}

class Mapper {
  private readonly source: string;
  private name = '__tgpu';
  private readonly builtins: Map<string, string>;
  private readonly literals = new Map<string, string>();
  private readonly scalars = new Scalars();
  private cursor = 0;
  private text = '';
  private readonly mappings: Mapping[] = [];
  private gpu = false;
  private inferResult = false;

  constructor(source: string, program: Program) {
    this.source = source;
    while (source.includes(this.name)) this.name += '_';
    this.builtins = builtinImports(program);
  }

  run(program: Program): Output {
    this.visit(program);
    const edited = this.cursor !== 0;
    this.copyTo(this.source.length);
    // Appending leaves hashbangs, directives and leading comments intact.
    if (edited) this.text += `\nimport * as ${this.name} from '@typegpu/content-mapper';\n`;
    if (this.literals.size) {
      this.text += `declare const ${this.name}Literals: {\n`;
      for (const key of [...this.literals.keys()].toSorted()) {
        this.text += `  '${key}': typeof ${this.name}.literal.${this.literals.get(key)};\n`;
      }
      this.text += '};\n';
    }
    return { text: this.text, mappings: this.mappings };
  }

  // Moved parameter spans can appear out of source order. Their source
  // ranges must stay disjoint and generated ranges must stay ordered.
  private verbatim(start: number, end: number) {
    const len = end - start;
    if (len === 0) return;
    if (len < 0) throw new RangeError('Out-of-order source edits');
    this.mappings.push([this.text.length, len, start, len, 0]);
    this.text += this.source.slice(start, end);
  }

  private copyTo(end: number) {
    this.verbatim(this.cursor, end);
    this.cursor = end;
  }

  private helper(start: number, suffix: string) {
    // Mapped endpoints are hover targets. Keep the synthetic name off them.
    if (this.cursor < start) {
      this.copyTo(start);
      this.text += ' ';
    }
    this.text += this.name + suffix;
  }

  private wrap(expr: Expression, suffix: string) {
    this.helper(expr.start, suffix);
    this.visit(expr);
    this.copyTo(expr.end);
    this.text += ')';
  }

  private materialize(expr: Expression) {
    if (this.scalars.isConcrete(expr)) this.visit(expr);
    else this.wrap(expr, '.materialize(');
  }

  private specialize(fn: Shader, body: FunctionBody, directiveEnd: number) {
    if (fn.typeParameters || fn.returnType) return false;
    const params: { id: Span; type: TSType; numeric: boolean }[] = [];
    for (const p of fn.params) {
      if (p.type !== 'Identifier' || p.optional || p.decorators?.length) return false;
      const type = p.typeAnnotation?.typeAnnotation;
      if (!type) continue;
      const kind = broadParameter(type, this.source);
      if (!kind) continue;
      // ESTree includes the annotation in the parameter span, and decodes
      // escaped identifiers in .name. Map just the original identifier.
      const spelling = this.source.slice(p.start, type.start);
      const length = spelling.startsWith(p.name)
        ? p.name.length
        : /^(?:[$\p{ID_Continue}\u200C\u200D]|\\u(?:[\da-f]{4}|\{[\da-f]+\}))+/iu.exec(
            spelling,
          )?.[0].length;
      if (!length) return false;
      params.push({
        id: { start: p.start, end: p.start + length },
        type,
        numeric: kind === 'numeric',
      });
    }
    if (!params.length) return false;

    const names = genericNames(fn, params.length);
    // Function expressions in object/class methods start at the opening '('.
    let open = tokenAfter(this.source, fn.id?.end ?? fn.start);
    while (open < body.start && this.source[open] !== '(') open = tokenAfter(this.source, open + 1);
    if (open >= body.start) return false;
    this.copyTo(open);
    this.text += '<';
    for (const [i, { type }] of params.entries()) {
      this.text += names[i] + ' extends ';
      this.verbatim(type.start, type.end);
      this.text += ',';
    }
    this.text += '>';
    const numeric: Span[] = [];
    for (const [i, { id, type, numeric: isNumeric }] of params.entries()) {
      if (isNumeric) {
        this.copyTo(id.start);
        this.text += ' ' + this.source.slice(id.start, id.end);
        this.cursor = id.end;
        numeric.push(id);
      }
      this.copyTo(type.start);
      this.text += names[i];
      this.cursor = type.end;
    }
    if (!numeric.length) return false;

    this.scalars.analyze(fn.params, body);
    // Keep source parameter names in the signature. Map the originals to
    // concrete bindings in an inner block, after capturing every argument.
    this.copyTo(directiveEnd);
    if (!this.text.endsWith(';')) this.text += ';';
    this.text += ` const ${this.name}Args = [`;
    for (const id of numeric)
      this.text += `${this.name}.argument(${this.source.slice(id.start, id.end)}),`;
    this.text += '] as const; { let [';
    for (const id of numeric) {
      this.verbatim(id.start, id.end);
      this.text += ',';
    }
    this.text += `] = ${this.name}Args;`;
    return true;
  }

  private visitFunction(fn: Shader) {
    const outer = this.gpu,
      infer = this.inferResult;
    this.gpu = false;
    this.inferResult = !fn.returnType;
    for (const param of fn.params) this.visit(param);
    const body = fn.body;
    if (body?.type === 'BlockStatement') {
      const end = gpuDirectiveEnd(body);
      this.gpu = !!end;
      const scope = end && this.specialize(fn, body, end);
      for (const stmt of body.body) this.visit(stmt);
      if (scope) {
        this.copyTo(body.end - 1);
        this.text += '}';
      }
    } else if (body) this.visit(body);
    this.gpu = outer;
    this.inferResult = infer;
  }

  private separator(end: number) {
    this.copyTo(tokenAfter(this.source, end));
    this.cursor++; // '?' or ':'
    this.text += ',';
  }

  private operator(end: number, op: string) {
    this.copyTo(end);
    this.text += ',';
    this.copyTo(tokenAfter(this.source, end));
    this.text += "'";
    this.copyTo(this.cursor + op.length);
    this.text += "',";
  }

  private call(call: CallExpression) {
    // A tgpu.fn shell lives outside its shader but provides the callback's
    // contextual type. Calls within shaders also project std and schema types.
    if (!this.gpu) {
      const first = call.arguments[0];
      const shader =
        (first?.type === 'ArrowFunctionExpression' || first?.type === 'FunctionExpression') &&
        first.body?.type === 'BlockStatement' &&
        gpuDirectiveEnd(first.body);
      if (!shader) return children(call, this.visit);
    }
    const callee = call.callee;
    let key;
    if (callee.type === 'Identifier') key = this.builtins.get(callee.name);
    else if (
      callee.type === 'MemberExpression' &&
      !callee.computed &&
      callee.property.type === 'Identifier' &&
      callee.object.type === 'Identifier' &&
      this.builtins.get(callee.object.name) === '*'
    )
      key = callee.property.name;
    this.wrap(callee, key === undefined ? '.callable(' : `.builtin(${JSON.stringify(key)}, `);
    for (const arg of call.arguments) this.visit(arg);
  }

  private visit = (node: Node): void => {
    switch (node.type) {
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        return this.visitFunction(node);
      case 'CallExpression':
        return this.call(node);
      case 'Identifier':
      case 'TSTypeAliasDeclaration':
      case 'TSInterfaceDeclaration':
      case 'TSTypeAnnotation':
      case 'TSTypeParameterDeclaration':
      case 'TSTypeParameterInstantiation':
        return;
    }
    if (!this.gpu) return children(node, this.visit);
    switch (node.type) {
      case 'VariableDeclarator':
        if (!node.id.typeAnnotation && node.init) {
          this.visit(node.id);
          return this.materialize(node.init);
        }
        break;
      case 'ReturnStatement':
        if (this.inferResult && node.argument) return this.materialize(node.argument);
        break;
      case 'Literal':
        if (typeof node.value === 'number') {
          const key = this.source.slice(node.start, node.end);
          this.literals.set(key, abstractInt(node.value) ? 'abstractInt' : 'abstractFloat');
          this.helper(node.start, "Literals['");
          this.copyTo(node.end);
          this.text += "']";
        }
        return;
      case 'BinaryExpression':
      case 'LogicalExpression':
        if (node.operator === 'in' || node.operator === 'instanceof' || node.operator === '??')
          break;
        this.helper(node.start, this.scalars.preserving.has(node) ? '.preserving(' : '.binary(');
        this.visit(node.left);
        this.operator(node.left.end, node.operator);
        this.visit(node.right);
        this.copyTo(node.end);
        this.text += ')';
        return;
      case 'UnaryExpression':
        if (!['-', '+', '!', '~'].includes(node.operator)) break;
        this.helper(node.start, ".unary('");
        this.copyTo(node.start + 1);
        this.text += "', ";
        this.visit(node.argument);
        this.copyTo(node.end);
        this.text += ')';
        return;
      case 'ConditionalExpression':
        this.helper(node.start, '.choose(');
        this.visit(node.test);
        this.separator(node.test.end);
        this.visit(node.consequent);
        this.separator(node.consequent.end);
        this.visit(node.alternate);
        this.copyTo(node.end);
        this.text += ')';
        return;
      case 'AssignmentExpression': {
        if (node.operator === '=') {
          this.visit(node.left);
          return this.wrap(node.right, '.store(');
        }
        if (['&&=', '||=', '??='].includes(node.operator)) break;
        // Repeat the projected target for typing only. Preserve assignment
        // checks (including readonly/const) on the original mapped target.
        this.copyTo(node.left.start);
        const start = this.text.length;
        this.visit(node.left);
        this.copyTo(node.left.end);
        this.text += ` = ${this.name}.compound(${this.text.slice(start)}`;
        this.operator(node.left.end, node.operator.slice(0, -1));
        this.cursor++; // '='
        this.visit(node.right);
        this.copyTo(node.end);
        this.text += ')';
        return;
      }
      case 'MemberExpression':
        if (node.computed) {
          this.wrap(node.object, '.components(');
          if (node.property.type !== 'Literal' || typeof node.property.value !== 'number')
            this.visit(node.property);
          return;
        }
        if (node.property.name === '$') return this.wrap(node.object, '.resource(');
        if (/^[xyzwrgba]$/.test(node.property.name)) return this.wrap(node.object, '.components(');
        return this.visit(node.object);
    }
    children(node, this.visit);
  };
}
