import type { Boundary } from './cpuBoundary.ts';
import * as ir from './index.ts';
import { abstractArithmetic } from './js/abstract.ts';
import {
  accessLanes,
  at,
  index,
  lanes,
  layout,
  pack,
  project,
  unpack,
  type Place,
} from './js/layout.ts';
import { binary, builtin, cast } from './js/numeric.ts';
import type { FlattenedDeclaration } from './target.ts';

export interface JsOptions {
  /** Pass lowerRaw from parseWgsl.ts to parse raw nodes. It copies declarations,
   * so use names for non-root declarations when supplying this option. */
  lowerRaw?: (module: ir.Module) => ir.Module;
  /** Round f32 operations and inputs with Math.fround. Defaults to true. */
  exactF32?: boolean;
  /** Return vectors and matrices as typed arrays. Boolean vectors stay arrays. */
  typedArrays?: boolean;
  /** Keyed by the emitted global name, or by global declaration identity. */
  buffers?:
    | Record<string, ArrayBuffer | ArrayBufferView>
    | ReadonlyMap<ir.GlobalVarDecl, ArrayBuffer | ArrayBufferView>;
  overrides?: Record<string, number | boolean>;
  /** Changes how vectors and matrices cross the boundary of exported functions.
   * The emitted code sees `host` as `$host`. */
  boundary?: Boundary;
}

export type { Boundary };

type JsFunction = (...args: unknown[]) => unknown;
type Bindings = Map<ir.ValueDecl, Place>;
type Exit = (values: string[]) => void;

function raw(): never {
  throw new Error(
    'Raw WGSL must be lowered with the WGSL parser (lowerRaw) before flattening to JS',
  );
}

function pointer(type: ir.TypeNode): type is ir.PtrTypeNode {
  return typeof type === 'object' && type[0] === ir.ptrKind;
}

function storeType(expr: ir.Expr) {
  return pointer(expr[1]) ? expr[1][2] : expr[1];
}

function local(values: string[]): Place {
  return { kind: 'local', values };
}

function components(expr: ir.SwizzleNode) {
  return Array.from(expr[3], (c) => 'xyzwrgba'.indexOf(c) % 4);
}

function identifier(hint: string | undefined) {
  const name = (hint || 'unnamed').replace(/[^a-zA-Z0-9_]/g, '_');
  const reserved =
    /^(arguments|eval|await|break|case|catch|class|const|continue|debugger|default|delete|do|else|enum|export|extends|false|finally|for|function|if|implements|import|in|instanceof|interface|let|new|null|package|private|protected|public|return|static|super|switch|this|throw|true|try|typeof|var|void|while|with|yield)$/;
  return /^\d/.test(name) || reserved.test(name) ? `_${name}` : name;
}

function namesFor(base: string, count: number) {
  return Array.from({ length: count }, (_, i) => (count === 1 ? base : `${base}_${i}`));
}

function isBuffer(v: ir.GlobalVarDecl) {
  return v[3] === 'uniform' || v[3] === 'storage' || v[3] === 'immediate';
}

function scratch(fn: ir.FnDecl, name: string) {
  return Array.from({ length: layout(fn[1]).width }, (_, i) => `$out_${name}[${i}]`);
}

/**
 * Emit the body of a strict JS factory with arguments $buffers, $overrides and $host.
 * $buffers maps emitted names to DataViews. $overrides holds scalar overrides.
 * $host is `boundary.host`, for the code that the boundary hooks emit.
 * The returned object's keys are in names. Each instance has its own globals.
 * An invocation is synchronous and single-threaded, including workgroup state.
 * Expects valid, typed IR. This is a code generator, not a WGSL validator.
 */
