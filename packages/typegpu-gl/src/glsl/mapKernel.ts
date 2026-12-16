import { wgsir } from 'typegpu/~internal';
import { WebGLFallbackUnsupportedError } from '../errors.ts';
import { describeType, sizeOf } from './flattener.ts';

/**
 * Map-style compute: a compute entry function whose every write to storage goes to the element
 * at its own invocation index can run as a fragment pass, one fragment per element of the
 * written buffer (see `lowerMapKernel` and the WebGL root's compute pipeline).
 *
 * {@link analyzeMapKernel} is the check. It's a walk over the IR of the entry function and of
 * every function it calls, which tracks which values are the invocation index:
 * - `global_invocation_id.x` (the entry's builtin parameter),
 * - a `let` (or `const`) initialized with one,
 * - a parameter of a called function whose argument is one, at that call site (so the callback
 *   of `root.createGuardedComputePipeline((x) => { out.$[x] = ... })` works),
 * - `u32(...)` of one.
 * Every place that's written to in a storage buffer has to be `buffer[index]` (or a member,
 * component or element of it) with such an index, and so does every place read from the
 * written buffer, since other elements belong to other invocations. Pointers into the buffer
 * are checked where they're taken. Atomics, barriers, workgroup memory and storage textures are
 * rejected, they have no fragment-shader counterpart.
 */

export class MapKernelError extends WebGLFallbackUnsupportedError {
  constructor(entry: string, problem: string) {
    super(`running compute entry '${entry}' as a map`, problem);
    this.name = 'MapKernelError';
    Object.setPrototypeOf(this, MapKernelError.prototype);
  }
}

export interface MapKernel {
  readonly entry: wgsir.FnDecl;
  /** The storage buffer the kernel writes, `array<E, N>` */
  readonly output: wgsir.GlobalVarDecl;
  /** E: f32, i32, u32 or a vector of them */
  readonly elementType: wgsir.TypeNode;
  /** Bytes between elements: 4, 8 or 16 */
  readonly stride: number;
  readonly workgroupSize: readonly [number, number, number];
}

const writtenBy = (v: wgsir.GlobalVarDecl) =>
  v[3] === 'storage' && v[4] !== undefined && v[4] !== 'read';

/** Barriers, atomics and storage textures have no fragment-stage counterpart */
const rejectedBuiltins: Record<string, string> = {
  workgroupBarrier: 'barriers',
  storageBarrier: 'barriers',
  textureBarrier: 'barriers',
  workgroupUniformLoad: 'workgroup memory',
  textureStore: 'storage textures',
};

interface Context {
  readonly fn: wgsir.FnDecl;
  /** Declarations whose value is the invocation index */
  readonly indices: Set<object>;
  /** The `global_invocation_id` parameter, in the entry function */
  readonly invocationId: wgsir.ParamDecl | undefined;
  /** Pointers to the invocation's own element of the written buffer */
  readonly ownPointers: Set<object>;
}

export function analyzeMapKernel(entry: wgsir.FnDecl): MapKernel {
  return new MapKernelAnalysis(entry).run();
}

class MapKernelAnalysis {
  readonly #entry: wgsir.FnDecl;
  readonly #entryName: string;
  readonly #outputs = new Set<wgsir.GlobalVarDecl>();
  /** The buffer each pointer to an invocation's own element points into */
  readonly #pointerTargets = new Map<object, wgsir.GlobalVarDecl>();
  /** Functions already checked, with which of their parameters were indices */
  readonly #checked = new Set<string>();
  readonly #fnIds = new Map<object, number>();

  constructor(entry: wgsir.FnDecl) {
    this.#entry = entry;
    this.#entryName = entry[2] ?? '<unnamed>';
  }

  #fail(problem: string): never {
    throw new MapKernelError(this.#entryName, problem);
  }

