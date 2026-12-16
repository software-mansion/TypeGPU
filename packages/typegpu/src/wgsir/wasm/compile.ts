import * as ir from '../index.ts';
import { abstractArithmetic } from '../js/abstract.ts';
import type { WasmBuffer } from '../flattenWasm.ts';
import {
  type Body,
  type Code,
  type Import,
  I32,
  F32,
  F64,
  choose,
  get,
  set,
  i,
  u,
  mem,
  required,
} from './binary.ts';
import {
  type Layout,
  type Scalar,
  align,
  basis,
  field,
  floating,
  slots,
  wasmType,
} from './layout.ts';
import { at, binary, builtin, constant, convert, product, unary } from './ops.ts';
import { simd, width, V128 } from './simd.ts';

interface Environment {
  simd: boolean;
  functions: Map<ir.FnDecl, number>;
  bindings: Map<ir.GlobalVarDecl, WasmBuffer>;
  spills: Set<ir.Expr>;
  layout: (t: ir.TypeNode) => Layout;
  overrides: Readonly<Record<string, number | boolean>>;
  imports: Import[];
  alignment: number;
}

// A place is either a list of local indices in component order or one
// address. A value is a list of instructions, one fragment per component.
// Calls and loads are captured eagerly so reusing a component is safe.
type Place = number[] | { address: Code } | { regs: number[]; lane?: number };
type Label = 'break' | 'continue' | 'loop' | 'other';

function arrayInside(layout: Layout): boolean {
  const kind = ir.kindOf(layout.type);
  return (
    kind === ir.arrayKind ||
    kind === ir.arrayExprKind ||
    !!layout.fields?.some((m) => arrayInside(m.layout))
  );
}

function address(place: Place): Code {
  if (!('address' in place)) throw new Error('A pointer requires addressable storage');
  return place.address;
}

function component(letter: string) {
  const index = 'xyzwrgba'.indexOf(letter);
  if (index < 0) throw new Error(`Invalid swizzle: ${letter}`);
  return index % 4;
}

