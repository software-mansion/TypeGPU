import * as ir from '../index.ts';
import {
  componentCount,
  componentOf,
  isVector,
  isMatrix,
  matrixColumns,
  matrixRows,
} from '../typing.ts';
import type { PrintContext, Printer } from '../flatten/shared.ts';
import { jsRuntime } from './runtime.ts';

const reserved =
  /^(arguments|eval|await|break|case|catch|class|const|continue|debugger|default|delete|do|else|enum|export|extends|false|finally|for|function|if|implements|import|in|instanceof|interface|let|new|null|package|private|protected|public|return|static|super|switch|this|throw|true|try|typeof|var|void|while|with|yield|Array|Math|Number|Boolean|undefined|NaN|Infinity)$/;
const quote = (s: string) => JSON.stringify(s);

function unsupported(what: string): never {
  throw new Error(`The JavaScript shader target does not support ${what}`);
}
function raw(): never {
  return unsupported('raw shader code. Pass lowerRaw from the optional WGSL parser for raw WGSL.');
}
function impossible(node: never): never {
  throw new Error(`Unknown JavaScript shader node ${ir.kindOf(node)}`);
}

function schema(t: ir.TypeNode): string {
  const c = componentOf(t);
  const suffix =
    c === ir.i32 ? 'i' : c === ir.u32 ? 'u' : c === ir.f16 ? 'h' : c === ir.bool ? 'b' : 'f';
  if (isVector(t)) return `$.vec${componentCount(t)}${suffix}`;
  return c === ir.f16 ? '$.f16' : `$.${suffix}32`;
}

function checkType(t: ir.TypeNode) {
  const k = ir.kindOf(t);
  if (k === ir.atomicKind) unsupported('atomics');
  if (k >= ir.texture1dKind && k <= ir.samplerComparison) unsupported('textures and samplers');
  if (k === ir.bufferKind) unsupported('untyped byte buffers');
  if (typeof t === 'object' && t[0] === ir.arrayKind) checkType(t[1]);
}

function binary(op: ir.BinaryOperator, lhs: ir.TypeNode, rhs: ir.TypeNode, a: string, b: string) {
  const c = componentOf(lhs);
  const integer = c === ir.i32 || c === ir.u32;
  if (
    op === '*' &&
    (isMatrix(lhs) || isMatrix(rhs)) &&
    typeof lhs === 'object' &&
    typeof rhs === 'object'
  ) {
    return `$.product(${a}, ${b}, ${c === ir.f16 ? '$.f16' : 'Math.fround'})`;
  }
  const scalar = (x: string, y: string) => {
    if (integer && op === '/') return `$.divide(${x}, ${y})`;
    if (integer && op === '*') return `Math.imul(${x}, ${y})`;
    const token = op === '>>' && c === ir.u32 ? '>>>' : op;
    return `(${x} ${token} ${y})`;
  };
  if (isVector(lhs) || isVector(rhs) || isMatrix(lhs) || isMatrix(rhs)) {
    return `$.lanes(($x, $y) => ${scalar('$x', '$y')}, ${a}, ${b})`;
  }
  return scalar(a, b);
}

function builtin(node: ir.BuiltinCallNode, args: string[]) {
  const [, t, name, operands] = node;
  if (name === 'dot' && (t === ir.i32 || t === ir.u32)) return `$.integerDot(${args.join(', ')})`;
  if (name === 'bitcast')
    return `$.bitcast(${schema((operands[0] as ir.ExprNode)[1])}, ${schema(t)})(${args[0]})`;
  if (
    !Object.hasOwn(jsRuntime.builtins, name) ||
    typeof jsRuntime.builtins[name as keyof typeof jsRuntime.builtins] !== 'function'
  ) {
    return unsupported(`builtin '${name}'`);
  }
  const fn = `$.builtins[${quote(name)}]`;
  if (name === 'extractBits') args.push(String(componentOf(t) === ir.i32));
  if (
    isVector(t) &&
    !/^(cross|normalize|reflect|refract|faceForward|select|unpack.*)$/.test(name)
  ) {
    return `$.lanes(${fn}, ${args.join(', ')})`;
  }
  return `${fn}(${args.join(', ')})`;
}