  run(): MapKernel {
    const entry = this.#entry;
    const invocationId = entry[3].find((param) =>
      param[3].some(
        (a) =>
          typeof a === 'object' && a[0] === wgsir.builtinKind && a[1] === 'global_invocation_id',
      ),
    );
    this.#fn({ fn: entry, indices: new Set(), invocationId, ownPointers: new Set() });

    if (this.#outputs.size === 0) {
      this.#fail('it writes to no storage buffer, so it has no visible effect');
    }
    if (this.#outputs.size > 1) {
      this.#fail(
        `it writes to ${this.#outputs.size} storage buffers (${[...this.#outputs].map((o) => `'${o[2] ?? '<unnamed>'}'`).join(', ')}), only one is supported`,
      );
    }
    const output = [...this.#outputs][0] as wgsir.GlobalVarDecl;
    const array = output[1];
    if (typeof array !== 'object' || array[0] !== wgsir.arrayKind) {
      this.#fail(
        `'${output[2] ?? '<unnamed>'}' is not an array, so every invocation writes the same value`,
      );
    }
    const element = array[1];
    const scalar = wgsir.getScalarBasis(element);
    if (
      !(scalar === wgsir.f32 || scalar === wgsir.i32 || scalar === wgsir.u32) ||
      !(typeof element === 'number' || wgsir.isVectorType(element))
    ) {
      this.#fail(
        `the elements of '${output[2] ?? '<unnamed>'}' are ${typeName(element)}, only f32, i32, u32 and vectors of them are supported`,
      );
    }
    const size = sizeOf(element);
    const workgroupSize = entry[5].find(
      (a) => typeof a === 'object' && a[0] === wgsir.workgroupSizeKind,
    ) as readonly [number, number, number?, number?] | undefined;
    return {
      entry,
      output,
      elementType: element,
      stride: size === 12 ? 16 : size,
      workgroupSize: [workgroupSize?.[1] ?? 1, workgroupSize?.[2] ?? 1, workgroupSize?.[3] ?? 1],
    };
  }

  #fn(ctx: Context) {
    const fn = ctx.fn;
    let id = this.#fnIds.get(fn);
    if (id === undefined) {
      id = this.#fnIds.size;
      this.#fnIds.set(fn, id);
    }
    const key = `${id}:${fn[3].map((p) => (ctx.indices.has(p) ? 1 : 0)).join('')}`;
    if (this.#checked.has(key)) return;
    this.#checked.add(key);
    for (const statement of fn[4][1]) this.#stmt(ctx, statement);
  }

  #where(ctx: Context): string {
    return ctx.fn === this.#entry ? '' : ` (in function '${ctx.fn[2] ?? '<unnamed>'}')`;
  }

  /** Whether the expression is the invocation index */
  #isIndex(ctx: Context, expr: wgsir.Expr): boolean {
    if (ctx.indices.has(expr)) return true;
    switch (expr[0]) {
      case wgsir.swizzleKind:
        return expr[3] === 'x' && expr[2] === ctx.invocationId && ctx.invocationId !== undefined;
      case wgsir.indexKind:
        return (
          ctx.invocationId !== undefined &&
          expr[2] === ctx.invocationId &&
          expr[3][0] === wgsir.literalKind &&
          expr[3][2] === 0
        );
      case wgsir.constructKind:
        return (
          expr[1] === wgsir.u32 &&
          expr[2].length === 1 &&
          this.#isIndex(ctx, expr[2][0] as wgsir.Expr)
        );
    }
    return false;
  }

  /**
   * The buffer and index of a place in a written buffer: `buffer[index]...`, or a pointer to
   * the invocation's own element. `undefined` if the place isn't in a written buffer.
   */
  #placeIn(
    ctx: Context,
    expr: wgsir.Expr,
  ): { output: wgsir.GlobalVarDecl; own: boolean } | undefined {
    let current = expr;
    let top: wgsir.Expr | undefined;
    for (;;) {
      if (ctx.ownPointers.has(current)) {
        return { output: this.#pointerTargets.get(current) as wgsir.GlobalVarDecl, own: true };
      }
      switch (current[0]) {
        case wgsir.memberKind:
        case wgsir.swizzleKind:
        case wgsir.derefKind:
        case wgsir.addressOfKind:
          current = current[2];
          continue;
        case wgsir.indexKind:
          top = current;
          current = current[2];
          continue;
        case wgsir.globalVarKind: {
          const decl = current;
          if (!writtenBy(decl)) return undefined;
          // The index applied to the buffer itself is the last one met on the way down
          const index =
            top !== undefined && top[2] === decl ? (top as wgsir.IndexNode)[3] : undefined;
          return { output: decl, own: index !== undefined && this.#isIndex(ctx, index) };
        }
      }
      return undefined;
    }
  }

  #write(ctx: Context, target: wgsir.Expr, statement: string) {
    const place = this.#placeIn(ctx, target);
    if (place === undefined) {
      // Writes to locals and private variables are the invocation's own
      this.#expr(ctx, target);
      return;
    }
    if (!place.own) {
      this.#fail(
        `the write \`${statement}\`${this.#where(ctx)} isn't indexed by global_invocation_id.x. Each invocation may only write the element at its own index`,
      );
    }
    this.#outputs.add(place.output);
    this.#indicesOf(ctx, target);
  }

  /** Checks the index expressions inside a place (they're reads) */
  #indicesOf(ctx: Context, place: wgsir.Expr) {
    let current = place;
    while (
      current[0] === wgsir.memberKind ||
      current[0] === wgsir.swizzleKind ||
      current[0] === wgsir.indexKind ||
      current[0] === wgsir.derefKind
    ) {
      if (current[0] === wgsir.indexKind) this.#expr(ctx, current[3]);
      current = current[2];
    }
  }

  #stmt(ctx: Context, statement: wgsir.Stmt) {
    if (typeof statement === 'number') return;
    switch (statement[0]) {
      case wgsir.assignKind: {
        const [, op, lhs, rhs] = statement;
        this.#expr(ctx, rhs);
        if (lhs !== undefined) {
          if (op !== '=') this.#read(ctx, lhs);
          this.#write(ctx, lhs, `${describe(lhs)} ${op} ${describe(rhs)}`);
        }
        return;
      }
      case wgsir.incrementKind:
      case wgsir.decrementKind:
        this.#read(ctx, statement[1]);
        this.#write(
          ctx,
          statement[1],
          `${describe(statement[1])}${statement[0] === wgsir.incrementKind ? '++' : '--'}`,
        );
        return;
      case wgsir.letKind:
      case wgsir.constKind:
      case wgsir.varKind: {
        const decl = statement as wgsir.LocalDecl;
        const init = decl[3];
        const type = decl[1];
        if (
          typeof type === 'object' &&
          type[0] === wgsir.ptrKind &&
          type[1] === 'storage' &&
          init !== undefined
        ) {
          const place = this.#placeIn(ctx, init);
          if (place !== undefined) {
            if (!place.own) {
              this.#fail(
                `the pointer \`${decl[2] ?? '<unnamed>'} = ${describe(init)}\`${this.#where(ctx)} isn't to the element at global_invocation_id.x. Each invocation may only touch its own element`,
              );
            }
            ctx.ownPointers.add(decl);
            this.#pointerTargets.set(decl, place.output);
            this.#indicesOf(ctx, init[0] === wgsir.addressOfKind ? init[2] : init);
            return;
          }
        }
        if (init !== undefined) {
          this.#expr(ctx, init);
          if (decl[0] !== wgsir.varKind && this.#isIndex(ctx, init)) ctx.indices.add(decl);
        }
        return;
      }
      case wgsir.blockKind:
        for (const s of statement[1]) this.#stmt(ctx, s);
        return;
      case wgsir.ifKind:
        this.#expr(ctx, statement[1]);
        this.#stmt(ctx, statement[2]);
        if (statement[3] !== undefined) this.#stmt(ctx, statement[3]);
        return;
      case wgsir.forKind:
        if (statement[1] !== undefined) this.#stmt(ctx, statement[1]);
        if (statement[2] !== undefined) this.#expr(ctx, statement[2]);
        if (statement[3] !== undefined) this.#stmt(ctx, statement[3]);
        this.#stmt(ctx, statement[4]);
        return;
      case wgsir.whileKind:
        this.#expr(ctx, statement[1]);
        this.#stmt(ctx, statement[2]);
        return;
      case wgsir.loopKind:
        this.#stmt(ctx, statement[1]);
        if (statement[2] !== undefined) this.#stmt(ctx, statement[2]);
        return;
      case wgsir.switchKind:
        this.#expr(ctx, statement[1]);
        for (const [selectors, block] of statement[2]) {
          for (const selector of selectors) if (selector !== undefined) this.#expr(ctx, selector);
          this.#stmt(ctx, block);
        }
        return;
      case wgsir.returnKind:
        if (statement[1] !== undefined) this.#expr(ctx, statement[1]);
        return;
      case wgsir.breakIfKind:
      case wgsir.exprStmtKind:
        this.#expr(ctx, statement[1]);
        return;
      case wgsir.attributedStmtKind:
        this.#stmt(ctx, statement[2]);
        return;
      case wgsir.rawStmtKind:
        this.#raw(ctx, statement[1]);
        return;
      case wgsir.callKind:
      case wgsir.builtinCallKind:
      case wgsir.rawExprKind:
        this.#expr(ctx, statement);
        return;
    }
  }

  /** A read of a place: reading other invocations' elements of the written buffer is a race */
  #read(ctx: Context, expr: wgsir.Expr) {
    const place = this.#placeIn(ctx, expr);
    if (place !== undefined && !place.own) {
      this.#fail(
        `the read \`${describe(expr)}\`${this.#where(ctx)} isn't indexed by global_invocation_id.x, and '${place.output[2] ?? '<unnamed>'}' is written by the kernel. Each invocation may only read the element at its own index of the buffer it writes`,
      );
    }
    if (place !== undefined) this.#indicesOf(ctx, expr);
    return place !== undefined;
  }

  #expr(ctx: Context, expr: wgsir.Expr) {
    switch (expr[0]) {
      case wgsir.memberKind:
      case wgsir.swizzleKind:
      case wgsir.indexKind:
      case wgsir.derefKind:
        if (this.#read(ctx, expr)) return;
        this.#expr(ctx, expr[2]);
        if (expr[0] === wgsir.indexKind) this.#expr(ctx, expr[3]);
        return;
      case wgsir.globalVarKind: {
        const decl = expr;
        if (decl[3] === 'workgroup')
          this.#fail(`it uses workgroup memory ('${decl[2] ?? '<unnamed>'}')`);
        if (typeof decl[1] === 'object' && decl[1][0] === wgsir.atomicKind)
          this.#fail('it uses atomics');
        if (writtenBy(decl)) this.#read(ctx, expr);
        return;
      }
      case wgsir.addressOfKind:
        this.#expr(ctx, expr[2]);
        return;
      case wgsir.unaryKind:
        this.#expr(ctx, expr[3]);
        return;
      case wgsir.binaryKind:
        this.#expr(ctx, expr[3]);
        this.#expr(ctx, expr[4]);
        return;
      case wgsir.constructKind:
        for (const arg of expr[2]) this.#expr(ctx, arg);
        return;
      case wgsir.builtinCallKind: {
        const name = expr[2];
        if (name.startsWith('atomic')) this.#fail(`it uses atomics ('${name}'${this.#where(ctx)})`);
        const rejected = rejectedBuiltins[name];
        if (rejected !== undefined)
          this.#fail(`it uses ${rejected} ('${name}'${this.#where(ctx)})`);
        for (const arg of expr[3]) this.#expr(ctx, arg);
        return;
      }
      case wgsir.callKind: {
        const callee = expr[2];
        const args = expr[3];
        for (const arg of args) this.#expr(ctx, arg);
        if (callee[0] !== wgsir.fnKind) {
          if (callee[0] === wgsir.rawDeclKind) this.#raw(ctx, callee[3]);
          return;
        }
        const indices = new Set<object>();
        callee[3].forEach((param, i) => {
          const arg = args[i];
          if (arg === undefined) return;
          if (this.#isIndex(ctx, arg)) indices.add(param);
          if (
            typeof param[1] === 'object' &&
            param[1][0] === wgsir.ptrKind &&
            param[1][1] === 'storage'
          ) {
            this.#fail(
              `it passes a pointer into a storage buffer to '${callee[2] ?? '<unnamed>'}'${this.#where(ctx)}`,
            );
          }
        });
        this.#fn({ fn: callee, indices, invocationId: undefined, ownPointers: new Set() });
        return;
      }
      case wgsir.rawExprKind:
        this.#raw(ctx, expr[2]);
        return;
    }
  }

  #raw(ctx: Context, parts: wgsir.RawParts) {
    const seen = new Set<object>();
    const visit = (node: unknown) => {
      if (!Array.isArray(node) || seen.has(node)) return;
      seen.add(node);
      if (node[0] === wgsir.globalVarKind && writtenBy(node as unknown as wgsir.GlobalVarDecl)) {
        this.#fail(
          `it uses '${node[2] ?? '<unnamed>'}' in raw WGSL code${this.#where(ctx)}, which can't be checked`,
        );
      }
      if (node[0] === wgsir.globalVarKind && node[3] === 'workgroup') {
        this.#fail(`it uses workgroup memory ('${node[2] ?? '<unnamed>'}')`);
      }
      for (const child of node) visit(child);
    };
    visit(parts);
  }
}

