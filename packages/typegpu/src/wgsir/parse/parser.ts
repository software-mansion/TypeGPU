import * as ir from '../index.ts';
import { fail, identifier, tokenize, type Token } from './lexer.ts';
import { builtin } from './builtins.ts';
import * as types from './types.ts';

export type Scope = ReadonlyMap<string, ir.Node>;

interface Global {
  start: number;
  end: number;
  name: string | undefined;
  decl?: ir.GlobalDecl;
  parsing?: boolean;
}

const simple: Record<string, ir.TypeNode> = {
  bool: ir.bool,
  f32: ir.f32,
  f16: ir.f16,
  u32: ir.u32,
  i32: ir.i32,
  sampler: ir.sampler,
  sampler_comparison: ir.samplerComparison,
  texture_depth_2d: ir.textureDepth2d,
  texture_depth_2d_array: ir.textureDepth2dArray,
  texture_depth_cube: ir.textureDepthCube,
  texture_depth_cube_array: ir.textureDepthCubeArray,
  texture_depth_multisampled_2d: ir.textureDepthMultisampled2d,
  texture_external: ir.textureExternal,
};

const textures: Record<string, number> = {
  texture_1d: ir.texture1dKind,
  texture_2d: ir.texture2dKind,
  texture_2d_array: ir.texture2dArrayKind,
  texture_3d: ir.texture3dKind,
  texture_cube: ir.textureCubeKind,
  texture_cube_array: ir.textureCubeArrayKind,
  texture_multisampled_2d: ir.textureMultisampled2dKind,
  texture_storage_1d: ir.textureStorage1dKind,
  texture_storage_2d: ir.textureStorage2dKind,
  texture_storage_2d_array: ir.textureStorage2dArrayKind,
  texture_storage_3d: ir.textureStorage3dKind,
};

const attributes: Record<string, number> = {
  align: ir.alignKind,
  size: ir.sizeKind,
  location: ir.locationKind,
  group: ir.groupKind,
  binding: ir.bindingKind,
  workgroup_size: ir.workgroupSizeKind,
  invariant: ir.invariant,
  vertex: ir.vertex,
  fragment: ir.fragment,
  compute: ir.compute,
};

function dimension(name: string, at: number) {
  const d = name.charCodeAt(at) - 50;
  return d >= 0 && d <= 2 ? d : -1;
}

function composite(name: string): ir.TypeNode | undefined {
  const col = dimension(name, 3);
  if (col < 0) return;
  const vec = name.startsWith('vec');
  const row = dimension(name, 5);
  if (!vec && (!name.startsWith('mat') || name[4] !== 'x' || row < 0)) return;
  const kind = vec ? ir.vec2Kind + col : ir.mat2x2Kind + col * 3 + row;
  const suffix = name.slice(vec ? 4 : 6);
  if (!suffix) return types.shape(kind, ir.voidType);
  if (suffix === 'h' || suffix === 'f' || (vec && (suffix === 'i' || suffix === 'u'))) {
    return types.shape(
      kind,
      suffix === 'h' ? ir.f16 : (simple[suffix + '32'] as ir.ScalarTypeNode),
    );
  }
}

function declaredType(node: ir.Node): ir.TypeNode | undefined {
  if (ir.isType(node)) return node;
  if (typeof node !== 'number' && node[0] === ir.aliasKind) return node[1];
}

const keywords =
  'alias break case const const_assert continue continuing default diagnostic discard else enable false fn for if let loop override requires return struct switch true var while';
let reserved: Set<string> | undefined;

export class Parser {
  source: string;
  tokens: Token[];
  uses: Set<ir.GlobalDecl>;
  pos = 0;
  outer: Pick<Scope, 'get'> | undefined;
  globals = new Map<string | ir.Node, Global>();
  scopes: Map<string | ir.Node, ir.Node>[] = [];
  result: ir.TypeNode = ir.voidType;
  // Single-declaration parsing leaves holes opaque, e.g. embedded GLSL from three.js.
  lowerExpressions = false;
  lowerHole?: (node: ir.Node) => ir.Node;

  constructor(source: string | ir.RawParts, scope?: Pick<Scope, 'get'>) {
    ({ source: this.source, tokens: this.tokens, uses: this.uses } = tokenize(source));
    this.outer = scope;
  }

  get token() {
    return this.tokens[this.pos] as Token;
  }