export function jsPrinter(
  byReference: ReadonlySet<ir.ParamDecl>,
  io: ReadonlyMap<ir.ExternalValueNode, string>,
): Printer {
  return {
    rules: {
      base: (hint) => (hint || 'item').replace(/[^a-zA-Z0-9_]/g, '_').replace(/^\d/, '_$&'),
      isReserved: (name) => reserved.test(name),
    },
    directive: (d) => `/* ${JSON.stringify(d).replaceAll('*/', '* /')} */`,
    declaration: (decl, ctx) => declaration(decl, ctx, byReference, io),
  };
}

function declaration(
  decl: ir.RootNode,
  ctx: PrintContext,
  byReference: ReadonlySet<ir.ParamDecl>,
  io: ReadonlyMap<ir.ExternalValueNode, string>,
): string {
  const { name } = ctx;
  const entry = decl[0] === ir.fnKind && decl[5].some(ir.isStageAttribute);

  // A conversion also takes a value snapshot. In particular the first argument of f(a, g())
  // must already have been copied when g runs, even if it writes a.
  function copy(t: ir.TypeNode, value?: string): string {
    checkType(t);
    const v = value ?? '0';
    if (isVector(t)) return `${schema(t)}(${value ?? ''})`;
    if (isMatrix(t))
      return `$.matrix(${matrixColumns(t)}, ${matrixRows(t)}, ${t[1] === ir.f16}${value ? ', ' + value : ''})`;
    if (typeof t === 'number') {
      switch (t) {
        case ir.f32:
          return `Math.fround(${v})`;
        case ir.f16:
          return `$.f16(${v})`;
        case ir.i32:
          return `(${v} | 0)`;
        case ir.u32:
          return `(${v} >>> 0)`;
        case ir.bool:
          return `Boolean(${v})`;
        case ir.abstractFloat:
        case ir.abstractInt:
          return v;
        case ir.voidType:
          return value ?? 'undefined';
        default:
          return unsupported(`type ${t}`);
      }
    }
    switch (t[0]) {
      case ir.structKind:
        return `${name(t)}(${value ?? ''})`;
      case ir.intrinsicTypeKind: {
        const inner = t[1];
        if (typeof inner !== 'object' || inner[0] !== ir.structKind) return copy(inner, value);
        return `(($s) => (${fields(inner, '$s')}))(${v})`;
      }
      case ir.arrayKind: {
        if (value) return `Array.from(${value}, $v => ${copy(t[1], '$v')})`;
        const n = typeof t[2] === 'number' ? t[2] : expr(t[2]);
        return `Array.from({length: ${n}}, () => ${copy(t[1])})`;
      }
      default:
        return unsupported(`type ${t[0]}`);
    }
  }

  function fields(t: ir.StructTypeNode, from?: string): string {
    return `{${t[2].map(([key, type]) => `[${quote(key)}]: ${copy(type, from && from + '[' + quote(key) + ']')}`).join(', ')}}`;
  }

  function property(node: ir.MemberNode | ir.IndexNode | ir.SwizzleNode) {
    const obj = place(node[2]) + (isMatrix(node[2][1]) ? '.columns' : '');
    const key = node[0] === ir.indexKind ? expr(node[3]) : quote(node[3]);
    return { obj, key };
  }

  function place(node: ir.ExprNode): string {
    switch (node[0]) {
      case ir.indexKind:
      case ir.memberKind:
      case ir.swizzleKind: {
        const { obj, key } = property(node);
        return `${obj}[${key}]`;
      }
      case ir.paramKind:
        return name(node) + (byReference.has(node) ? '.$' : '');
      case ir.varKind:
      case ir.letKind:
      case ir.constKind:
      case ir.overrideKind:
      case ir.globalConstKind:
        return name(node);
      case ir.globalVarKind:
        return node[5] === 'storage' && node[6] === 'read_write'
          ? `$buffers[${quote(name(node))}]`
          : name(node);
      case ir.externalValueKind:
        return io.get(node) ?? unsupported(`external '${node[2]}'`);
      default:
        return expr(node);
    }
  }

  function ref(node: ir.ExprNode) {
    if (node[0] === ir.paramKind && byReference.has(node)) return name(node);
    if (node[0] === ir.indexKind || node[0] === ir.memberKind || node[0] === ir.swizzleKind) {
      const { obj, key } = property(node);
      return `$.ref(${obj}, ${key})`;
    }
    const p = place(node);
    return `{get $() { return ${p}; }, set $($v) { ${p} = $v; }}`;
  }

  function expr(node: ir.ExprNode): string {
    const t = node[1];
    switch (node[0]) {
      case ir.literalKind: {
        if (typeof node[2] === 'bigint')
          return unsupported('abstract integers outside the safe number range');
        const value = t === ir.f32 ? Math.fround(Number(node[2])) : node[2];
        const literal = Object.is(value, -0) ? '-0' : String(value);
        return t === ir.f16 ? copy(t, literal) : literal;
      }
      case ir.constructKind: {
        const args = node[2].map(expr);
        const dst = componentOf(t);
        const src = node[2][0] && componentOf(node[2][0][1]);
        if (
          args.length === 1 &&
          (dst === ir.i32 || dst === ir.u32) &&
          (src === ir.f32 || src === ir.f16)
        ) {
          const clamp = dst === ir.u32 ? '$.toUnsigned' : '$.toSigned';
          return copy(t, `$.lanes(${clamp}, ${args.join(', ')})`);
        }
        if (!args.length) return copy(t);
        if (typeof t === 'object' && t[0] === ir.structKind) {
          return `${name(t)}({${t[2].map(([k], i) => `[${quote(k)}]: ${args[i]}`).join(', ')}})`;
        }
        if (typeof t === 'object' && t[0] === ir.arrayKind) return copy(t, `[${args.join(', ')}]`);
        return copy(t, args.join(', '));
      }
      case ir.unaryKind: {
        const op = node[2];
        if (op === '&' || op === '*') return unsupported('unlowered pointer');
        const v = expr(node[3]);
        return copy(t, typeof t === 'object' ? `$.lanes($x => ${op}$x, ${v})` : `(${op}(${v}))`);
      }
      case ir.binaryKind:
        return copy(t, binary(node[2], node[3][1], node[4][1], expr(node[3]), expr(node[4])));
      case ir.callKind: {
        const callee = node[2];
        if (callee[0] === ir.rawDeclKind) return raw();
        if (callee[0] === ir.externalNameKind)
          return unsupported(`external function '${callee[1]}'`);
        const args = node[3].map((a, i) =>
          byReference.has(callee[3][i] as ir.ParamDecl) ? ref(a) : expr(a),
        );
        return `${name(callee)}(${args.join(', ')})`;
      }
      case ir.builtinCallKind:
        if (node[2] === 'arrayLength')
          return `$.builtins.arrayLength(${place(node[3][0] as ir.ExprNode)})`;
        return copy(t, builtin(node, node[3].map(expr)));
      case ir.rawExprKind:
        return raw();
      case ir.globalVarKind:
      case ir.globalConstKind:
      case ir.overrideKind:
      case ir.paramKind:
      case ir.varKind:
      case ir.letKind:
      case ir.constKind:
      case ir.memberKind:
      case ir.swizzleKind:
      case ir.indexKind:
      case ir.externalValueKind:
        return typeof t === 'object' || node[0] === ir.externalValueKind
          ? copy(t, place(node))
          : place(node);
      default:
        return impossible(node);
    }
  }

  // expr already returns a value, including for a load. Only an implicit conversion
  // (e.g. an abstract expression stored in a concrete variable) needs another cast.
  function initialize(t: ir.TypeNode, value?: ir.ExprNode) {
    return value && value[1] === t ? expr(value) : copy(t, value && expr(value));
  }

  function update(target: ir.ExprNode, op: ir.BinaryOperator, rhs?: ir.ExprNode) {
    const t = target[1];
    const direct = ir.isValueDecl(target);
    const lhs = direct ? place(target) : '$p.$';
    const value = binary(op, t, rhs?.[1] ?? t, lhs, rhs ? expr(rhs) : '1');
    const write = `${lhs} = ${copy(t, value)}`;
    return direct ? write : `(($p) => ${write})(${ref(target)})`;
  }

  let serial = 0;
  function stmt(s: ir.StmtNode, next = 'continue', hoist = false): string {
    if (s === ir.continueStmt) return next + ';';
    if (s === ir.breakStmt) return 'break;';
    if (s === ir.discardStmt) return 'throw $.discarded;';
    switch (s[0]) {
      case ir.blockKind:
        return `{\n${s[1].map((x) => stmt(x, next)).join('\n')}\n}`;
      case ir.varKind:
      case ir.constKind:
      case ir.letKind:
        return `${hoist ? '' : s[0] === ir.varKind ? 'let ' : 'const '}${name(s)} = ${initialize(s[1], s[3])};`;
      case ir.assignKind:
        return s[1] === '='
          ? `${place(s[2])} = ${initialize(s[2][1], s[3])};`
          : update(s[2], s[1].slice(0, -1) as ir.BinaryOperator, s[3]) + ';';
      case ir.incDecKind:
        return update(s[2], s[1] === '++' ? '+' : '-') + ';';
      case ir.ifKind:
        return `if (${expr(s[1])}) ${stmt(s[2], next)}${s[3] ? ' else ' + stmt(s[3], next) : ''}`;
      case ir.switchKind:
        return `switch (${expr(s[1])}) {\n${s[2]
          .map((c) =>
            [
              ...c[2].map((x) => 'case ' + expr(x) + ':'),
              c[1] ? 'default:' : '',
              stmt(c[3], next),
              'break;',
            ].join(' '),
          )
          .join('\n')}\n}`;
      case ir.whileKind:
        return `while (${expr(s[1])}) ${stmt(s[2])}`;
      case ir.forKind:
        return `for (${s[1] ? stmt(s[1]) : ';'} ${s[2] ? expr(s[2]) : ''}; ${s[3] ? stmt(s[3]).replace(/;$/, '') : ''}) ${stmt(s[4])}`;
      case ir.loopKind: {
        if (!s[2]) return 'while (true) ' + stmt(s[1]);
        // A continue reaches the continuing block, which shares the body's local scope.
        const label = '$body' + serial++;
        const locals = s[1][1].filter(ir.isLocalDecl).map((x) => 'let ' + name(x) + ';');
        const body = s[1][1].map((x) => stmt(x, 'break ' + label, true));
        return `while (true) {\n${locals.join('\n')}\n${label}: {\n${body.join('\n')}\n}\n${stmt(s[2])}\n}`;
      }
      case ir.breakIfKind:
        return `if (${expr(s[1])}) break;`;
      case ir.returnKind:
        return entry
          ? 'return $output;'
          : s[1]
            ? `return ${initialize(decl[1] as ir.TypeNode, s[1])};`
            : 'return;';
      case ir.exprStmtKind:
        return `(${expr(s[1])});`;
      case ir.constAssertKind:
        return `$.assert(${expr(s[1])});`;
      case ir.attributedStmtKind:
        return stmt(s[2], next, hoist);
      case ir.useKind:
      case ir.commentKind:
        return '';
      case ir.rawStmtKind:
        return raw();
      default:
        return impossible(s);
    }
  }

  switch (decl[0]) {
    case ir.fnKind: {
      checkType(decl[1]);
      const params = decl[3].map(name);
      for (const p of decl[3]) checkType(p[1]);
      const init = decl[3].flatMap((p, i) =>
        byReference.has(p) ? [] : [`${params[i]} = ${copy(p[1], params[i])};`],
      );
      if (entry) init.push('const $output = {};');
      const body = decl[4][1].map((s) => stmt(s));
      if (entry) body.push('return $output;');
      // discard also exits through calls to helper functions.
      if (decl[5].includes(ir.fragment)) {
        body.unshift('try {');
        body.push('} catch ($error) { if ($error !== $.discarded) throw $error; }');
      }
      return `function ${name(decl)}(${entry ? '$input' : params.join(', ')}) {\n${[...init, ...body].map((s) => '  ' + s.replaceAll('\n', '\n  ')).join('\n')}\n}`;
    }
    case ir.structKind:
      return `function ${name(decl)}($v) { return $v === undefined ? ${fields(decl)} : ${fields(decl, '$v')}; }`;
    case ir.aliasKind:
      checkType(decl[1]);
      return '';
    case ir.constAssertKind:
      return stmt(decl);
    case ir.rawDeclKind:
      return raw();
    case ir.overrideKind:
    case ir.globalConstKind:
    case ir.globalVarKind: {
      checkType(decl[1]);
      const n = name(decl);
      const key = quote(n);
      let value = decl[3] && expr(decl[3]);
      if (decl[0] === ir.overrideKind)
        value = value ? `($overrides[${key}] ?? ${value})` : `$.binding($overrides, ${key})`;
      if (decl[0] === ir.globalVarKind && ['uniform', 'storage', 'immediate'].includes(decl[5])) {
        value = `$.binding($buffers, ${key})`;
        if (decl[5] === 'storage' && decl[6] === 'read_write')
          return `$.storage($buffers, ${key}, ${copy(decl[1], value)});`;
      }
      return `${decl[0] === ir.globalVarKind ? 'let' : 'const'} ${n} = ${copy(decl[1], value)};`;
    }
    default:
      return impossible(decl);
  }
}