// ---------------------------------------------------------------------------------------------
// Expressions in error messages, spelled like WGSL
// ---------------------------------------------------------------------------------------------

const scalarSuffix = new Map<unknown, string>([
  [wgsir.u32, 'u'],
  [wgsir.i32, 'i'],
  [wgsir.f32, 'f'],
]);

const scalarNames = new Map<unknown, string>([
  [wgsir.f32, 'f32'],
  [wgsir.i32, 'i32'],
  [wgsir.u32, 'u32'],
  [wgsir.f16, 'f16'],
  [wgsir.bool, 'bool'],
  [wgsir.abstractInt, 'abstract-int'],
  [wgsir.abstractFloat, 'abstract-float'],
]);

/** A type, spelled like WGSL */
export function typeName(type: wgsir.TypeNode): string {
  const scalar = scalarNames.get(type);
  if (scalar !== undefined) return scalar;
  if (typeof type === 'object') {
    const t = type as readonly unknown[];
    if (wgsir.isVectorType(type))
      return `vec${(t[0] as number) - wgsir.vec2Kind + 2}<${typeName(t[1] as wgsir.TypeNode)}>`;
    if (wgsir.isMatrixType(type)) {
      const index = (t[0] as number) - wgsir.mat2x2Kind;
      return `mat${Math.floor(index / 3) + 2}x${(index % 3) + 2}<${typeName(t[1] as wgsir.TypeNode)}>`;
    }
    if (t[0] === wgsir.structKind) return `struct ${String(t[1])}`;
    if (t[0] === wgsir.arrayKind) {
      const element = typeName(t[1] as wgsir.TypeNode);
      return t[2] ? `array<${element}, ${t[2] as number}>` : `array<${element}>`;
    }
  }
  return describeType(type);
}