export function flattenJs(input: ir.Module, options: JsOptions = {}) {
  const module = options.lowerRaw?.(input) ?? input;
  if (module.template?.length) raw();
  const exact = options.exactF32 ?? true;
  const declarations: FlattenedDeclaration[] = [];
  const names = new Map<ir.GlobalDecl, string>();
  const buffers = new Map<string, ir.GlobalVarDecl>();
  const taken = new Set<string>();
  const globals: Bindings = new Map();
  const helpers = new Set<string>();
  const fold = abstractArithmetic();
  const exports: string[] = [];
  let serial = 0;
  const fresh = (hint = 't') => `$${identifier(hint)}$${serial++}`;

  function nameOf(decl: ir.GlobalDecl, hint: string | undefined) {
    const base = identifier(hint);
    let name = base;
    for (let i = 1; taken.has(name); ++i) name = `${base}_${i}`;
    taken.add(name);
    names.set(decl, name);
    return name;
  }

  function declare(decl: ir.GlobalDecl): void {
    if (names.has(decl)) return;
    const lines: string[] = [];
    let name: string | undefined;
    switch (decl[0]) {
      case ir.rawDeclKind:
        return raw();
      case ir.directiveKind:
      case ir.aliasKind:
      case ir.structKind:
        return;
      case ir.constAssertKind:
        body(lines, globals).statement(decl);
        break;
      case ir.fnKind: {
        name = nameOf(decl, decl[2]);
        // Pointer-taking functions exist only at their call sites.
        if (decl[3].some((p) => pointer(p[1]))) return;
        const vars: Bindings = new Map();
        const params: string[] = [];
        const args: string[] = [];
        const inputs: string[] = [];
        for (const p of decl[3]) {
          const values = lanes(layout(p[1]));
          const ids = namesFor(fresh(p[2]), values.length);
          vars.set(p, local(ids));
          params.push(...ids);
          const arg = fresh('arg');
          args.push(arg);
          inputs.push(
            ...unpack(p[1], arg, options.boundary).map((x, i) => cast(at(values, i), x, exact)),
          );
        }

        // WGSL forbids recursion. The caller copies out every lane before
        // evaluating another call, so each callee needs just one result slot.
        const result = layout(decl[1]);
        const out = scratch(decl, name);
        const aggregate = result.width > 1;
        if (aggregate) {
          const array =
            exact && lanes(result).every((t) => t === ir.f32) ? 'Float32Array' : 'Float64Array';
          lines.push(`const $out_${name} = new ${array}(${result.width});`);
        }
        lines.push(`function $fn_${name}(${params.join(', ')}) {`);
        const exit = (values: string[]) => {
          if (aggregate) values.forEach((v, i) => lines.push(`${out[i]} = ${v};`));
          lines.push(!aggregate && values.length ? `return ${values[0]};` : 'return;');
        };
        body(lines, vars, exit, decl[1]).statements(decl[4]);
        lines.push('}');

        const call = `$fn_${name}(${inputs.join(', ')})`;
        const returns = lanes(result).map((t, i) =>
          aggregate ? (t === ir.bool ? `!!${out[i]}` : at(out, i)) : call,
        );
        const invoke = result.width === 1 ? '' : `${call}; `;
        const value = result.width
          ? `return ${pack(decl[1], returns, !!options.typedArrays, options.boundary)};`
          : '';
        exports.push(`[${JSON.stringify(name)}](${args.join(', ')}) { ${invoke}${value} }`);
        break;
      }
      default: {
        name = nameOf(decl, decl[2]);
        const id = `$g_${name}$`;
        if (decl[0] === ir.globalVarKind && isBuffer(decl)) {
          layout(decl[1]);
          buffers.set(name, decl);
          globals.set(decl, { kind: 'buffer', name: id, offset: '0' });
          lines.push(`const ${id} = $buffers[${JSON.stringify(name)}];`);
        } else {
          body(lines, globals).variable(decl, id, name);
        }
      }
    }
    let indent = 0;
    const code = lines
      .map((line) => {
        if (line.startsWith('}')) --indent;
        const text = '  '.repeat(indent) + line;
        if (line.endsWith('{')) ++indent;
        return text;
      })
      .join('\n');
    declarations.push({ name, code });
  }

  function body(lines: string[], vars: Bindings, exit?: Exit, result?: ir.TypeNode, depth = 0) {
    let continuing: string | undefined;
    const emit = (s: string) => {
      lines.push(s);
    };
    // A snapshot per computed scalar preserves left-to-right evaluation across
    // calls and simultaneous assignments such as v = v.yx. V8 folds the copies.
    function temp(expr: string) {
      const id = fresh();
      emit(`var ${id} = ${expr};`);
      return id;
    }
    const ctx = { exact, temp, helpers };

    function place(e: ir.Expr): Place {
      if (ir.isValueDecl(e)) {
        if (e[0] === ir.globalVarKind || e[0] === ir.globalConstKind || e[0] === ir.overrideKind)
          declare(e);
        const bound = vars.get(e) ?? globals.get(e);
        if (!bound) throw new Error(`Unbound JS variable ${e[2]}`);
        return bound;
      }
      switch (e[0]) {
        case ir.addressOfKind:
        case ir.derefKind:
          return place(e[2]);
        case ir.memberKind: {
          const base = place(e[2]);
          const field = layout(storeType(e[2])).fields?.find((f) => f.name === e[3]);
          if (!field) throw new Error(`Unknown member ${e[3]}`);
          return project(base, field.start, field.offset, field.type.width);
        }
        case ir.swizzleKind: {
          if (e[3].length !== 1) return local(expression(e));
          return index(place(e[2]), layout(storeType(e[2])), at(components(e)));
        }
        case ir.indexKind: {
          const base = place(e[2]);
          const shape = layout(storeType(e[2]));
          const i = e[3][0] === ir.literalKind ? Number(e[3][2]) : at(expression(e[3]));
          // Trap before a dynamic index can select the last scalarized lane
          // or address a neighboring field of the same buffer.
          if (typeof i !== 'number' || !shape.count) {
            const limit =
              !shape.count && base.kind === 'buffer'
                ? `Math.floor((${base.name}.byteLength - ${base.offset}) / ${shape.stride})`
                : shape.count;
            emit(`if (${i} < 0 || ${i} >= ${limit}) throw new RangeError("Index out of bounds");`);
          }
          return index(base, shape, i);
        }
        default:
          return local(expression(e));
      }
    }

    function read(p: Place, type: ir.TypeNode) {
      return accessLanes(p, layout(type)).map(temp);
    }

    function write(p: Place, type: ir.TypeNode, values: string[]) {
      for (const store of accessLanes(p, layout(type), values)) emit(`${store};`);
    }

    function convert(type: ir.TypeNode, values: string[], from?: ir.TypeNode) {
      const source = from && lanes(layout(from));
      return lanes(layout(type)).map((t, i) => {
        const j = values.length === 1 ? 0 : i;
        if (!values.length) return t === ir.bool ? 'false' : '0';
        if (source?.[j] === t) return at(values, j);
        return cast(t, at(values, j), exact, source?.[j]);
      });
    }

    function variable(
      decl: ir.LocalDecl | ir.GlobalVarDecl | ir.GlobalConstDecl | ir.OverrideDecl,
      id: string,
      name?: string,
    ) {
      const init = decl[0] === ir.globalVarKind ? decl[5] : decl[3];
      if (pointer(decl[1])) {
        if (!init) throw new Error('Missing pointer initializer');
        vars.set(decl, place(init));
        return;
      }
      const type = layout(decl[1]);
      // Keep indexing a large local array O(1), including arrays of structs.
      const large = typeof decl[1] === 'object' && decl[1][0] === ir.arrayKind && type.width > 64;
      if (large && !init) {
        const element = lanes(layout(decl[1][1]));
        const booleans = element.filter((t) => t === ir.bool).length;
        if (!booleans || booleans === element.length) {
          emit(`var ${id} = new Array(${type.width}).fill(${booleans ? 'false' : '0'});`);
          vars.set(decl, { kind: 'array', name: id, offset: '0' });
          return;
        }
      }
      const values = convert(decl[1], init ? expression(init) : [], init?.[1]);
      if (decl[0] === ir.overrideKind) {
        const key = JSON.stringify(name);
        const has = `Object.hasOwn($overrides, ${key})`;
        if (!init) emit(`if (!${has}) throw new Error("Missing override ${name}");`);
        values[0] = cast(at(lanes(type)), `(${has} ? $overrides[${key}] : ${values[0]})`, exact);
      }
      // A continuing block sees locals from the loop body, even though
      // continue jumps out of the labelled JS block that declares them.
      const keyword = decl[0] === ir.globalVarKind ? 'let' : ir.isLocalDecl(decl) ? 'var' : 'const';
      if (large) {
        emit(`${keyword} ${id} = [${values.join(', ')}];`);
        vars.set(decl, { kind: 'array', name: id, offset: '0' });
        return;
      }
      const ids = namesFor(id, type.width);
      ids.forEach((x, i) => emit(`${keyword} ${x} = ${values[i]};`));
      vars.set(decl, local(ids));
    }

    function call(e: ir.CallNode): string[] {
      const fn = e[2];
      if (fn[0] === ir.rawDeclKind) return raw();
      if (fn[0] === ir.externalNameKind) throw new Error(`Unresolved external function ${fn[1]}`);
      const args: string[] = [];
      const bindings: Bindings = new Map();
      let pointers = false;
      fn[3].forEach((p, i) => {
        const arg = at(e[3], i);
        if (pointer(p[1])) {
          bindings.set(p, place(arg));
          pointers = true;
        } else {
          const values = convert(p[1], expression(arg), arg[1]);
          args.push(...values);
          bindings.set(p, local(values));
        }
      });
      declare(fn);
      const name = names.get(fn);
      if (!name) throw new Error('Missing function name');
      const shape = layout(fn[1]);
      // Passing a pointer by value would lose writes through it. Specialize
      // these calls to the caller's places, and small vector returns to locals.
      if (pointers || (depth < 2 && shape.width > 1 && fn[4][1].length <= 4)) {
        const label = fresh('call');
        const out = namesFor(fresh('result'), shape.width);
        if (out.length) emit(`var ${out.join(', ')};`);
        emit(`${label}: {`);
        body(
          lines,
          bindings,
          (values) => {
            values.forEach((v, i) => emit(`${out[i]} = ${v};`));
            emit(`break ${label};`);
          },
          fn[1],
          depth + 1,
        ).statements(fn[4]);
        emit('}');
        return out;
      }
      const invoke = `$fn_${name}(${args.join(', ')})`;
      if (shape.width === 1) return [temp(invoke)];
      emit(`${invoke};`);
      const out = scratch(fn, name);
      return lanes(shape).map((t, i) => temp(t === ir.bool ? `!!${out[i]}` : at(out, i)));
    }

    function expression(e: ir.Expr): string[] {
      const type = e[1];
      if (e[0] === ir.binaryKind || e[0] === ir.unaryKind) {
        const values = fold(e);
        if (values) return values.map((x) => (Object.is(x, -0) ? '-0' : String(x)));
      }
      if (ir.isValueDecl(e) && e[0] !== ir.varKind && e[0] !== ir.globalVarKind && !pointer(type)) {
        const p = place(e);
        if (p.kind === 'local') return p.values;
      }
      switch (e[0]) {
        case ir.rawExprKind:
          return raw();
        case ir.externalValueKind:
          throw new Error(`Unresolved external value ${e[2][1]}`);
        case ir.literalKind: {
          const value = ir.literalValue(e);
          return [
            cast(at(lanes(layout(type))), Object.is(value, -0) ? '-0' : String(value), exact),
          ];
        }
        case ir.constructKind: {
          const values = e[2].flatMap(expression);
          return convert(type, values, e[2].length === 1 ? at(e[2])[1] : undefined);
        }
        case ir.unaryKind:
          return expression(e[3]).map((x) =>
            temp(cast(at(lanes(layout(type))), `${e[2]}(${x})`, exact)),
          );
        case ir.binaryKind: {
          const a = expression(e[3]);
          if (e[2] === '&&' || e[2] === '||') {
            const dest = temp(at(a));
            emit(`if (${e[2] === '||' ? '!' : ''}${dest}) {`);
            emit(`${dest} = ${expression(e[4])[0]};`);
            emit('}');
            return [dest];
          }
          return binary(exact, type, e[2], e[3][1], a, e[4][1], expression(e[4])).map(temp);
        }
        case ir.swizzleKind: {
          const p = place(e[2]);
          const shape = layout(storeType(e[2]));
          const basis = shape.element?.scalar;
          if (!basis) throw new Error('Expected a vector for swizzle');
          return components(e).flatMap((i) => read(index(p, shape, i), basis));
        }
        case ir.callKind:
          return call(e);
        case ir.builtinCallKind: {
          if (e[2] === 'arrayLength') {
            const arg = at(e[3]);
            const array = layout(storeType(arg));
            const p = place(arg);
            if (array.count) return [String(array.count)];
            if (p.kind !== 'buffer') throw new Error('arrayLength needs a storage array');
            return [temp(`((${p.name}.byteLength - ${p.offset}) / ${array.stride} >>> 0)`)];
          }
          if (/^(texture|dpd[xy]|fwidth)/.test(e[2]))
            throw new Error(`${e[2]} is not available on the CPU`);
          return builtin(ctx, e, e[3].map(expression)).map(temp);
        }
        case ir.addressOfKind:
          throw new Error('Cannot load a pointer as a JS value');
        default:
          return read(place(e), type);
      }
    }

    function assign(lhs: ir.Expr, operator: ir.AssignmentOperator, rhs: ir.Expr) {
      // Evaluate a dynamic subscript exactly once, before the right side.
      const swizzle = lhs[0] === ir.swizzleKind && lhs[3].length > 1 ? lhs : undefined;
      const base = swizzle ? place(swizzle[2]) : place(lhs);
      const targets =
        swizzle && components(swizzle).map((i) => index(base, layout(storeType(swizzle[2])), i));
      const basis = ir.getScalarBasis(lhs[1]) ?? lhs[1];
      const old =
        operator === '='
          ? []
          : targets
            ? targets.flatMap((p) => read(p, basis))
            : read(base, lhs[1]);
      const values = expression(rhs);
      const result =
        operator === '='
          ? convert(lhs[1], values, rhs[1])
          : binary(exact, lhs[1], operator.slice(0, -1), lhs[1], old, rhs[1], values).map(temp);
      if (targets) targets.forEach((p, i) => write(p, basis, [at(result, i)]));
      else write(base, lhs[1], result);
    }

    function statements(block: ir.BlockNode) {
      for (const stmt of block[1]) statement(stmt);
    }

    function loop(block: ir.BlockNode, cond?: ir.Expr, update?: ir.Stmt) {
      const outer = continuing;
      continuing = update ? fresh('next') : undefined;
      emit('while (true) {');
      if (cond) emit(`if (!(${expression(cond)[0]})) break;`);
      if (continuing) emit(`${continuing}: {`);
      statements(block);
      if (continuing) emit('}');
      continuing = outer;
      if (update) statement(update);
      emit('}');
    }

    function statement(s: ir.Stmt) {
      if (s === ir.blankLineStmt) return;
      if (s === ir.breakStmt) return emit('break;');
      if (s === ir.continueStmt) return emit(continuing ? `break ${continuing};` : 'continue;');
      if (s === ir.discardStmt) return emit('throw new Error("WGSL discard");');
      switch (s[0]) {
        case ir.rawStmtKind:
        case ir.rawExprKind:
          return raw();
        case ir.commentKind:
          return;
        case ir.useKind:
          return declare(s[1]);
        case ir.attributedStmtKind:
          return statement(s[2]);
        case ir.constAssertKind:
          return emit(
            `if (!(${expression(s[1])[0]})) throw new Error("WGSL const_assert failed");`,
          );
        case ir.blockKind:
          emit('{');
          statements(s);
          return emit('}');
        case ir.letKind:
        case ir.varKind:
        case ir.constKind:
          return variable(s, fresh(s[2]));
        case ir.callKind:
        case ir.builtinCallKind:
          expression(s);
          return;
        case ir.assignKind:
          if (s[2]) return assign(s[2], s[1], s[3]);
          expression(s[3]);
          return;
        case ir.incrementKind:
        case ir.decrementKind:
          return assign(s[1], s[0] === ir.incrementKind ? '+=' : '-=', [
            ir.literalKind,
            s[1][1],
            1,
          ]);
        case ir.returnKind:
          if (!exit || !result) throw new Error('Return outside a function');
          return exit(s[1] ? convert(result, expression(s[1]), s[1][1]) : []);
        case ir.ifKind:
          emit(`if (${expression(s[1])[0]}) {`);
          statements(s[2]);
          if (s[3]) {
            emit('} else {');
            statement(s[3]);
          }
          return emit('}');
        case ir.forKind:
          if (s[1]) statement(s[1]);
          return loop(s[4], s[2], s[3]);
        case ir.whileKind:
          return loop(s[2], s[1]);
        case ir.loopKind:
          return loop(s[1], undefined, s[2]);
        case ir.breakIfKind:
          return emit(`if (${expression(s[1])[0]}) break;`);
        case ir.switchKind: {
          const selector = expression(s[1])[0];
          const clauses = s[2].map(([cases, block]) => ({
            labels: cases.map((c) => (c ? `case ${expression(c)[0]}:` : 'default:')),
            block,
          }));
          emit(`switch (${selector}) {`);
          for (const { labels, block } of clauses) {
            labels.forEach(emit);
            statement(block);
            emit('break;');
          }
          return emit('}');
        }
      }
    }

    return { statement, statements, variable };
  }

  for (const root of module.roots) declare(root);
  // lowerRaw copies the graph. Keep lookup by the original root nodes too.
  if (module !== input) {
    input.roots.forEach((root, i) => {
      const name = names.get(at(module.roots, i));
      if (name) {
        names.set(root, name);
        if (root[0] === ir.globalVarKind && isBuffer(root)) buffers.set(name, root);
      }
    });
  }
  const code = [
    '"use strict";',
    ...helpers,
    ...declarations.map((d) => d.code),
    `return {\n${exports.join(',\n')}\n};`,
  ].join('\n');
  return { code, names, declarations, buffers };
}