export function compile(
  env: Environment,
  fn: ir.FnDecl,
  start = false,
): Body & { frameSize: number } {
  const { layout, alignment } = env;
  const types = (t: ir.TypeNode) => slots(layout(t)).map((s) => wasmType(s.type));
  const params = fn[3].flatMap((p) => types(p[1]));
  const results = types(fn[1]);
  const locals: number[] = [];
  const code: Code = [];
  const places = new Map<ir.Expr, Place>();
  const fold = abstractArithmetic();
  let frameSize = 0;
  let frame: number | undefined;

  function emit(...parts: (Code | number)[]) {
    for (const part of parts) {
      if (typeof part === 'number') code.push(part);
      else for (const byte of part) code.push(byte);
    }
  }
  function local(t: number) {
    return params.length + locals.push(t) - 1;
  }
  function temp(t: Scalar, value: Code): Code {
    const index = local(wasmType(t));
    emit(value, set(index));
    return get(index);
  }
  function hold(t: Scalar, value: Code): Code {
    if (value.length === 2 && (value[0] === 0x20 || value[0] === 0x41)) return value;
    if (value.length === 5 && value[0] === 0x43) return value;
    return temp(t, value);
  }
  function imported(module: string, field: string, args: number[], result: number): Code {
    let index = env.imports.findIndex((imp) => imp.module === module && imp.field === field);
    if (index === -1)
      index = env.imports.push({ module, field, params: args, results: [result] }) - 1;
    return [0x10, ...u(index)];
  }
  function math(name: string, args: Code[]): Code {
    return [
      ...args.flatMap((v) => [...v, 0xbb]),
      ...imported(
        'Math',
        name,
        args.map(() => F64),
        F64,
      ),
      0xb6,
    ];
  }
  function half(pack: boolean, value: Code): Code {
    return [
      ...value,
      ...(pack ? imported('half', 'pack', [F32], I32) : imported('half', 'unpack', [I32], F32)),
    ];
  }
  const ops = { temp, math, half };
  const packed = env.simd ? simd(local, emit) : undefined;

  function allocate(info: Layout): Place {
    frame ??= local(I32);
    const offset = align(frameSize, info.align);
    frameSize = offset + info.size;
    return { address: [...get(frame), ...i(offset), 0x6a] };
  }
  function bind(decl: ir.ParamDecl | ir.LocalDecl, input?: number[]): Place {
    const info = layout(decl[1]);
    let place: Place;
    if (env.spills.has(decl) || arrayInside(info)) {
      place = allocate(info);
      if (input) write(place, info, input.map(get));
    } else if (packed && width(info.type) && !input) {
      place = { regs: Array.from({ length: width(info.type) }, () => local(V128)) };
    } else {
      place = input ?? types(decl[1]).map(local);
    }
    places.set(decl, place);
    return place;
  }
  function read(place: Place, info: Layout): Code[] {
    if (Array.isArray(place)) return place.map(get);
    if ('regs' in place) {
      const lanes = required(packed).split(place.regs.map(get));
      return place.lane === undefined ? lanes : [required(lanes[place.lane])];
    }
    if (packed && width(info.type)) {
      return packed.capture(
        Array.from({ length: width(info.type) }, (_, j) => [
          ...place.address,
          0xfd,
          ...mem(0, 16 * j, 4),
        ]),
      );
    }
    return slots(info).map(({ type, offset }) => {
      const load =
        type === ir.f16 ? mem(0x2f, offset, 1) : mem(floating(type) ? 0x2a : 0x28, offset);
      const value = [...place.address, ...load];
      return temp(type, type === ir.f16 ? half(false, value) : value);
    });
  }
  function write(place: Place, info: Layout, values: Code[]) {
    if (Array.isArray(place)) {
      if (place.length !== values.length) throw new Error('Wasm assignment width mismatch');
      // Push every RHS lane before overwriting any LHS lane (v = v.yx).
      for (const value of values) emit(value);
      for (let j = place.length - 1; j >= 0; j--) emit(set(required(place[j])));
    } else if ('regs' in place) {
      if (place.lane !== undefined) {
        const reg = required(place.regs[0]);
        emit(get(reg), required(values[0]), 0xfd, 0x20, place.lane, set(reg));
      } else {
        for (const v of required(packed).pack(values)) emit(v);
        for (let j = place.regs.length - 1; j >= 0; j--) emit(set(required(place.regs[j])));
      }
    } else if (packed && width(info.type)) {
      packed.pack(values).forEach((v, j) => emit(place.address, v, 0xfd, mem(11, 16 * j, 4)));
    } else {
      slots(info).forEach(({ type, offset }, j) => {
        if (type === ir.f16)
          emit(place.address, half(true, required(values[j])), mem(0x3b, offset, 1));
        else emit(place.address, required(values[j]), mem(floating(type) ? 0x38 : 0x36, offset));
      });
    }
  }
  function assign(place: Place, info: Layout, rhs?: ir.Expr) {
    // Don't expand a whole array into instructions for every element.
    // memory.copy also handles overlapping ranges.
    if ('address' in place) {
      if (!rhs || (rhs[0] === ir.constructKind && !rhs[2].length)) {
        emit(place.address, i(0), i(info.size), 0xfc, 11, 0); // memory.fill
        return;
      }
      if (
        arrayInside(info) &&
        (places.has(rhs) ||
          rhs[0] === ir.globalVarKind ||
          rhs[0] === ir.derefKind ||
          rhs[0] === ir.memberKind ||
          rhs[0] === ir.indexKind)
      ) {
        const source = address(reference(rhs));
        emit(place.address, source, i(info.size), 0xfc, 10, 0, 0);
        return;
      }
    }
    const values = rhs ? expr(rhs, basis(info.type)) : slots(info).map((x) => constant(x.type, 0));
    write(place, info, values);
  }

  function length(ptr: Code): Code {
    // A pointer parameter has no buffer identity. Match the address of the
    // tail, even when it follows struct fields. Never use payload as metadata.
    let result = i(0);
    for (const buffer of env.bindings.values()) {
      if (buffer.lengthOffset === undefined) continue;
      const base = buffer.offset + required(buffer.layout.tail).offset;
      const n = [...i(buffer.lengthOffset), ...mem(0x28)];
      const size = choose(
        [...n, ...i(required(buffer.capacity)), 0x49],
        n,
        i(required(buffer.capacity)),
      );
      result = choose([...ptr, ...i(base), 0x46], size, result);
    }
    return result;
  }
  function project(base: Place, offset: number, info: Layout, parent: Layout): Place {
    if ('regs' in base) {
      const regs = [required(base.regs[Math.floor(offset / 16)])];
      return info.scalar ? { regs, lane: (offset % 16) / 4 } : { regs };
    }
    if ('address' in base) return { address: [...base.address, ...i(offset), 0x6a] };
    const first = slots(parent).findIndex((s) => s.offset === offset);
    return base.slice(first, first + slots(info).length);
  }
  function reference(e: ir.Expr): Place {
    const place = places.get(e);
    if (place) return place;
    switch (e[0]) {
      case ir.globalVarKind:
        return { address: i(required(env.bindings.get(e)).offset) };
      case ir.derefKind:
        return { address: hold(ir.u32, scalar(e[2])) };
      case ir.memberKind: {
        const parent = layout(e[2][1]);
        const member = field(parent, e[3]);
        return project(reference(e[2]), member.offset, member.layout, parent);
      }
      case ir.swizzleKind: {
        // A swizzle such as v.yx[i] describes a new value with its own order.
        if (e[3].length > 1) return materialize(e);
        const base = reference(e[2]);
        const stride = required(layout(e[2][1]).stride);
        return project(base, component(e[3]) * stride, layout(e[1]), layout(e[2][1]));
      }
      case ir.indexKind: {
        const parent = layout(e[2][1]);
        const base = reference(e[2]);
        const idx = e[3];
        if (idx[0] === ir.literalKind && !parent.tail) {
          const n = Number(idx[2]);
          if (n < 0 || n >= required(parent.count)) throw new Error('Wasm index out of bounds');
          return project(base, n * required(parent.stride), required(parent.element), parent);
        }
        const ptr = address(base);
        const index = hold(ir.u32, scalar(idx));
        const limit = parent.tail ? length(ptr) : i(required(parent.count));
        emit(index, limit, 0x4f, 0x04, 0x40, 0x00, 0x0b); // trap on unsigned index >= length
        return {
          address: temp(ir.u32, [...ptr, ...index, ...i(required(parent.stride)), 0x6c, 0x6a]),
        };
      }
      case ir.paramKind:
      case ir.letKind:
      case ir.varKind:
        throw new Error(`Local '${e[2]}' used before declaration`);
      default:
        return materialize(e);
    }
  }

  // A computed rvalue (e.g. getVector()[i]) has no declaration to spill.
  function materialize(e: ir.Expr): Place {
    const info = layout(e[1]);
    const value = expr(e);
    const target = env.spills.has(e) || arrayInside(info) ? allocate(info) : types(e[1]).map(local);
    write(target, info, value);
    return target;
  }

  function construct(e: ir.ConstructNode, t: Scalar): Code[] {
    const info = layout(e[1]);
    const args = e[2];
    if (!args.length) return slots(info).map((s) => constant(s.type, 0));
    if (info.fields || ir.kindOf(e[1]) === ir.arrayKind || ir.kindOf(e[1]) === ir.arrayExprKind) {
      return args.flatMap((arg, j) =>
        expr(arg, basis(required(info.fields?.[j]?.layout ?? info.element).type)),
      );
    }
    const parts = args.flatMap((arg) => {
      const from = basis(arg[1], t);
      return expr(arg, t).map((value) => convert(value, from, t));
    });
    if (parts.length === 1 && ir.isVectorType(e[1])) {
      const value = hold(t, required(parts[0]));
      return Array.from({ length: required(info.count) }, () => value);
    }
    return parts;
  }
  function combine(
    op: ir.BinaryOperator,
    a: ir.Expr,
    b: ir.Expr,
    x: Code[],
    y: Code[],
    t: Scalar,
  ): Code[] {
    const vector = packed?.binary(op, a[1], b[1], x, y);
    if (vector) return vector;
    if (
      op === '*' &&
      (ir.isMatrixType(a[1]) || ir.isMatrixType(b[1])) &&
      x.length > 1 &&
      y.length > 1
    ) {
      return product(
        a[1],
        b[1],
        x.map((v) => hold(t, v)),
        y.map((v) => hold(t, v)),
      );
    }
    if (x.length !== y.length || op === '/' || op === '%') {
      x = x.map((v) => hold(t, v));
      y = y.map((v) => hold(t, v));
    }
    return Array.from({ length: Math.max(x.length, y.length) }, (_, j) =>
      binary(op, t, at(x, j), at(y, j)),
    );
  }

  function scalar(e: ir.Expr, expected?: Scalar): Code {
    return required(expr(e, expected)[0]);
  }
  function expr(e: ir.Expr, expected?: Scalar): Code[] {
    const t = basis(e[1], expected);
    const source = ir.isVectorType(e[1]) ? e[1][1] : e[1];
    if (source === ir.abstractInt || source === ir.abstractFloat) {
      const values = fold(e);
      if (values) return values.map((x) => constant(t, x));
      // Unfolded integer operations must still precede conversion to float.
      if (source === ir.abstractInt && floating(t)) {
        return expr(e, ir.i32).map((v) => convert(v, ir.i32, t));
      }
    }
    switch (e[0]) {
      case ir.literalKind:
        return [constant(t, Number(ir.literalValue(e)))];
      case ir.constructKind:
        return construct(e, t);
      case ir.unaryKind:
        return expr(e[3], t).map((v) => unary(e[2], t, v));
      case ir.binaryKind: {
        const [, , op, a, b] = e;
        const operand =
          ir.getScalarBasis(a[1]) ??
          (op === '<<' || op === '>>' ? t : ir.getScalarBasis(b[1])) ??
          (a[1] === ir.abstractFloat || b[1] === ir.abstractFloat
            ? ir.f32
            : t === ir.bool
              ? ir.i32
              : t);
        const x = expr(a, operand);
        if (op === '&&' || op === '||') {
          emit(required(x[0]), 0x04, I32);
          if (op === '&&') emit(scalar(b));
          else emit(i(1));
          emit(0x05);
          if (op === '||') emit(scalar(b));
          else emit(i(0));
          emit(0x0b);
          const index = local(I32);
          emit(set(index));
          return [get(index)];
        }
        return combine(
          op,
          a,
          b,
          x,
          expr(b, op === '<<' || op === '>>' ? ir.u32 : operand),
          operand,
        );
      }
      case ir.callKind: {
        const callee = e[2];
        if (callee[0] !== ir.fnKind) throw new Error('Unresolved function in Wasm call');
        const args = e[3].flatMap((a, j) => expr(a, basis(required(callee[3][j])[1])));
        for (const value of args) emit(value);
        emit(0x10, -required(env.functions.get(callee)) - 1);
        const out = types(callee[1]).map(local);
        for (let j = out.length - 1; j >= 0; j--) emit(set(required(out[j])));
        return out.map(get);
      }
      case ir.builtinCallKind: {
        if (e[2] === 'arrayLength') {
          const target = required(e[3][0]);
          const ptr = target[1];
          const indirect = typeof ptr !== 'number' && ptr[0] === ir.ptrKind;
          const info = layout(indirect ? ptr[2] : ptr);
          const base = indirect ? scalar(target) : address(reference(target));
          return [info.tail ? temp(ir.u32, length(base)) : i(required(info.count))];
        }
        const input =
          ir.getScalarBasis(e[3][0]?.[1] ?? ir.voidType) ??
          (e[2] === 'bitcast' ? basis(required(e[3][0])[1]) : t);
        const args = e[3].map((arg, j) => {
          const expected =
            e[2] === 'ldexp' && j === 1
              ? ir.i32
              : (e[2] === 'extractBits' && j >= 1) || (e[2] === 'insertBits' && j >= 2)
                ? ir.u32
                : input;
          return expr(arg, expected).map((v) => hold(basis(arg[1], expected), v));
        });
        return builtin(ops, e, args, input, t);
      }
      case ir.swizzleKind: {
        const a = expr(e[2], t).map((v) => hold(t, v));
        return Array.from(e[3], (c) => required(a[component(c)]));
      }
      case ir.addressOfKind:
        return [address(reference(e[2]))];
      case ir.constKind:
      case ir.globalConstKind:
        return expr(e[3], t);
      case ir.overrideKind: {
        if (e[2] && Object.hasOwn(env.overrides, e[2]))
          return [constant(t, Number(env.overrides[e[2]]))];
        if (!e[3]) throw new Error(`Missing override '${e[2]}'`);
        return expr(e[3], t);
      }
      case ir.externalValueKind:
        throw new Error(`Unresolved external value '${e[2][1]}'`);
      case ir.rawExprKind:
        throw new Error('Lower raw expressions first');
      default:
        return read(reference(e), layout(e[1]));
    }
  }

  // Wasm branches count enclosing control instructions from the inside out.
  // Include ifs and anonymous case blocks even though WGSL can't target them.
  // The inner continue block exits immediately before the loop's update.
  const labels: Label[] = [];
  function open(label: Label, opcode = 0x02) {
    labels.push(label);
    emit(opcode, 0x40);
  }
  function close() {
    labels.pop();
    emit(0x0b);
  }
  function branch(label: Label, conditional = false) {
    const index = labels.lastIndexOf(label);
    if (index < 0) throw new Error(`No enclosing ${label} target`);
    emit(conditional ? 0x0d : 0x0c, u(labels.length - index - 1));
  }
  function loop(body: ir.BlockNode, cond?: ir.Expr, update?: ir.Stmt) {
    open('break');
    open('loop', 0x03);
    if (cond) {
      emit(scalar(cond), 0x45);
      branch('break', true);
    }
    open('continue');
    stmt(body);
    close();
    if (update) stmt(update);
    branch('loop');
    close();
    close();
  }
  function switchStmt([, selector, clauses]: ir.SwitchNode) {
    const t = basis(selector[1]);
    const key = temp(t, scalar(selector));
    open('break');
    // Branching out of j+1 nested blocks lands at the start of case j.
    // Once there, always exit the whole switch (no WGSL fallthrough).
    let fallback = clauses.length;
    const cases: [ir.Expr, number][] = [];
    const table = new Map<number, number>();
    let low = Infinity,
      high = -Infinity;
    clauses.forEach(([selectors], j) => {
      open('other');
      for (const test of selectors) {
        if (!test) fallback = j;
        else {
          cases.push([test, j]);
          if (test[0] !== ir.literalKind) continue;
          const n = Number(test[2]);
          low = Math.min(low, n);
          high = Math.max(high, n);
          table.set(n, j);
        }
      }
    });
    if (cases.length && table.size === cases.length && high - low + 1 <= cases.length * 2) {
      emit(key, i(low), 0x6b, 0x0e, u(high - low + 1));
      for (let n = low; n <= high; n++) emit(u(table.get(n) ?? fallback));
      emit(u(fallback));
    } else {
      for (const [test, j] of cases) emit(key, scalar(test, t), 0x46, 0x0d, u(j));
      emit(0x0c, u(fallback));
    }
    for (const [, body] of clauses) {
      close();
      stmt(body);
      branch('break');
    }
    close();
  }

  const returns = new Set<number>();
  function stmt(s: ir.Stmt) {
    if (s === ir.blankLineStmt) return;
    if (s === ir.breakStmt) return branch('break');
    if (s === ir.continueStmt) return branch('continue');
    if (s === ir.discardStmt) return emit(0x00);
    switch (s[0]) {
      case ir.blockKind:
        for (const item of s[1]) stmt(item);
        return;
      case ir.attributedStmtKind:
        return stmt(s[2]);
      case ir.commentKind:
      case ir.useKind:
        return;
      case ir.constAssertKind:
        emit(scalar(s[1]), 0x45, 0x04, 0x40, 0x00, 0x0b);
        return;
      case ir.constKind:
        return; // Abstract constants materialize at each use.
      case ir.letKind:
      case ir.varKind: {
        return assign(bind(s), layout(s[1]), s[3]);
      }
      case ir.assignKind: {
        const [, op, left, right] = s;
        if (!left) {
          for (const part of expr(right)) emit(part, 0x1a);
          return;
        }
        const t = basis(left[1]);
        if (left[0] === ir.swizzleKind && left[3].length > 1) {
          // TypeGPU emits multi-lane stores. Evaluate the base (including any
          // index) once, and only touch the selected lanes after the RHS runs.
          const base = reference(left[2]);
          const parent = layout(left[2][1]);
          const lane = required(parent.element);
          const indices = Array.from(left[3], component);
          if (
            new Set(indices).size !== indices.length ||
            indices.some((j) => j >= required(parent.count))
          ) {
            throw new Error(`Invalid assignment swizzle '${left[3]}'`);
          }
          const targets = indices.map((j) =>
            project(base, j * required(parent.stride), lane, parent),
          );
          const prev = op === '=' ? [] : targets.flatMap((p) => read(p, lane));
          const rhs = expr(right, t);
          const values =
            op === '='
              ? rhs
              : combine(op.slice(0, -1) as ir.BinaryOperator, left, right, prev, rhs, t);
          if (values.length !== targets.length) throw new Error('Wasm assignment width mismatch');
          // Even a local.get or SIMD extract could alias a later destination.
          const saved = values.map((v) => temp(t, v));
          targets.forEach((p, j) => write(p, lane, [required(saved[j])]));
          return;
        }
        const place = reference(left);
        const info = layout(left[1]);
        if (op === '=') return assign(place, info, right);
        const prev = read(place, info);
        const rhs = expr(right, t);
        write(
          place,
          info,
          combine(op.slice(0, -1) as ir.BinaryOperator, left, right, prev, rhs, t),
        );
        return;
      }
      case ir.incrementKind:
      case ir.decrementKind: {
        const place = reference(s[1]);
        const info = layout(s[1][1]);
        const t = basis(s[1][1]);
        write(place, info, [
          binary(
            s[0] === ir.incrementKind ? '+' : '-',
            t,
            required(read(place, info)[0]),
            constant(t, 1),
          ),
        ]);
        return;
      }
      case ir.ifKind:
        emit(scalar(s[1]));
        open('other', 0x04);
        stmt(s[2]);
        if (s[3]) {
          emit(0x05);
          stmt(s[3]);
        }
        close();
        return;
      case ir.forKind:
        if (s[1]) stmt(s[1]);
        return loop(s[4], s[2], s[3]);
      case ir.whileKind:
        return loop(s[2], s[1]);
      case ir.loopKind:
        return loop(s[1], undefined, s[2]);
      case ir.breakIfKind:
        emit(scalar(s[1]));
        return branch('break', true);
      case ir.switchKind:
        return switchStmt(s);
      case ir.returnKind:
        if (s[1]) for (const part of expr(s[1], basis(fn[1]))) emit(part);
        returns.add(code.length);
        emit(0x0f);
        return;
      case ir.callKind:
      case ir.builtinCallKind:
      case ir.rawExprKind:
        for (const part of expr(s)) emit(part, 0x1a);
        return;
      case ir.rawStmtKind:
        throw new Error('Lower raw statements first');
    }
  }

  if (start) {
    for (const buffer of env.bindings.values()) {
      if (buffer.lengthOffset !== undefined)
        emit(i(buffer.lengthOffset), i(required(buffer.capacity)), mem(0x36));
    }
  }
  let index = 0;
  for (const p of fn[3])
    bind(
      p,
      types(p[1]).map(() => index++),
    );
  stmt(fn[4]);
  if (results.length)
    emit(0x00); // a non-void function must return on all paths
  else returns.add(code.length);

  if (frame === undefined) return { params, results, locals, code, frameSize };
  frameSize = align(frameSize, alignment);
  // A return can precede the first spill in source order. Insert epilogues
  // only once we know whether this function needs a frame.
  const framed = [0x23, 0, 0x22, ...u(frame), ...i(frameSize), 0x6a, 0x24, 0];
  for (let j = 0; j <= code.length; j++) {
    if (returns.has(j)) framed.push(...get(frame), 0x24, 0);
    if (j < code.length) framed.push(required(code[j]));
  }
  return { params, results, locals, code: framed, frameSize };
}