export function describe(expr: wgsir.Expr): string {
  switch (expr[0]) {
    case wgsir.literalKind:
      return `${String(expr[2])}${scalarSuffix.get(expr[1]) ?? ''}`;
    case wgsir.letKind:
    case wgsir.varKind:
    case wgsir.constKind:
    case wgsir.paramKind:
    case wgsir.globalVarKind:
    case wgsir.globalConstKind:
    case wgsir.overrideKind:
      return expr[2] ?? '<unnamed>';
    case wgsir.memberKind:
      return `${describe(expr[2])}.${expr[3]}`;
    case wgsir.swizzleKind:
      return `${describe(expr[2])}.${expr[3]}`;
    case wgsir.indexKind:
      return `${describe(expr[2])}[${describe(expr[3])}]`;
    case wgsir.unaryKind:
      return `${expr[2]}${describe(expr[3])}`;
    case wgsir.binaryKind:
      return `(${describe(expr[3])} ${expr[2]} ${describe(expr[4])})`;
    case wgsir.derefKind:
      return `(*${describe(expr[2])})`;
    case wgsir.addressOfKind:
      return `(&${describe(expr[2])})`;
    case wgsir.callKind:
      return `${(expr[2] as { 2?: string })[2] ?? '<fn>'}(${expr[3].map(describe).join(', ')})`;
    case wgsir.builtinCallKind:
      return `${expr[2]}(${expr[3].map(describe).join(', ')})`;
    case wgsir.constructKind:
      return `${typeName(expr[1])}(${expr[2].map(describe).join(', ')})`;
  }
  return '…';
}

