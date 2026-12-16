import * as ir from './index.ts';
import { type Import, encode, required } from './wasm/binary.ts';
import { compile } from './wasm/compile.ts';
import { type Layout, align, createLayout } from './wasm/layout.ts';

export interface WasmOptions {
  /** Keep vec4f and mat4x4f columns in v128 locals. The external ABI is unchanged. */
  simd?: boolean;
  /** Element capacity by buffer name, required for runtime-sized arrays. */
  lengths?: Readonly<Record<string, number>>;
  overrides?: Readonly<Record<string, number | boolean>>;
}

export interface WasmBuffer {
  declaration: ir.GlobalVarDecl;
  offset: number;
  size: number;
  layout: Layout;
  /** A u32 outside the payload, initially the capacity. May be reduced by the host. */
  lengthOffset?: number;
  capacity?: number;
}

export interface WasmResult {
  bytes: Uint8Array<ArrayBuffer>;
  exports: Record<string, ir.FnDecl>;
  buffers: Record<string, WasmBuffer>;
  imports: WebAssembly.Imports;
}

function discover(module: ir.Module) {
  const functions = new Map<ir.FnDecl, number>();
  const globals = new Set<ir.GlobalVarDecl>();
  const assertions = new Set<ir.ConstAssertNode>();
  for (const root of module.roots) if (root[0] === ir.constAssertKind) assertions.add(root);
  const spills = new Set<ir.Expr>();
  let alignment = 16;
  const seen = new Set<unknown>();
  const raw = 'Raw WGSL must be lowered with the WGSL parser (lowerRaw) before compiling to Wasm';
  if (module.template?.length) throw new Error(raw);

  // The graph contains backreferences to declarations, and raw declarations
  // can even contain themselves. Visit each tuple once, including useKind edges.
  function visit(value: unknown) {
    if (!Array.isArray(value) || seen.has(value)) return;
    seen.add(value);
    if (value[0] === ir.alignKind) alignment = Math.max(alignment, value[1]);
    const node = value as unknown as ir.Node;
    if (typeof node !== 'number') {
      switch (node[0]) {
        case ir.rawDeclKind:
        case ir.rawExprKind:
        case ir.rawStmtKind:
          throw new Error(raw);
        case ir.fnKind:
          functions.set(node, functions.size);
          break;
        case ir.globalVarKind:
          globals.add(node);
          break;
        case ir.useKind:
          if (node[1][0] === ir.constAssertKind) assertions.add(node[1]);
          break;
        case ir.addressOfKind:
        case ir.indexKind: {
          if (node[0] === ir.indexKind && node[3][0] === ir.literalKind) break;
          let base = node[2];
          while (
            base[0] === ir.memberKind ||
            base[0] === ir.indexKind ||
            (base[0] === ir.swizzleKind && base[3].length === 1)
          ) {
            base = base[2];
          }
          spills.add(base);
          break;
        }
      }
    }
    for (const child of value) visit(child);
  }
  visit(module.roots);
  return { functions, globals, assertions, spills, alignment };
}

// f16 is widened to f32 in locals and signatures. Keep the two-byte storage
// representation at memory boundaries, including subnormals and ties to even.
function halfImports() {
  const bits = new DataView(new ArrayBuffer(4));
  return {
    unpack(word: number) {
      const sign = word & 0x8000 ? -1 : 1;
      const exp = (word >>> 10) & 31;
      const mantissa = word & 1023;
      if (exp === 31) return mantissa ? Number.NaN : sign * Infinity;
      if (exp === 0) return sign * mantissa * 2 ** -24;
      return sign * (1024 + mantissa) * 2 ** (exp - 25);
    },
    pack(x: number) {
      bits.setFloat32(0, x);
      const word = bits.getUint32(0);
      const sign = (word >>> 16) & 0x8000;
      const mag = Math.abs(x);
      if (Number.isNaN(x)) return 0x7e00;
      if (mag >= 65520) return sign | 0x7c00;
      const exp = Math.max(0, ((word >>> 23) & 255) - 112);
      const scaled = exp ? (word & 0x7fffff) / 8192 : mag * 2 ** 24;
      const rounded = Math.round(scaled);
      const even = rounded - scaled === 0.5 ? rounded & ~1 : rounded;
      return sign | ((exp << 10) + even);
    },
  };
}

/**
 * Emit a standalone binary and the imports needed to instantiate it.
 * Scalars use i32/f32. Composite arguments and results are flattened in
 * declaration order, with matrices in column order. Pointers are byte offsets.
 * Private/workgroup storage persists for the lifetime of this CPU instance.
 */
