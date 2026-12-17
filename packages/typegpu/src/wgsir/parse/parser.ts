import * as ir from '../index.ts';
import { fail, tokensOf, type Token } from './tokens.ts';
import { builtinResult } from '../builtinTypes.ts';
import { matOf, vecOf } from '../typeNodes.ts';
import * as types from '../typing.ts';
import { bannedTokens } from '../../nameUtils.ts';

export type Scope = Pick<ReadonlyMap<string, ir.Node>, 'get'>;

interface Global {
  start: number;
  end: number;
  name: string | undefined;
  decl?: ir.RootNode;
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
  id: ir.idKind,
  blend_src: ir.blendSrcKind,
  subgroup_size: ir.subgroupSizeKind,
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

function composite(name: string, basis: ir.TypeNode): ir.TypeNode | undefined {
  const match = /^(?:vec([234])([fiuh]?)|mat([234])x([234])([fh]?))$/.exec(name);
  if (!match) return;
  const suffix = match[2] ?? match[5];
  const component = suffix === 'h' ? ir.f16 : suffix ? simple[suffix + '32'] : basis;
  if (component === undefined || !types.isScalar(component)) return;
  if (match[1]) return vecOf(Number(match[1]) as 2 | 3 | 4, component);
  if (component === ir.f32 || component === ir.f16 || component === ir.abstractFloat)
    return matOf(Number(match[3]) as 2 | 3 | 4, Number(match[4]) as 2 | 3 | 4, component);
}

function value(expr: ir.ExprNode): ir.AttributeValue {
  return expr[0] === ir.literalKind &&
    expr[1] === ir.abstractInt &&
    typeof expr[2] === 'number' &&
    expr[2] >= 0
    ? expr[2]
    : expr;
}

function declaredType(node: ir.Node): ir.TypeNode | undefined {
  if (ir.isType(node)) return node;
  if (typeof node !== 'number' && node[0] === ir.aliasKind) return node[1];
}

function compound(stmts: ir.StmtNode[], attrs?: ir.AttributeNode[]): ir.BlockNode {
  return attrs?.length ? [ir.blockKind, stmts, attrs] : [ir.blockKind, stmts];
}

export class Parser {
  source: string;
  tokens: Token[];
  uses?: () => ir.RootNode[];
  self?: string | undefined;
  lowerHole?: (hole: ir.Node, scope: Scope) => ir.Node;
  returnType: ir.TypeNode | undefined;
  pos = 0;
  outer: Scope | undefined;
  globals = new Map<string, Global>();
  scopes: Map<string | ir.Node, ir.Node>[] = [];
  constructor(source: string | ir.RawParts, scope?: Scope) {
    ({ source: this.source, tokens: this.tokens } = tokensOf(source));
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
    if (!this.take(text))
      this.error(text === '' ? 'end of input' : text === 'T>' ? '>' : text === '<T' ? '<' : text);
  }

  word() {
    if (!this.token.ident) this.error('identifier');
    return (this.tokens[this.pos++] as Token).text;
  }