// ---------------------------------------------------------------------------------------------
// Lowering
// ---------------------------------------------------------------------------------------------

export interface LoweredMapKernel {
  readonly module: wgsir.Module;
  /** `fn mapMain(texel: u32) -> vec4u`, the bits of one texel of the written buffer */
  readonly main: wgsir.FnDecl;
  /**
   * A read-only stand-in for the written buffer, holding what it held before the dispatch. The
   * read-only storage lowering turns it into the buffer's current data texture.
   */
  readonly previous: wgsir.GlobalVarDecl;
  /** A `u32` uniform with the number of invocations of the dispatch */
  readonly invocationCount: wgsir.GlobalVarDecl;
}

const u32 = wgsir.u32;
const vec4u: wgsir.TypeNode = [wgsir.vec4Kind, wgsir.u32];
const vec3u: wgsir.TypeNode = [wgsir.vec3Kind, wgsir.u32];
const lit = (value: number): wgsir.Expr => [wgsir.literalKind, u32, value];

/**
 * Rewrites a kernel that passed {@link analyzeMapKernel} into a function that computes one texel
 * of the written buffer (16 bytes: 1, 2 or 4 elements, so as many invocations).
 *
 * The invocation's element of the written buffer becomes a private variable, set to the
 * element's previous value before the entry function runs, and packed into the texel after.
 * Reads and writes of `buffer[index]` become reads and writes of that variable, which also
 * keeps WGSL's semantics of an invocation reading back what it wrote. The previous values come
 * from a read-only stand-in of the buffer, which `lowerReadonlyStorage` takes care of.
 */