/**
 * Compile trusted IR. Scalars use JS numbers/booleans. Vectors and matrices
 * accept arrays or typed arrays (flat, column-major, no padding). Structs use
 * objects and fixed arrays use arrays of elements. Only this boundary boxes
 * results. Buffers use the WGSL layout, relative to the supplied view.
 * Local arrays over 64 scalars use flat JS arrays. Smaller arrays, structs,
 * vectors and matrices use scalar locals, including for dynamic indexing.
 * Pointer arguments are supported between shader functions only.
 * Half precision needs Math.f16round and native half-float views.
 */
export function compileJs(module: ir.Module, options: JsOptions = {}) {
  const flat = flattenJs(module, options);
  const views: Record<string, DataView> = Object.create(null);
  const source = options.buffers;
  for (const [name, decl] of flat.buffers) {
    const input =
      source &&
      ('get' in source && typeof source.get === 'function'
        ? source.get(decl)
        : Object.hasOwn(source, name) &&
          (source as Record<string, ArrayBuffer | ArrayBufferView>)[name]);
    if (!input) throw new Error(`Missing CPU buffer for ${name}`);
    views[name] = ArrayBuffer.isView(input)
      ? new DataView(input.buffer, input.byteOffset, input.byteLength)
      : new DataView(input);
  }
  // oxlint-disable-next-line typescript-eslint/no-implied-eval -- this is a compiler
  const functions: Record<string, JsFunction> = new Function(
    '$buffers',
    '$overrides',
    '$host',
    flat.code,
  )(views, options.overrides ?? {}, options.boundary?.host);
  function get(fn: ir.FnDecl): JsFunction {
    const name = flat.names.get(fn);
    const f = name && Object.hasOwn(functions, name) && functions[name];
    if (!f) throw new Error('Function is not exposed by this JS module');
    return f;
  }
  return { ...flat, functions, get };
}