export function flattenWasm(module: ir.Module, options: WasmOptions = {}): WasmResult {
  const { functions, globals, assertions, spills, alignment } = discover(module);
  const overrides = options.overrides ?? {};
  const layout = createLayout(overrides);
  const exports: Record<string, ir.FnDecl> = Object.create(null);
  const buffers: Record<string, WasmBuffer> = Object.create(null);
  const names = new Set(['memory', '__stack']);
  const indices = new Map<string, number>();
  const bindings = new Map<ir.GlobalVarDecl, WasmBuffer>();
  function unique(base: string) {
    let name = base;
    for (let n = 1; names.has(name); n++) name = `${base}_${n}`;
    names.add(name);
    return name;
  }
  for (const root of new Set(module.roots)) {
    if (root[0] !== ir.fnKind) continue;
    const name = unique(root[2] || 'fn');
    indices.set(name, required(functions.get(root)));
    exports[name] = root;
  }
  let end = 0;
  const init: ir.Stmt[] = [...assertions];
  for (const decl of globals) {
    const name = unique(decl[2] || 'buffer');
    const info = layout(decl[1]);
    let size = info.size;
    const buffer: WasmBuffer = { declaration: decl, offset: 0, size, layout: info };
    if (info.tail) {
      const n = options.lengths?.[name];
      if (n === undefined || !Number.isSafeInteger(n) || n < 0) {
        throw new Error(`Supply a non-negative lengths['${name}'] for the runtime array`);
      }
      buffer.lengthOffset = align(end, 4);
      buffer.capacity = n;
      end = buffer.lengthOffset + 4;
      size += info.tail.stride * n;
    }
    buffer.size = size;
    buffer.offset = align(end, info.align);
    end = buffer.offset + size;
    bindings.set(decl, buffer);
    buffers[name] = buffer;
    if (decl[5]) init.push([ir.assignKind, '=', decl, decl[5]]);
  }
  const imports: Import[] = [];
  const env = {
    functions,
    bindings,
    layout,
    spills,
    imports,
    overrides,
    alignment,
    simd: options.simd ?? false,
  };
  const bodies = [...functions.keys()].map((fn) => compile(env, fn));
  let start: number | undefined;
  if (init.length || [...bindings.values()].some((b) => b.lengthOffset !== undefined)) {
    start = bodies.length;
    bodies.push(
      compile(env, [ir.fnKind, ir.voidType, undefined, [], [ir.blockKind, init], [], []], true),
    );
  }
  // WGSL forbids recursion, so the sum of all frames bounds the deepest call.
  const stackBase = align(end, alignment);
  const stackSize = bodies.reduce((sum, b) => sum + b.frameSize, 0);
  const bytes = encode(imports, bodies, indices, stackBase, stackSize, start);
  const host: WebAssembly.Imports = {};
  if (imports.some((fn) => fn.module === 'Math'))
    host.Math = Math as unknown as WebAssembly.ModuleImports;
  if (imports.some((fn) => fn.module === 'half')) host.half = halfImports();
  return { bytes, imports: host, exports, buffers };
}

export type WasmValue = number | boolean | ArrayLike<WasmValue> | { [k: string]: WasmValue };
type Callable = (...args: WasmValue[]) => WasmValue | undefined;

function unpack(layout: Layout, value: WasmValue): number[] {
  if (layout.scalar) return [layout.scalar === ir.bool ? Number(Boolean(value)) : Number(value)];
  if (layout.fields) {
    const obj = value as Record<string, WasmValue>;
    return layout.fields.flatMap((m) => unpack(m.layout, required(obj[m.name])));
  }
  const seq = value as ArrayLike<WasmValue>;
  const flat = ir.isMatrixType(layout.type) && typeof seq[0] === 'number';
  const n = required(layout.count) * (flat ? required(layout.element?.count) : 1);
  if (seq.length !== n) throw new TypeError(`Expected ${n} components, got ${seq.length}`);
  if (flat) return Array.from(seq, Number);
  return Array.from(seq).flatMap((item) => unpack(required(layout.element), item));
}

function pack(layout: Layout, values: number[]): WasmValue | undefined {
  let index = 0;
  function read(info: Layout): WasmValue {
    if (info.scalar) {
      const n = required(values[index++]);
      return info.scalar === ir.bool ? Boolean(n) : info.scalar === ir.u32 ? n >>> 0 : n;
    }
    if (info.fields) return Object.fromEntries(info.fields.map((m) => [m.name, read(m.layout)]));
    const lanes = Array.from({ length: required(info.count) }, () => read(required(info.element)));
    return ir.isMatrixType(info.type) ? lanes.flat() : lanes;
  }
  return layout.type === ir.voidType ? undefined : read(layout);
}

/** JS wrappers take one argument per IR parameter. Vectors are array-like,
 * matrices are flat column-major arrays, structs are records and bools are booleans.
 * Use instance.exports for direct scalar calls with no JS marshalling. */
export function instantiateWasm(module: ir.Module, options: WasmOptions = {}) {
  const result = flattenWasm(module, options);
  const instance = new WebAssembly.Instance(new WebAssembly.Module(result.bytes), result.imports);
  const memory = instance.exports.memory as WebAssembly.Memory;
  const stack = instance.exports.__stack as WebAssembly.Global;
  const layout = createLayout(options.overrides ?? {});
  const exports: Record<string, Callable> = Object.create(null);
  for (const [name, fn] of Object.entries(result.exports)) {
    const callable = instance.exports[name] as (...args: number[]) => number | number[];
    const params = fn[3].map((p) => layout(p[1]));
    const out = layout(fn[1]);
    exports[name] = (...args) => {
      const base = stack.value;
      try {
        const value = callable(...params.flatMap((p, j) => unpack(p, required(args[j]))));
        return pack(out, Array.isArray(value) ? value : [value]);
      } finally {
        // A discard or bounds trap unwinds the native stack but skips Wasm
        // epilogues. Restore the shadow stack before the next invocation.
        stack.value = base;
      }
    };
  }
  return { ...result, instance, memory, exports };
}