export function lowerMapKernel(module: wgsir.Module, kernel: MapKernel): LoweredMapKernel {
  const { output, elementType, stride, entry } = kernel;
  const hint = output[2] ?? 'buffer';
  const element: wgsir.GlobalVarDecl = [
    wgsir.globalVarKind,
    elementType,
    `${hint}Element`,
    'private',
    undefined,
    undefined,
    [],
  ];
  const previous: wgsir.GlobalVarDecl = [
    wgsir.globalVarKind,
    output[1],
    `${hint}Previous`,
    'storage',
    'read',
    undefined,
    [],
  ];
  const invocationCount: wgsir.GlobalVarDecl = [
    wgsir.globalVarKind,
    u32,
    'invocationCount',
    'uniform',
    undefined,
    undefined,
    [],
  ];

  const affected = new Map<object, boolean>();
  const isAffected = (node: unknown): boolean => {
    if (!Array.isArray(node)) return false;
    const known = affected.get(node);
    if (known !== undefined) return known;
    affected.set(node, false);
    const result = (node as unknown) === output || node.some(isAffected);
    affected.set(node, result);
    return result;
  };

  const toPrivate = (type: wgsir.TypeNode): wgsir.TypeNode =>
    typeof type === 'object' && type[0] === wgsir.ptrKind && type[1] === 'storage'
      ? [wgsir.ptrKind, 'private', type[2], 'read_write']
      : type;

  const rebuilt = new Map<object, unknown>();
  const rewrite = (node: unknown): unknown => {
    if (!Array.isArray(node) || !isAffected(node)) return node;
    const done = rebuilt.get(node);
    if (done !== undefined) return done;
    // `buffer[index]` is the invocation's own element (the analysis made sure of it)
    if (node[0] === wgsir.indexKind && (node[2] as unknown) === output) {
      rebuilt.set(node, element);
      return element;
    }
    const copy: unknown[] = [];
    rebuilt.set(node, copy);
    for (const child of node) copy.push(rewrite(child));
    // Pointers into the buffer now point to the private variable
    if (
      node[0] === wgsir.addressOfKind ||
      node[0] === wgsir.letKind ||
      node[0] === wgsir.constKind
    ) {
      copy[1] = toPrivate(copy[1] as wgsir.TypeNode);
    }
    return copy;
  };
  const loweredEntry = rewrite(entry) as wgsir.FnDecl;

  // The arguments of the entry function, for invocation `i` of a one-dimensional dispatch
  const i: wgsir.LetDecl = [wgsir.letKind, u32, 'invocation', lit(0)];
  const [sizeX] = kernel.workgroupSize;
  const args = loweredEntry[3].map((param): wgsir.Expr => {
    const builtin = param[3].find((a) => typeof a === 'object' && a[0] === wgsir.builtinKind) as
      | readonly [number, string]
      | undefined;
    const vec = (x: wgsir.Expr): wgsir.Expr => [wgsir.constructKind, vec3u, [x, lit(0), lit(0)]];
    switch (builtin?.[1]) {
      case 'global_invocation_id':
        return vec(i);
      case 'local_invocation_id':
        return vec([wgsir.binaryKind, u32, '%', i, lit(sizeX)]);
      case 'local_invocation_index':
        return [wgsir.binaryKind, u32, '%', i, lit(sizeX)];
      case 'workgroup_id':
        return vec([wgsir.binaryKind, u32, '/', i, lit(sizeX)]);
    }
    throw new MapKernelError(
      entry[2] ?? '<unnamed>',
      `its '${builtin?.[1] ?? param[2]}' input has no counterpart in a fragment pass`,
    );
  });

  const perTexel = 16 / stride;
  const words = Math.min(stride, sizeOf(elementType)) / 4;
  const texel: wgsir.ParamDecl = [wgsir.paramKind, u32, 'texel', []];
  const bits: wgsir.VarDecl = [wgsir.varKind, vec4u, 'bits', [wgsir.constructKind, vec4u, []]];
  const statements: wgsir.Stmt[] = [bits];
  for (let lane = 0; lane < perTexel; lane++) {
    const index: wgsir.LetDecl = [
      wgsir.letKind,
      u32,
      'invocation',
      [wgsir.binaryKind, u32, '+', [wgsir.binaryKind, u32, '*', texel, lit(perTexel)], lit(lane)],
    ];
    const laneArgs = args.map((arg) => replace(arg, i, index));
    const pack: wgsir.Stmt[] = [];
    for (let c = 0; c < words; c++) {
      const component: wgsir.Expr =
        words === 1
          ? element
          : [wgsir.indexKind, wgsir.getScalarBasis(elementType) as wgsir.TypeNode, element, lit(c)];
      const asBits: wgsir.Expr =
        wgsir.getScalarBasis(elementType) === u32
          ? component
          : [wgsir.builtinCallKind, u32, 'bitcast', [component]];
      pack.push([
        wgsir.assignKind,
        '=',
        [wgsir.indexKind, u32, bits, lit(lane * words + c)],
        asBits,
      ]);
    }
    statements.push([
      wgsir.blockKind,
      [
        index,
        [wgsir.assignKind, '=', element, [wgsir.indexKind, elementType, previous, index]],
        [
          wgsir.ifKind,
          [wgsir.binaryKind, wgsir.bool, '<', index, invocationCount],
          [wgsir.blockKind, [[wgsir.callKind, wgsir.voidType, loweredEntry, laneArgs]]],
          undefined,
        ],
        ...pack,
      ],
    ]);
  }
  statements.push([wgsir.returnKind, bits]);
  const main: wgsir.FnDecl = [
    wgsir.fnKind,
    vec4u,
    'mapMain',
    [texel],
    [wgsir.blockKind, statements],
    [],
    [],
  ];

  return {
    module: { ...module, roots: [main], template: undefined },
    main,
    previous,
    invocationCount,
  };
}

/** A copy of the expression with one node replaced */
function replace(expr: wgsir.Expr, from: object, to: wgsir.Expr): wgsir.Expr {
  if (expr === from) return to;
  if (!Array.isArray(expr)) return expr;
  return (expr as unknown as readonly unknown[]).map((child) =>
    Array.isArray(child) ? replace(child as unknown as wgsir.Expr, from, to) : child,
  ) as unknown as wgsir.Expr;
}