  get text() {
    return this.token.text;
  }

  error(expected: string, pos = this.pos): never {
    fail(this.source, (this.tokens[pos] as Token).pos, expected);
  }

  take(text: string) {
    if (this.text !== text) return false;
    this.pos++;
    return true;
  }

  expect(text: string) {
    if (!this.take(text)) this.error(text === '' ? 'end of input' : text === 'T>' ? '>' : text);
  }

  word() {
    if (!identifier(this.text)) this.error('identifier');
    return (this.tokens[this.pos++] as Token).text;
  }

  name() {
    const name = this.text;
    if (
      !identifier(name) ||
      name === '_' ||
      name.startsWith('__') ||
      (reserved ??= new Set(keywords.split(' '))).has(name)
    ) {
      this.error('identifier');
    }
    this.pos++;
    return name;
  }

  list<T>(end: string, next: () => T, empty = false) {
    const items: T[] = [];
    if (!empty || this.text !== end) {
      do {
        items.push(next());
      } while (this.take(',') && this.text !== end);
    }
    this.expect(end);
    return items;
  }

  lookup(key: string | ir.Node): ir.Node | undefined {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const node = this.scopes[i]?.get(key);
      if (node !== undefined) return node;
    }
    const global = this.globals.get(key);
    if (global) return this.resolve(global);
    return typeof key === 'string' ? this.outer?.get(key) : (this.lowerHole?.(key) ?? key);
  }

  bind(
    name: string | ir.Node,
    node: ir.Node,
    scope = this.scopes.at(-1) as Map<string | ir.Node, ir.Node>,
  ) {
    if (scope.has(name))
      this.error(typeof name === 'string' ? 'a fresh name, got ' + name : 'a fresh name');
    scope.set(name, node);
  }

  // Index declaration boundaries first. On a forward reference, parse the
  // referenced declaration immediately, with its own scope. No AST or fixups
  // are needed, even for an inferred type like const n = later().x.
  indexModule() {
    const enables: string[] = [];
    const roots: ir.GlobalDecl[] = [];
    while (this.text === 'enable' || this.text === 'requires' || this.text === 'diagnostic') {
      const directive = this.text;
      this.pos++;
      if (directive === 'diagnostic') {
        roots.push([ir.directiveKind, directive, this.diagnostic()]);
        this.expect(';');
      } else {
        const names = this.list(';', () => this.word());
        if (directive === 'enable') enables.push(...names);
        else roots.push([ir.directiveKind, directive, names]);
      }
    }
    const entries: Global[] = [];
    while (this.text) {
      if (this.take(';')) continue;
      const start = this.pos;
      while (this.take('@')) {
        this.word();
        if (this.text === '(') this.skip('(', ')');
      }
      const kind = this.text;
      if (!['fn', 'struct', 'var', 'const', 'override', 'alias', 'const_assert'].includes(kind)) {
        this.error('a module declaration');
      }
      this.pos++;
      if (kind === 'var' && this.text === '<T') this.skip('<T', 'T>');
      const entry: Global = { start, end: 0, name: undefined };
      if (kind !== 'const_assert') {
        const hole = this.token.node;
        if (this.text === '$' && typeof hole === 'object' && hole[0] === ir.rawDeclKind) {
          this.pos++;
          entry.name = hole[2];
          this.globals.set(hole, entry);
        } else {
          entry.name = this.name();
          if (this.globals.has(entry.name)) this.error('a fresh name', this.pos - 1);
          this.globals.set(entry.name, entry);
        }
      }
      const block = kind === 'fn' || kind === 'struct';
      while (this.text && this.text !== ';' && this.text !== '{') this.pos++;
      if (block) this.skip('{', '}');
      else this.expect(';');
      entry.end = this.pos;
      entries.push(entry);
    }
    return { roots, enables, entries };
  }

  module({ roots, enables, entries } = this.indexModule()): ir.Module {
    for (const entry of entries) roots.push(this.resolve(entry));
    if (this.uses.size && !roots.some((root) => root[0] === ir.fnKind)) roots.unshift(...this.uses);
    return { roots, enables };
  }

  skip(open: string, close: string) {
    this.expect(open);
    let depth = 1;
    while (depth) {
      if (!this.text) this.error(close);
      if (this.take(open)) depth++;
      else if (this.take(close)) depth--;
      else this.pos++;
    }
  }

  resolve(entry: Global): ir.GlobalDecl {
    if (entry.decl) return entry.decl;
    if (entry.parsing) this.error('an acyclic declaration');
    entry.parsing = true;
    const pos = this.pos,
      scopes = this.scopes,
      result = this.result;
    this.pos = entry.start;
    this.scopes = [];
    entry.decl = this.global(entry);
    if (this.pos !== entry.end) this.error('end of declaration');
    this.pos = pos;
    this.scopes = scopes;
    this.result = result;
    return entry.decl;
  }

  // fnCore substitutes matching externals in both the parameter list and body.
  // Unwrap exactly one identifier so body lookups find the same scope key.
  parameterName(): string | ir.ValueDecl {
    const hole = this.token.node;
    if (hole !== undefined && ir.isValueDecl(hole) && this.take('$')) return hole;
    if (typeof hole === 'object' && hole[0] === ir.rawExprKind && this.take('$')) {
      const nested = new Parser(hole[2]);
      const id = nested.parameterName();
      nested.expect('');
      return id;
    }
    return this.name();
  }

  global(entry: Global): ir.GlobalDecl {
    const attrs = this.attrs();
    const keyword = this.text;
    this.pos++;
    const name = entry.name;
    if (keyword === 'fn') {
      this.pos++;
      this.expect('(');
      const scope = new Map<string | ir.Node, ir.Node>();
      const params = this.list(
        ')',
        (): ir.ParamDecl => {
          const attr = this.attrs();
          const id = this.parameterName();
          this.expect(':');
          const param: ir.ParamDecl = [
            ir.paramKind,
            this.type(),
            typeof id === 'string' ? id : id[2],
            attr,
          ];
          this.bind(id, param, scope);
          return param;
        },
        true,
      );
      const arrow = this.take('->');
      const returns = arrow ? this.attrs() : [];
      this.result = arrow ? this.type() : ir.voidType;
      const body: ir.Stmt[] = [];
      // fnCore places dependencies before the parameter list. They emit no
      // text, and belong to the function even if its body never names them.
      for (const dep of this.uses) body.push([ir.useKind, dep]);
      const fn: ir.FnDecl = [
        ir.fnKind,
        this.result,
        name,
        params,
        [ir.blockKind, body],
        attrs,
        returns,
      ];
      entry.decl = fn;
      this.scopes.push(scope);
      attrs.push(...this.attrs());
      this.expect('{');
      this.statements(body);
      this.expect('}');
      return fn;
    }
    if (keyword !== 'var' && keyword !== 'override' && attrs.length)
      this.error('fn, var or override', entry.start);
    if (keyword === 'const_assert') return this.assertion();
    if (keyword === 'struct') {
      this.pos++;
      this.expect('{');
      return [
        ir.structKind,
        name,
        this.list('}', (): ir.StructMemberNode => {
          const a = this.attrs();
          const field = this.word();
          this.expect(':');
          return [field, this.type(), a];
        }),
      ];
    }
    if (keyword === 'alias') {
      this.pos++;
      this.expect('=');
      const type = this.type();
      this.expect(';');
      return [ir.aliasKind, type, name];
    }
    let space: ir.AddressSpace | undefined;
    let mode: ir.AccessMode | undefined;
    if (this.take('<T')) {
      space = this.name() as ir.AddressSpace;
      if (this.comma()) mode = this.name() as ir.AccessMode;
      this.endType();
    }
    this.pos++;
    const [type, init] = this.initializer(keyword);
    this.expect(';');
    if (keyword === 'override') return [ir.overrideKind, type, name, init, attrs];
    if (keyword === 'const') return [ir.globalConstKind, type, name, init as ir.Expr];
    return [ir.globalVarKind, type, name, space ?? 'handle', mode, init, attrs];
  }

  initializer(keyword: string, local = false): [ir.TypeNode, ir.Expr | undefined] {
    const annotated = this.take(':') ? this.type() : undefined;
    const expr = this.take('=') ? this.expression() : undefined;
    if (!expr) {
      if (!annotated || keyword === 'let' || keyword === 'const') this.error('an initializer');
      return [annotated, undefined];
    }
    const t = annotated ?? (keyword === 'const' ? expr[1] : types.concrete(expr[1]));
    const value = types.convert(expr, t);
    // The flattener omits local type annotations. Preserve the conversion of
    // a whole abstract expression, e.g. let x: f32 = 3 / 2.
    if (local && annotated && value === expr) {
      const base = types.basis(expr[1]);
      if (base === ir.abstractInt || base === ir.abstractFloat)
        return [t, [ir.constructKind, t, [expr]]];
    }
    return [t, value];
  }

  assertion(): ir.ConstAssertNode {
    const condition = this.expression();
    this.expect(';');
    return [ir.constAssertKind, condition];
  }

  diagnostic() {
    this.expect('(');
    const severity = this.word();
    this.expect(',');
    const rule = this.word() + (this.take('.') ? '.' + this.word() : '');
    this.take(',');
    this.expect(')');
    return [severity, rule];
  }

  attrs(): ir.AttributeNode[] {
    const result: ir.AttributeNode[] = [];
    while (this.take('@')) {
      const name = this.word();
      const kind = Object.hasOwn(attributes, name) ? attributes[name] : undefined;
      if (name === 'diagnostic') {
        result.push([ir.attributeKind, name, this.diagnostic()]);
      } else if (
        kind === ir.vertex ||
        kind === ir.fragment ||
        kind === ir.compute ||
        kind === ir.invariant
      ) {
        result.push(kind);
      } else if (name === 'must_use' || name === 'const') {
        result.push([ir.attributeKind, name, []]);
      } else if (
        !kind &&
        !['builtin', 'interpolate', 'id', 'blend_src', 'subgroup_size'].includes(name)
      ) {
        const args = this.take('(') ? this.list(')', () => this.expression(), true) : [];
        result.push([ir.attributeKind, name, args]);
      } else {
        this.expect('(');
        if (name === 'builtin' || name === 'interpolate') {
          const values = this.list(')', () => this.word());
          if (values.length > (name === 'builtin' ? 1 : 2)) this.error('fewer attribute arguments');
          result.push(
            name === 'builtin'
              ? [ir.builtinKind, values[0] as string]
              : [
                  ir.interpolateKind,
                  ...(values as [ir.InterpolationType, ir.InterpolationSampling?]),
                ],
          );
        } else {
          const args = this.list(')', () => this.expression());
          const values = args.map(types.integer);
          if (args.length > (kind === ir.workgroupSizeKind ? 3 : 1))
            this.error('fewer attribute arguments');
          result.push(
            kind && !values.includes(undefined)
              ? ([kind, ...(values as [number, number?, number?])] as ir.AttributeNode)
              : [ir.attributeKind, name, args],
          );
        }
      }
    }
    return result;
  }

  comma() {
    return this.take(',') && this.text !== 'T>';
  }

  endType() {
    this.take(',');
    this.expect('T>');
  }

  type(): ir.TypeNode {
    const token = this.token;
    if (this.take('$')) {
      const node = this.lookup(token.node as ir.Node);
      return (node !== undefined && declaredType(node)) || this.error('a type hole', this.pos - 1);
    }
    const name = this.name();
    const ref = this.lookup(name);
    if (ref !== undefined) return declaredType(ref) ?? this.error('a type', this.pos - 1);
    return this.predeclared(name) ?? [ir.externalNameKind, name];
  }

  predeclared(name: string): ir.TypeNode | undefined {
    if (Object.hasOwn(simple, name)) return simple[name];
    const shape = composite(name);
    if (!this.take('<T')) {
      if (name === 'buffer') return [ir.bufferKind, 0];
      return shape;
    }
    let t: ir.TypeNode;
    if (name === 'ptr') {
      const space = this.name() as ir.AddressSpace;
      this.expect(',');
      const inner = this.type();
      const access = this.comma() ? (this.name() as ir.AccessMode) : types.access(space);
      t = [ir.ptrKind, space, inner, access];
    } else if (name === 'array') {
      const element = this.type();
      const count = this.comma() ? this.expression() : undefined;
      const n = count && types.integer(count);
      t =
        count && n === undefined
          ? [ir.arrayExprKind, element, count]
          : [ir.arrayKind, element, n ?? 0];
    } else if (name === 'buffer') {
      t = [ir.bufferKind, types.integer(this.expression()) ?? this.error('constant byte count')];
    } else if (name === 'atomic') {
      t = [ir.atomicKind, this.type() as ir.AtomicTypeNode[1]];
    } else if (shape && typeof shape !== 'number' && shape[1] === undefined) {
      t = types.shape(shape[0], this.type());
    } else if (Object.hasOwn(textures, name)) {
      const kind = textures[name] as number;
      if (kind >= ir.textureStorage1dKind) {
        const format = this.name();
        this.expect(',');
        t = [kind, format, this.name()] as ir.StorageTextureTypeNode;
      } else {
        t = [kind, this.type()] as ir.SampledTextureTypeNode;
      }
    } else this.error('a template type', this.pos - 2);
    this.endType();
    return t;
  }

  // WGSL's binary operators form a partial order. A bitwise chain accepts
  // only unary operands. A shift may replace an additive expression, but
  // cannot mix with arithmetic unless one of the two is parenthesized.
  expression(): ir.Expr {
    let value = this.unary();
    const op = this.text;
    if (op === '&' || op === '|' || op === '^') {
      while (this.take(op)) value = types.binary(op, value, this.unary());
      return value;
    }
    value = this.relational(value);
    const logical = this.text;
    if (logical === '&&' || logical === '||') {
      while (this.take(logical))
        value = types.binary(logical, value, this.relational(this.unary()));
    }
    return value;
  }

  relational(first: ir.Expr): ir.Expr {
    const lhs = this.arithmetic(first);
    const op = this.text;
    if (op === '<' || op === '>' || op === '<=' || op === '>=' || op === '==' || op === '!=') {
      this.pos++;
      return types.binary(op, lhs, this.arithmetic(this.unary()));
    }
    return lhs;
  }

  arithmetic(first: ir.Expr): ir.Expr {
    const shift = this.text;
    if (shift === '<<' || shift === '>>') {
      this.pos++;
      return types.binary(shift, first, this.unary());
    }
    let lhs = this.product(first);
    while (this.text === '+' || this.text === '-') {
      const op = this.text;
      this.pos++;
      lhs = types.binary(op, lhs, this.product(this.unary()));
    }
    return lhs;
  }

  product(lhs: ir.Expr): ir.Expr {
    while (this.text === '*' || this.text === '/' || this.text === '%') {
      const op = this.text;
      this.pos++;
      lhs = types.binary(op, lhs, this.unary());
    }
    return lhs;
  }

  unary(): ir.Expr {
    const op = this.text;
    if (op === '-' || op === '!' || op === '~' || op === '&' || op === '*') {
      this.pos++;
      const x = this.unary();
      if (op === '&') return [ir.addressOfKind, types.pointer(x), x];
      if (op === '*') return [ir.derefKind, types.unwrap(x[1]), x];
      return [ir.unaryKind, op === '!' && !ir.isVectorType(x[1]) ? ir.bool : x[1], op, x];
    }
    let x = this.primary();
    for (;;) {
      if (this.take('.')) {
        x = types.member(x, this.word());
      } else if (this.take('[')) {
        x = types.index(x, this.expression());
        this.expect(']');
      } else return x;
    }
  }

  rawExpression(type: ir.TypeNode): ir.Expr {
    const expression = this.expression();
    this.expect('');
    if (expression[1] === ir.voidType && type !== ir.voidType) {
      if (expression[0] === ir.externalValueKind)
        return [ir.externalValueKind, type, expression[2]];
      if (expression[0] === ir.callKind) return [ir.callKind, type, expression[2], expression[3]];
    }
    return types.convert(expression, type);
  }

  primary(): ir.Expr {
    const token = this.token;
    if (this.take('(')) {
      const expr = this.expression();
      this.expect(')');
      return expr;
    }
    if (this.take('#')) return token.node as ir.LiteralNode;
    if (this.take('true') || this.take('false'))
      return [ir.literalKind, ir.bool, token.text === 'true'];
    const hole = this.take('$');
    const name = hole ? '$' : this.name();
    const ref = this.lookup(hole ? (token.node as ir.Node) : name);
    if (this.lowerExpressions && typeof ref === 'object' && ref[0] === ir.rawExprKind) {
      // One rawCodeSnippet can refer to different locals at different use sites.
      const nested = new Parser(ref[2], { get: (id) => this.lookup(id) });
      nested.scopes = this.scopes;
      nested.lowerExpressions = true;
      return nested.rawExpression(ref[1]);
    }
    if (ref !== undefined && ir.isExpr(ref)) return ref;
    if (this.text !== '(' && this.text !== '<T') {
      if (ref === undefined || (typeof ref === 'object' && ref[0] === ir.externalNameKind)) {
        return [ir.externalValueKind, ir.voidType, ref ?? [ir.externalNameKind, name]];
      }
      return this.error('a value', this.pos - 1);
    }
    const templated =
      ref === undefined &&
      (name === 'bitcast' || name === 'bufferView' || name === 'bufferArrayView');
    let type: ir.TypeNode | undefined;
    if (templated) {
      this.expect('<T');
      type = this.type();
      this.endType();
    } else if (ref === undefined) {
      type = this.predeclared(name);
    } else if (typeof ref !== 'object' || ref[0] !== ir.externalNameKind) {
      type = declaredType(ref);
    }
    this.expect('(');
    const args = this.list(')', () => this.expression(), true);
    if (templated && type !== undefined) {
      const ptr = args[0]?.[1];
      if (name !== 'bitcast') {
        type =
          typeof ptr === 'object' && ptr[0] === ir.ptrKind
            ? [ir.ptrKind, ptr[1], type, ptr[3]]
            : ir.voidType;
      }
      return [ir.builtinCallKind, type, name, args];
    }
    if (typeof ref === 'object' && (ref[0] === ir.fnKind || ref[0] === ir.rawDeclKind)) {
      if (ref[0] === ir.fnKind) {
        for (let i = 0; i < args.length; i++) {
          const param = ref[3][i];
          if (param) args[i] = types.convert(args[i] as ir.Expr, param[1]);
        }
      }
      return [ir.callKind, ref[1], ref, args];
    }
    if (name === 'array' && ref === undefined && !type) {
      const initial = args[0]?.[1] ?? ir.voidType;
      const base = types.infer(args);
      const element =
        ir.isVectorType(initial) || ir.isMatrixType(initial) ? types.shape(initial[0], base) : base;
      type = [ir.arrayKind, element, args.length];
    }
    if (type !== undefined) {
      if ((ir.isVectorType(type) || ir.isMatrixType(type)) && type[1] === undefined) {
        type = types.shape(type[0], types.infer(args, ir.isMatrixType(type)));
      } else if (
        args.length === 1 &&
        (ir.isVectorType(type) || ir.isMatrixType(type)) &&
        ir.kindOf((args[0] as ir.Expr)[1]) === type[0]
      ) {
        // A conversion acts on the whole operand. In vec2i(vec2(1.5))
        // the inner constructor must still accept floating-point values.
        return [ir.constructKind, type, args];
      }
      for (let i = 0; i < args.length; i++) {
        const expected = types.array(type)
          ? type[1]
          : typeof type === 'object' && type[0] === ir.structKind
            ? type[2][i]?.[1]
            : types.basis(type);
        if (expected !== undefined) args[i] = types.convert(args[i] as ir.Expr, expected);
      }
      return [ir.constructKind, type, args];
    }
    if (ref === undefined) {
      const result = builtin(name, args);
      if (result !== undefined) return [ir.builtinCallKind, result, name, args];
    }
    return [
      ir.callKind,
      ir.voidType,
      typeof ref === 'object' && ref[0] === ir.externalNameKind ? ref : [ir.externalNameKind, name],
      args,
    ];
  }

  statements(out: ir.Stmt[], loop = false, continuing = false) {
    while (this.text && this.text !== '}') {
      if (loop && this.text === 'continuing') break;
      if (this.take(';')) continue;
      const stmt = this.statement(continuing);
      out.push(stmt);
      if (typeof stmt === 'object' && stmt[0] === ir.breakIfKind) break;
    }
  }

  block(continuing = false): ir.BlockNode {
    const attrs = this.text === '@' ? this.attrs() : undefined;
    this.expect('{');
    const out: ir.Stmt[] = [];
    this.scopes.push(new Map());
    this.statements(out, false, continuing);
    this.scopes.pop();
    this.expect('}');
    const block: ir.BlockNode = [ir.blockKind, out];
    return attrs ? [ir.blockKind, [[ir.attributedStmtKind, attrs, block]]] : block;
  }

  conditional(): ir.IfNode {
    const cond = this.expression();
    const then = this.block();
    const otherwise = this.take('else')
      ? this.take('if')
        ? this.conditional()
        : this.block()
      : undefined;
    return [ir.ifKind, cond, then, otherwise];
  }

  statement(continuing: boolean): ir.Stmt {
    if (this.text === '@') {
      const attrs = this.attrs();
      return [ir.attributedStmtKind, attrs, this.statement(continuing)];
    }
    if (this.text === '{') return this.block();
    if (this.take('if')) return this.conditional();
    if (this.take('while')) return [ir.whileKind, this.expression(), this.block()];
    if (this.take('for')) {
      this.scopes.push(new Map());
      this.expect('(');
      const init = this.text === ';' ? undefined : this.simple(true);
      this.expect(';');
      const condition = this.text === ';' ? undefined : this.expression();
      this.expect(';');
      const update = this.text === ')' ? undefined : this.simple(false);
      this.expect(')');
      const body = this.block();
      this.scopes.pop();
      return [ir.forKind, init, condition, update, body];
    }
    if (this.take('loop')) {
      const attrs = this.attrs();
      this.expect('{');
      this.scopes.push(new Map());
      const body: ir.Stmt[] = [];
      this.statements(body, true);
      // The continuing block sees declarations in the loop's outer block.
      const tail = this.take('continuing') ? this.block(true) : undefined;
      this.expect('}');
      this.scopes.pop();
      const stmt: ir.LoopNode = [ir.loopKind, [ir.blockKind, body], tail];
      return attrs.length ? [ir.attributedStmtKind, attrs, stmt] : stmt;
    }
    if (this.take('switch')) {
      const selector = this.expression();
      const clauses: ir.SwitchClause[] = [];
      const attrs = this.attrs();
      this.expect('{');
      while (!this.take('}')) {
        const selectors: (ir.Expr | undefined)[] = [];
        if (this.take('default')) selectors.push(undefined);
        else {
          this.expect('case');
          do {
            selectors.push(
              this.take('default') ? undefined : types.convert(this.expression(), selector[1]),
            );
          } while (this.take(',') && this.text !== ':' && this.text !== '{' && this.text !== '@');
        }
        this.take(':');
        clauses.push([selectors, this.block()]);
      }
      const stmt: ir.SwitchNode = [ir.switchKind, selector, clauses];
      return attrs.length ? [ir.attributedStmtKind, attrs, stmt] : stmt;
    }
    if (this.take('const_assert')) return this.assertion();
    let stmt: ir.Stmt;
    if (this.take('return')) {
      stmt = [
        ir.returnKind,
        this.text === ';' ? undefined : types.convert(this.expression(), this.result),
      ];
    } else if (this.take('break')) {
      stmt = continuing && this.take('if') ? [ir.breakIfKind, this.expression()] : ir.breakStmt;
    } else if (this.take('continue')) stmt = ir.continueStmt;
    else if (this.take('discard')) stmt = ir.discardStmt;
    else stmt = this.simple(true);
    this.expect(';');
    return stmt;
  }

  simple(declaration: boolean): ir.Stmt {
    const word = this.text;
    if (declaration && (word === 'var' || word === 'const' || word === 'let')) {
      this.pos++;
      if (word === 'var' && this.take('<T')) {
        this.expect('function');
        this.endType();
      }
      const name = this.name();
      const [type, init] = this.initializer(word, true);
      const local: ir.LocalDecl =
        word === 'var'
          ? [ir.varKind, type, name, init]
          : [word === 'let' ? ir.letKind : ir.constKind, type, name, init as ir.Expr];
      this.bind(name, local);
      return local;
    }
    if (this.take('_')) {
      this.expect('=');
      return [ir.assignKind, '=', undefined, this.expression()];
    }
    const lhs = this.unary();
    if (lhs[0] === ir.callKind || lhs[0] === ir.builtinCallKind || lhs[0] === ir.rawExprKind)
      return lhs;
    if (
      lhs[0] === ir.literalKind ||
      lhs[0] === ir.constructKind ||
      lhs[0] === ir.binaryKind ||
      lhs[0] === ir.unaryKind
    ) {
      this.error('an assignment target or a call');
    }
    if (this.take('++')) return [ir.incrementKind, lhs];
    if (this.take('--')) return [ir.decrementKind, lhs];
    const op = this.text;
    if (!['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>='].includes(op))
      this.error('assignment or call');
    this.pos++;
    return [
      ir.assignKind,
      op as ir.AssignmentOperator,
      lhs,
      types.convert(this.expression(), op === '<<=' || op === '>>=' ? ir.u32 : lhs[1]),
    ];
  }
}