  name() {
    const name = this.text;
    if (
      !this.token.ident ||
      name === '_' ||
      name.startsWith('__') ||
      (bannedTokens.has(name) && name !== 'sampler' && name !== 'storage' && name !== 'uniform')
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
    if (typeof key !== 'string')
      return this.lowerHole?.(key, { get: (id) => this.lookup(id) }) ?? key;
    const global = this.globals.get(key);
    return global ? this.resolve(global) : this.outer?.get(key);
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
    const directives: ir.DirectiveNode[] = [];
    while (this.text === 'enable' || this.text === 'requires' || this.text === 'diagnostic') {
      const directive = this.text;
      this.pos++;
      if (directive === 'diagnostic') {
        directives.push(this.diagnostic());
        this.expect(';');
      } else {
        const names = this.list(';', () => this.word());
        for (const name of names)
          directives.push([directive === 'enable' ? ir.enableKind : ir.requiresKind, name]);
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
        if (hole === ir.rawSelf) {
          this.pos++;
          entry.name = this.self;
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
    return { directives, entries };
  }

  module(): ir.Module {
    const { directives, entries } = this.indexModule();
    const roots = entries.map((entry) => this.resolve(entry));

    return { roots, directives: [...new Map(directives.map((d) => [d.join(' '), d])).values()] };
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

  resolve(entry: Global): ir.RootNode {
    if (entry.decl) return entry.decl;
    if (entry.parsing) this.error('an acyclic declaration');
    entry.parsing = true;
    const pos = this.pos,
      scopes = this.scopes;
    this.pos = entry.start;
    this.scopes = [];
    entry.decl = this.global(entry);
    if (this.pos !== entry.end) this.error('end of declaration');
    this.pos = pos;
    this.scopes = scopes;

    return entry.decl;
  }

  functionBody(scope: Map<string | ir.Node, ir.Node>, result: ir.TypeNode): ir.BlockNode {
    const body: ir.StmtNode[] = [];
    // A raw function can depend on a declaration even when the body never names it.
    for (const dep of this.uses?.() ?? []) body.push([ir.useKind, dep]);
    this.scopes.push(scope);
    const previous = this.returnType;
    this.returnType = result;
    const attrs = this.attrs();
    this.expect('{');
    this.statements(body);
    this.expect('}');
    this.returnType = previous;
    this.scopes.pop();
    return compound(body, attrs);
  }

  global(entry: Global): ir.RootNode {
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
          const hole = this.token.node;
          const id = hole && ir.isValueDecl(hole) && this.take('<hole>') ? hole : this.name();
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
      const result = arrow ? this.type() : ir.voidType;
      return [ir.fnKind, result, name, params, this.functionBody(scope, result), attrs, returns];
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
    let space: ir.GlobalVarDecl[5] = 'handle';
    let mode: ir.AccessMode | undefined;
    if (this.take('<T')) {
      const address = this.addressSpace();
      if (address === 'function') this.error('a module address space', this.pos - 1);
      space = address;
      if (this.comma()) mode = this.accessMode();
      this.endType();
    }
    this.pos++;
    const [type, init] = this.initializer(keyword);
    this.expect(';');
    if (keyword === 'override') return [ir.overrideKind, type, name, init, attrs];
    if (keyword === 'const') return [ir.globalConstKind, type, name, init as ir.ExprNode];
    return [
      ir.globalVarKind,
      type,
      name,
      init,
      attrs,
      space,
      space === 'storage' ? (mode ?? 'read') : undefined,
    ];
  }

  initializer(keyword: string): [ir.TypeNode, ir.ExprNode | undefined] {
    const annotated = this.take(':') ? this.type() : undefined;
    const expr = this.take('=') ? this.expression() : undefined;
    if (!expr) {
      if (!annotated || keyword === 'let' || keyword === 'const') this.error('an initializer');
      return [annotated, undefined];
    }
    return [annotated ?? (keyword === 'const' ? expr[1] : types.concretize(expr[1])), expr];
  }

  assertion(): ir.ConstAssertNode {
    const condition = this.expression();
    this.expect(';');
    return [ir.constAssertKind, condition];
  }

  diagnostic(): ir.DiagnosticAttributeNode {
    this.expect('(');
    const severity = this.word();
    this.expect(',');
    const rule = this.word() + (this.take('.') ? '.' + this.word() : '');
    this.take(',');
    this.expect(')');
    if (!['error', 'warning', 'info', 'off'].includes(severity))
      this.error('a diagnostic severity');
    return [ir.diagnosticKind, severity as ir.DiagnosticSeverity, rule];
  }

  attrs(): ir.AttributeNode[] {
    const result: ir.AttributeNode[] = [];
    while (this.take('@')) {
      const name = this.word();
      const kind = Object.hasOwn(attributes, name) ? attributes[name] : undefined;
      if (name === 'diagnostic') {
        result.push(this.diagnostic());
      } else if (
        kind === ir.vertex ||
        kind === ir.fragment ||
        kind === ir.compute ||
        kind === ir.invariant
      ) {
        result.push(kind);
      } else if (name === 'must_use') {
        result.push(ir.mustUse);
      } else if (!kind && name !== 'builtin' && name !== 'interpolate') {
        this.error('a WGSL attribute', this.pos - 1);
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
          const [x, y = 1, z = 1] = args.map(value);
          if (args.length > (kind === ir.workgroupSizeKind ? 3 : 1))
            this.error('fewer attribute arguments');
          result.push(
            kind === ir.workgroupSizeKind
              ? [kind, x as ir.AttributeValue, y, z]
              : ([kind, x] as ir.AttributeNode),
          );
        }
      }
    }
    return result;
  }

  addressSpace(): ir.AddressSpace {
    const space = this.word();
    if (
      !['function', 'private', 'workgroup', 'uniform', 'storage', 'immediate', 'handle'].includes(
        space,
      )
    )
      this.error('an address space', this.pos - 1);
    return space as ir.AddressSpace;
  }

  accessMode(): ir.AccessMode {
    const mode = this.word();
    if (mode !== 'read' && mode !== 'read_write' && mode !== 'write')
      this.error('an access mode', this.pos - 1);
    return mode;
  }

  comma() {
    return this.take(',') && this.text !== 'T>';
  }

  endType() {
    if (this.tokens[this.pos - 1]?.text !== ',') this.take(',');
    this.expect('T>');
  }

  type(): ir.TypeNode {
    const token = this.token;
    if (this.take('<hole>')) {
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
    if (!this.take('<T')) {
      if (name === 'buffer') return [ir.bufferKind, 0];
      return composite(name, ir.voidType);
    }
    let t: ir.TypeNode;
    if (name === 'ptr') {
      const space = this.addressSpace();
      this.expect(',');
      const inner = this.type();
      const access = this.comma() ? this.accessMode() : types.defaultAccess(space);
      t = [ir.ptrKind, space, inner, access];
    } else if (name === 'array') {
      const element = this.type();
      const count = this.comma() ? this.expression() : undefined;
      t = [ir.arrayKind, element, count ? value(count) : 0];
    } else if (name === 'buffer') {
      t = [ir.bufferKind, value(this.expression())];
    } else if (name === 'atomic') {
      const element = this.type();
      if (
        element !== ir.i32 &&
        element !== ir.u32 &&
        !(types.isVector(element) && element[0] === ir.vec2Kind && element[1] === ir.u32)
      )
        this.error('i32, u32 or vec2u', this.pos - 1);
      t = [ir.atomicKind, element as ir.AtomicTypeNode[1]];
    } else if (/^(vec[234]|mat[234]x[234])$/.test(name)) {
      t = composite(name, this.type()) ?? this.error('a scalar component');
    } else if (Object.hasOwn(textures, name)) {
      const kind = textures[name] as number;
      if (kind >= ir.textureStorage1dKind) {
        const format = this.name();
        this.expect(',');
        t = [kind, format, this.accessMode()] as ir.StorageTextureTypeNode;
      } else {
        const sample = this.type();
        if (sample !== ir.f32 && sample !== ir.i32 && sample !== ir.u32)
          this.error('f32, i32 or u32', this.pos - 1);
        t = [kind, sample] as ir.SampledTextureTypeNode;
      }
    } else this.error('a template type', this.pos - 2);
    this.endType();
    return t;
  }

  // WGSL's binary operators form a partial order. A bitwise chain accepts
  // only unary operands. A shift may replace an additive expression, but
  // cannot mix with arithmetic unless one of the two is parenthesized.
  expression(unaryOnly = false): ir.ExprNode {
    const start = this.pos;
    try {
      return unaryOnly ? this.unary() : this.infix();
    } catch (e) {
      if (e instanceof types.SignatureError) this.error(e.message.replace(/^expected /, ''), start);
      throw e;
    }
  }

  infix(): ir.ExprNode {
    let value = this.unary();
    const op = this.text;
    if (op === '&' || op === '|' || op === '^') {
      while (this.take(op)) value = this.binary(op, value, this.unary());
      return value;
    }
    value = this.relational(value);
    const logical = this.text;
    if (logical === '&&' || logical === '||') {
      while (this.take(logical)) value = this.binary(logical, value, this.relational(this.unary()));
    }
    return value;
  }

  relational(first: ir.ExprNode): ir.ExprNode {
    const lhs = this.arithmetic(first);
    const op = this.text;
    if (op === '<' || op === '>' || op === '<=' || op === '>=' || op === '==' || op === '!=') {
      this.pos++;
      return this.binary(op, lhs, this.arithmetic(this.unary()));
    }
    return lhs;
  }

  arithmetic(first: ir.ExprNode): ir.ExprNode {
    const shift = this.text;
    if (shift === '<<' || shift === '>>') {
      this.pos++;
      return this.binary(shift, first, this.unary());
    }
    let lhs = this.product(first);
    while (this.text === '+' || this.text === '-') {
      const op = this.text;
      this.pos++;
      lhs = this.binary(op, lhs, this.product(this.unary()));
    }
    return lhs;
  }

  product(lhs: ir.ExprNode): ir.ExprNode {
    while (this.text === '*' || this.text === '/' || this.text === '%') {
      const op = this.text;
      this.pos++;
      lhs = this.binary(op, lhs, this.unary());
    }
    return lhs;
  }

  unary(): ir.ExprNode {
    const op = this.text;
    if (op === '-' || op === '!' || op === '~' || op === '&' || op === '*') {
      this.pos++;
      const x = this.unary();
      if (op === '-' && x[0] === ir.literalKind && typeof x[2] !== 'boolean' && x[1] !== ir.u32) {
        const n = -x[2];
        return [ir.literalKind, x[1], n === 0 && types.isIntegerScalar(x[1]) ? 0 : n];
      }
      const result =
        x[1] === ir.unresolvedType
          ? ir.unresolvedType
          : op === '&'
            ? types.addressOf(x)
            : types.unarySignature(op, x[1]).returnType;
      return [ir.unaryKind, result, op, x];
    }
    let x = this.primary();
    for (;;) {
      if (this.take('.')) {
        const field = this.word();
        const t = types.derefType(x[1]);
        if (types.isVector(t)) {
          if (!types.isValidSwizzle(field)) this.error('a vector swizzle', this.pos - 1);
          x = [ir.swizzleKind, types.swizzleType(t, field.length), x, field];
        } else {
          const struct = types.structOf(t);
          x = [
            ir.memberKind,
            struct
              ? (types.memberType(struct, field) ?? this.error('a struct member', this.pos - 1))
              : ir.unresolvedType,
            x,
            field,
          ];
        }
      } else if (this.take('[')) {
        const index = this.expression();
        this.expect(']');
        x = [ir.indexKind, types.indexType(x[1]) ?? ir.unresolvedType, x, index];
      } else return x;
    }
  }

  binary(op: ir.BinaryOperator, lhs: ir.ExprNode, rhs: ir.ExprNode): ir.BinaryNode {
    const result =
      lhs[1] === ir.unresolvedType || rhs[1] === ir.unresolvedType
        ? ir.unresolvedType
        : types.binarySignature(op, lhs[1], rhs[1]).returnType;
    return [ir.binaryKind, result, op, lhs, rhs];
  }

  primary(): ir.ExprNode {
    const token = this.token;
    if (this.take('(')) {
      const expr = this.expression();
      this.expect(')');
      return expr;
    }
    if (token.node !== undefined && this.take('#')) return token.node as ir.LiteralNode;
    if (this.take('true') || this.take('false'))
      return [ir.literalKind, ir.bool, token.text === 'true'];
    const hole = this.take('<hole>');
    const name = hole ? '<hole>' : this.name();
    const ref = this.lookup(hole ? (token.node as ir.Node) : name);
    if (ref !== undefined && ir.isExpr(ref)) return ref;
    const external = typeof ref === 'object' && ref[0] === ir.externalNameKind ? ref : undefined;
    if (this.text !== '(' && this.text !== '<T') {
      if (ref !== undefined && !external) this.error('a value', this.pos - 1);
      return [ir.externalValueKind, ir.unresolvedType, external?.[1] ?? name];
    }
    let template: ir.TypeNode | undefined;
    let type: ir.TypeNode | undefined;
    if (
      ref === undefined &&
      (name === 'bitcast' || name === 'bufferView' || name === 'bufferArrayView')
    ) {
      this.expect('<T');
      template = this.type();
      this.endType();
    } else if (ref === undefined) type = this.predeclared(name);
    else if (!external) type = declaredType(ref);
    this.expect('(');
    const args = this.list(')', () => this.expression(), true);
    if (typeof ref === 'object' && (ref[0] === ir.fnKind || ref[0] === ir.rawDeclKind))
      return [ir.callKind, ref[1], ref, args];
    const ts = args.map(ir.typeOf);
    if (ref === undefined && !type && !ts.includes(ir.unresolvedType)) {
      if (name === 'array') type = [ir.arrayKind, types.commonType(ts), args.length];
      else if (/^(vec[234]|mat[234]x[234])$/.test(name))
        type = composite(name, types.commonBasis(ts, name.startsWith('mat')));
    }
    if (type !== undefined) {
      if (!ts.includes(ir.unresolvedType) && ir.kindOf(type) !== ir.externalNameKind)
        types.constructorSignature(type, ts);
      return [ir.constructKind, type, args];
    }
    if (ref === undefined) {
      const result = builtinResult(name, ts, template);
      if (result !== undefined) return [ir.builtinCallKind, result, name, args];
    }
    return [ir.callKind, ir.unresolvedType, external ?? [ir.externalNameKind, name], args];
  }

  statements(out: ir.StmtNode[], loop = false, continuing = false) {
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
    const out: ir.StmtNode[] = [];
    this.scopes.push(new Map());
    this.statements(out, false, continuing);
    this.scopes.pop();
    this.expect('}');
    return compound(out, attrs);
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

  statement(continuing: boolean): ir.StmtNode {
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
      const body: ir.StmtNode[] = [];
      this.statements(body, true);
      // The continuing block sees declarations in the loop's outer block.
      const tail = this.take('continuing') ? this.block(true) : undefined;
      this.expect('}');
      this.scopes.pop();
      return [ir.loopKind, compound(body, attrs), tail];
    }
    if (this.take('switch')) {
      const selector = this.expression();
      const clauses: ir.CaseClauseNode[] = [];
      const attrs = this.attrs();
      this.expect('{');
      while (!this.take('}')) {
        const selectors: ir.ExprNode[] = [];
        let isDefault = false;
        if (this.take('default')) isDefault = true;
        else {
          this.expect('case');
          do {
            if (this.take('default')) isDefault = true;
            else selectors.push(this.expression());
          } while (this.take(',') && this.text !== ':' && this.text !== '{' && this.text !== '@');
        }
        this.take(':');
        clauses.push([ir.caseClauseKind, isDefault, selectors, this.block()]);
      }
      return attrs.length
        ? [ir.switchKind, selector, clauses, attrs]
        : [ir.switchKind, selector, clauses];
    }
    if (this.take('const_assert')) return this.assertion();
    let stmt: ir.StmtNode;
    if (this.take('return')) {
      if (this.returnType === ir.voidType && this.text !== ';') this.error(';');
      if (this.returnType !== undefined && this.returnType !== ir.voidType && this.text === ';')
        this.error('a return value');
      stmt = [ir.returnKind, this.text === ';' ? undefined : this.expression()];
    } else if (this.take('break')) {
      stmt = continuing && this.take('if') ? [ir.breakIfKind, this.expression()] : ir.breakStmt;
    } else if (this.take('continue')) stmt = ir.continueStmt;
    else if (this.take('discard')) stmt = ir.discardStmt;
    else stmt = this.simple(true);
    this.expect(';');
    return stmt;
  }

  simple(declaration: boolean): ir.StmtNode {
    const word = this.text;
    if (declaration && (word === 'var' || word === 'const' || word === 'let')) {
      this.pos++;
      if (word === 'var' && this.take('<T')) {
        this.expect('function');
        this.endType();
      }
      const name = this.name();
      const [type, init] = this.initializer(word);
      const local: ir.LocalDecl =
        word === 'var'
          ? [ir.varKind, type, name, init]
          : [word === 'let' ? ir.letKind : ir.constKind, type, name, init as ir.ExprNode];
      this.bind(name, local);
      return local;
    }
    if (this.take('_')) {
      this.expect('=');
      return [ir.exprStmtKind, this.expression()];
    }
    const lhs = this.expression(true);
    if (lhs[0] === ir.callKind || lhs[0] === ir.builtinCallKind || lhs[0] === ir.rawExprKind)
      return [ir.exprStmtKind, lhs];
    if (
      lhs[0] === ir.literalKind ||
      lhs[0] === ir.constructKind ||
      lhs[0] === ir.binaryKind ||
      (lhs[0] === ir.unaryKind && lhs[2] !== '*')
    ) {
      this.error('an assignment target or a call');
    }
    if (this.take('++')) return [ir.incDecKind, '++', lhs];
    if (this.take('--')) return [ir.incDecKind, '--', lhs];
    const op = this.text;
    if (!['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>='].includes(op))
      this.error('assignment or call');
    this.pos++;
    return [ir.assignKind, op as ir.AssignmentOperator, lhs, this.expression()];
  }
}
