import { wgsir } from 'typegpu/~internal';
import { alignOf, roundUp, sizeOf } from './flattener.ts';
import { DATA_TEXTURE_ATTRIBUTE, DATA_TEXTURE_WIDTH, loweredFrom, unsupported } from './helper.ts';

/**
 * Read-only storage buffers as data textures.
 *
 * WebGL 2 has no storage buffers, but a shader can read any texel of a texture with
 * `texelFetch`. So a `var<storage, read>` becomes an RGBA32UI texture holding the bytes of the
 * buffer (16 per texel, {@link DATA_TEXTURE_WIDTH} texels per row), and every load from it
 * becomes a call to a function that fetches the words the loaded value is made of and puts the
 * value back together (bitcasts for floats and signed integers, constructors for vectors,
 * matrices, structs and arrays). `arrayLength` becomes a uniform the root sets from the size of
 * the buffer.
 *
 * This is a pass over the IR that returns a new module, rather than special cases in the GLSL
 * flattener's printing of members and indices. What it produces is ordinary IR (`textureLoad`,
 * `bitcast`, constructors, a generated function per loaded type), valid WGSL even, so the
 * flattener needs nothing new beyond not flipping these textures. Pointers into the buffer
 * become word offsets, which is a rewrite of declarations as well as expressions, and that's
 * much easier on the tree than while printing it.
 */

const WIDTH_BITS = Math.log2(DATA_TEXTURE_WIDTH);

export interface DataTextureInfo {
  /** The storage buffer variable the texture stands in for */
  readonly storage: wgsir.GlobalVarDecl;
  readonly texture: wgsir.GlobalVarDecl;
}

export interface ArrayLengthInfo {
  readonly storage: wgsir.GlobalVarDecl;
  /** A `u32` uniform that holds the element count of the runtime-sized array */
  readonly uniform: wgsir.GlobalVarDecl;
  /** Byte offset of the array in the buffer */
  readonly offset: number;
  readonly stride: number;
}

export interface LoweredStorage {
  readonly module: wgsir.Module;
  readonly dataTextures: readonly DataTextureInfo[];
  readonly arrayLengths: readonly ArrayLengthInfo[];
}

type Node = unknown;

/**
 * Every storage buffer the module reaches. Shaders WebGL runs can't write to them (map-style
 * compute kernels write through their own lowering, see `mapKernel.ts`), so mutable ones are
 * read-only here too, and writes are rejected.
 */
function findReadonlyStorage(module: wgsir.Module): Set<wgsir.GlobalVarDecl> {
  const found = new Set<wgsir.GlobalVarDecl>();
  const seen = new Set<object>();
  const visit = (node: Node) => {
    if (!Array.isArray(node) || seen.has(node)) return;
    seen.add(node);
    if (node[0] === wgsir.globalVarKind && node[3] === 'storage') {
      found.add(node as unknown as wgsir.GlobalVarDecl);
    }
    for (const child of node) visit(child);
  };
  visit(module.roots);
  visit(module.template);
  return found;
}

const u32 = wgsir.u32;
const vec4u: wgsir.TypeNode = [wgsir.vec4Kind, wgsir.u32];
const lit = (value: number): wgsir.Expr => [wgsir.literalKind, u32, value];
const add = (a: wgsir.Expr, b: wgsir.Expr): wgsir.Expr => [wgsir.binaryKind, u32, '+', a, b];
const mul = (a: wgsir.Expr, b: wgsir.Expr): wgsir.Expr => [wgsir.binaryKind, u32, '*', a, b];

function asU32(index: wgsir.Expr): wgsir.Expr {
  const type = wgsir.typeOf(index);
  if (type === u32) return index;
  if (index[0] === wgsir.literalKind && typeof index[2] === 'number') return lit(index[2]);
  return [wgsir.constructKind, u32, [index]];
}

/** Where a value in the buffer is: a constant byte offset, plus indices times strides */
interface Place {
  readonly storage: wgsir.GlobalVarDecl;
  /** A `u32` word offset evaluated earlier (a pointer), if any */
  readonly base: wgsir.Expr | undefined;
  readonly bytes: number;
  readonly dynamic: readonly (readonly [index: wgsir.Expr, stride: number])[];
  readonly type: wgsir.TypeNode;
}

function structOf(type: wgsir.TypeNode): wgsir.StructTypeNode | undefined {
  return typeof type === 'object' && type[0] === wgsir.structKind ? type : undefined;
}

function memberOffset(
  struct: wgsir.StructTypeNode,
  name: string,
): { offset: number; type: wgsir.TypeNode } {
  let offset = 0;
  for (const [memberName, type, attributes] of struct[2]) {
    offset = roundUp(offset, alignOf(type, attributes));
    if (memberName === name) return { offset, type };
    offset += sizeOf(type, attributes);
  }
  throw new Error(`Internal error, no member '${name}' in struct '${struct[1]}'.`);
}

function stride(element: wgsir.TypeNode): number {
  return roundUp(sizeOf(element), alignOf(element));
}

function columnInfo(type: wgsir.MatrixTypeNode): {
  columns: number;
  column: wgsir.TypeNode;
  stride: number;
} {
  const index = type[0] - wgsir.mat2x2Kind;
  const column: wgsir.TypeNode = [
    (wgsir.vec2Kind + (index % 3)) as typeof wgsir.vec2Kind,
    type[1] ?? wgsir.f32,
  ];
  return { columns: Math.floor(index / 3) + 2, column, stride: stride(column) };
}

/**
 * Lowers the read-only storage buffers of a module to data textures, see the top of this file.
 * Returns the module as is if it has none.
 */
export function lowerReadonlyStorage(
  module: wgsir.Module,
  /**
   * Where a link keeps the lowering of its earlier modules, so that a declaration is rewritten
   * into the same declaration every time (and is named and emitted once)
   */
  session?: Map<unknown, unknown>,
): LoweredStorage {
  const storages = findReadonlyStorage(module);
  const earlier = session?.get(StorageLowering) as StorageLowering | undefined;
  if (storages.size === 0 && earlier === undefined) {
    return { module, dataTextures: [], arrayLengths: [] };
  }
  // A copy, which is only kept if the flattening succeeds (a rewrite can stop halfway)
  const lowering = new StorageLowering(storages, earlier);
  session?.set(StorageLowering, lowering);
  return lowering.run(module);
}

class StorageLowering {
  readonly #storages: Set<wgsir.GlobalVarDecl>;
  readonly #textures: Map<wgsir.GlobalVarDecl, wgsir.GlobalVarDecl>;
  readonly #wordFns: Map<wgsir.GlobalVarDecl, wgsir.FnDecl>;
  readonly #texelFns: Map<wgsir.GlobalVarDecl, wgsir.FnDecl>;
  readonly #loadFns: Map<wgsir.GlobalVarDecl, Map<string, wgsir.FnDecl>>;
  readonly #lengths: Map<wgsir.GlobalVarDecl, ArrayLengthInfo>;
  /** Pointers into a buffer, and the `u32` word offsets that replace them */
  readonly #pointers: Map<
    object,
    { storage: wgsir.GlobalVarDecl; offset: wgsir.LetDecl; type: wgsir.TypeNode }
  >;

  /** Whether a node reaches one of the buffers, and so has to be rebuilt */
  readonly #affected: Map<object, boolean>;
  readonly #rebuilt: Map<object, unknown>;

  constructor(storages: ReadonlySet<wgsir.GlobalVarDecl>, earlier?: StorageLowering) {
    // A node that reaches a buffer did so in every module it was part of, so what earlier
    // modules found out about their nodes holds for this one
    this.#storages = new Set(earlier ? [...earlier.#storages, ...storages] : storages);
    this.#textures = new Map(earlier && earlier.#textures);
    this.#wordFns = new Map(earlier && earlier.#wordFns);
    this.#texelFns = new Map(earlier && earlier.#texelFns);
    this.#loadFns = new Map(
      earlier && [...earlier.#loadFns].map(([storage, fns]) => [storage, new Map(fns)]),
    );
    this.#lengths = new Map(earlier && earlier.#lengths);
    this.#pointers = new Map(earlier && earlier.#pointers);
    this.#affected = new Map(earlier && earlier.#affected);
    this.#rebuilt = new Map(earlier && earlier.#rebuilt);
  }

  run(module: wgsir.Module): LoweredStorage {
    const roots = this.#rewrite(module.roots) as readonly wgsir.GlobalDecl[];
    const template = module.template && (this.#rewrite(module.template) as wgsir.RawParts);
    return {
      module: { ...module, roots, template },
      dataTextures: [...this.#textures].map(([storage, texture]) => ({ storage, texture })),
      arrayLengths: [...this.#lengths.values()],
    };
  }

  #isAffected(node: Node): boolean {
    if (!Array.isArray(node)) return false;
    const known = this.#affected.get(node);
    if (known !== undefined) return known;
    // A cycle (a raw declaration names itself) doesn't make anything affected by itself
    this.#affected.set(node, false);
    const affected =
      this.#storages.has(node as unknown as wgsir.GlobalVarDecl) ||
      node.some((child) => this.#isAffected(child));
    this.#affected.set(node, affected);
    return affected;
  }

  #rewrite(node: Node): unknown {
    if (!Array.isArray(node) || !this.#isAffected(node)) return node;
    const done = this.#rebuilt.get(node);
    if (done !== undefined) return done;

    const special = this.#special(node as unknown as wgsir.Node);
    if (special !== undefined) {
      this.#rebuilt.set(node, special);
      return special;
    }

    // Registered before its children are, so that cycles end up pointing at the copy
    const copy: unknown[] = [];
    this.#rebuilt.set(node, copy);
    loweredFrom.set(copy, node);
    for (const child of node) copy.push(this.#rewrite(child));
    return copy;
  }

  /** Nodes that aren't rebuilt child by child. `undefined` for the rest. */
  #special(node: wgsir.Node): unknown {
    if (typeof node !== 'object') return undefined;
    switch (node[0]) {
      case wgsir.globalVarKind:
        if (this.#storages.has(node)) {
          // A load of the whole buffer
          return this.#load(this.#place(node as wgsir.Expr) as Place);
        }
        return undefined;
      case wgsir.memberKind:
      case wgsir.indexKind:
      case wgsir.derefKind:
      case wgsir.letKind:
      case wgsir.paramKind: {
        if (node[0] === wgsir.letKind && this.#pointerLet(node)) {
          return this.#pointers.get(node)?.offset;
        }
        const place = this.#place(node as wgsir.Expr);
        return place === undefined ? undefined : this.#load(place);
      }
      case wgsir.assignKind:
      case wgsir.incrementKind:
      case wgsir.decrementKind: {
        const target = node[0] === wgsir.assignKind ? node[2] : node[1];
        if (target !== undefined && this.#place(target) !== undefined) {
          return unsupported(
            'writing to storage buffers outside of map-style compute pipelines',
            'WebGL 2 shaders can only write their outputs',
          );
        }
        return undefined;
      }
      case wgsir.builtinCallKind:
        if (node[2] === 'arrayLength') {
          return this.#arrayLength(node);
        }
        return undefined;
      case wgsir.addressOfKind:
        if (this.#place(node[2]) === undefined) return undefined;
        return unsupported(
          'pointers to read-only storage buffers, other than in a let',
          'they are lowered to textures in WebGL',
        );
      case wgsir.rawExprKind:
      case wgsir.rawStmtKind:
      case wgsir.rawDeclKind:
        return unsupported(
          'read-only storage buffers used in raw WGSL code',
          'loads from them are rewritten into texture fetches, which raw code can not be',
        );
      case wgsir.fnKind:
        if (node[3].some((param) => this.#storagePointer(param[1]))) {
          return unsupported('pointers to read-only storage buffers as function parameters');
        }
        return undefined;
    }
    return undefined;
  }

  #storagePointer(type: wgsir.TypeNode): boolean {
    return typeof type === 'object' && type[0] === wgsir.ptrKind && type[1] === 'storage';
  }

  /** `let p = &buffer[i];` becomes `let p = <word offset of buffer[i]>;` */
  #pointerLet(decl: wgsir.LetDecl): boolean {
    if (this.#pointers.has(decl)) return true;
    if (!this.#storagePointer(decl[1])) return false;
    const init = decl[3];
    const target = init[0] === wgsir.addressOfKind ? init[2] : init;
    const place = this.#place(target);
    if (place === undefined) {
      return unsupported(
        'a pointer to a read-only storage buffer that is not a place in the buffer',
      );
    }
    const offset: wgsir.LetDecl = [wgsir.letKind, u32, decl[2], this.#wordOffset(place)];
    this.#pointers.set(decl, { storage: place.storage, offset, type: place.type });
    return true;
  }

  /** The place an access chain reads, if it's rooted at a buffer (or at a pointer into one) */
  #place(expr: wgsir.Expr): Place | undefined {
    switch (expr[0]) {
      case wgsir.globalVarKind:
        if (!this.#storages.has(expr)) return undefined;
        return { storage: expr, base: undefined, bytes: 0, dynamic: [], type: expr[1] };
      case wgsir.letKind: {
        if (!this.#pointerLet(expr)) return undefined;
        const pointer = this.#pointers.get(expr);
        if (pointer === undefined) return undefined;
        return {
          storage: pointer.storage,
          base: pointer.offset,
          bytes: 0,
          dynamic: [],
          type: pointer.type,
        };
      }
      case wgsir.derefKind:
        return this.#place(expr[2]);
      case wgsir.memberKind: {
        const inner = this.#place(expr[2]);
        const struct = inner && structOf(inner.type);
        if (inner === undefined || struct === undefined) return undefined;
        const { offset, type } = memberOffset(struct, expr[3]);
        return { ...inner, bytes: inner.bytes + offset, type };
      }
      case wgsir.indexKind: {
        const inner = this.#place(expr[2]);
        if (inner === undefined) return undefined;
        const container = inner.type;
        let elementStride: number;
        if (typeof container === 'object' && container[0] === wgsir.arrayKind) {
          elementStride = stride(container[1]);
        } else if (wgsir.isVectorType(container)) {
          elementStride = 4;
        } else if (wgsir.isMatrixType(container)) {
          elementStride = columnInfo(container).stride;
        } else {
          return undefined;
        }
        const index = this.#rewrite(expr[3]) as wgsir.Expr;
        if (index[0] === wgsir.literalKind && typeof index[2] === 'number') {
          return { ...inner, bytes: inner.bytes + index[2] * elementStride, type: expr[1] };
        }
        return { ...inner, dynamic: [...inner.dynamic, [index, elementStride]], type: expr[1] };
      }
    }
    return undefined;
  }

  #wordOffset(place: Place): wgsir.Expr {
    const terms: wgsir.Expr[] = [];
    if (place.base !== undefined) terms.push(place.base);
    if (place.bytes !== 0) terms.push(lit(place.bytes / 4));
    for (const [index, bytes] of place.dynamic) {
      terms.push(bytes === 4 ? asU32(index) : mul(asU32(index), lit(bytes / 4)));
    }
    return terms.length === 0 ? lit(0) : terms.reduce((sum, term) => add(sum, term));
  }

  #load(place: Place): wgsir.Expr {
    return [
      wgsir.callKind,
      place.type,
      this.#loadFn(place.storage, place.type),
      [this.#wordOffset(place)],
    ];
  }

  #arrayLength(call: wgsir.BuiltinCallNode): wgsir.Expr {
    const pointer = call[3][0] as wgsir.Expr;
    const place = this.#place(pointer[0] === wgsir.addressOfKind ? pointer[2] : pointer);
    if (place === undefined) {
      return [
        wgsir.builtinCallKind,
        call[1],
        'arrayLength',
        [this.#rewrite(pointer) as wgsir.Expr],
      ];
    }
    const array = place.type as wgsir.ArrayTypeNode;
    if (array[2] !== 0) {
      return lit(array[2]);
    }
    let info = this.#lengths.get(place.storage);
    if (info === undefined) {
      info = {
        storage: place.storage,
        uniform: [
          wgsir.globalVarKind,
          u32,
          `${place.storage[2] ?? 'buffer'}Length`,
          'uniform',
          undefined,
          undefined,
          [],
        ],
        offset: place.bytes,
        stride: stride(array[1]),
      };
      this.#lengths.set(place.storage, info);
    }
    return info.uniform;
  }

  // -------------------------------------------------------------------------------------------
  // Generated functions
  // -------------------------------------------------------------------------------------------

  #texture(storage: wgsir.GlobalVarDecl): wgsir.GlobalVarDecl {
    let texture = this.#textures.get(storage);
    if (texture === undefined) {
      texture = [
        wgsir.globalVarKind,
        [wgsir.texture2dKind, u32],
        storage[2],
        'handle',
        undefined,
        undefined,
        [[wgsir.attributeKind, DATA_TEXTURE_ATTRIBUTE, []]],
      ];
      this.#textures.set(storage, texture);
    }
    return texture;
  }

  /** `fn texel(t: u32) -> vec4u`, the t-th texel of the buffer's data texture */
  #texelFn(storage: wgsir.GlobalVarDecl): wgsir.FnDecl {
    let fn = this.#texelFns.get(storage);
    if (fn === undefined) {
      const t: wgsir.ParamDecl = [wgsir.paramKind, u32, 'texel', []];
      const toInt = (e: wgsir.Expr): wgsir.Expr => [wgsir.constructKind, wgsir.i32, [e]];
      const coords: wgsir.Expr = [
        wgsir.constructKind,
        [wgsir.vec2Kind, wgsir.i32],
        [
          toInt([wgsir.binaryKind, u32, '&', t, lit(DATA_TEXTURE_WIDTH - 1)]),
          toInt([wgsir.binaryKind, u32, '>>', t, lit(WIDTH_BITS)]),
        ],
      ];
      const load: wgsir.Expr = [
        wgsir.builtinCallKind,
        vec4u,
        'textureLoad',
        [this.#texture(storage), coords, [wgsir.literalKind, wgsir.i32, 0]],
      ];
      fn = [
        wgsir.fnKind,
        vec4u,
        `${storage[2] ?? 'buffer'}Texel`,
        [t],
        [wgsir.blockKind, [[wgsir.returnKind, load]]],
        [],
        [],
      ];
      this.#texelFns.set(storage, fn);
    }
    return fn;
  }

  /** `fn word(w: u32) -> u32`, the w-th 4-byte word of the buffer */
  #wordFn(storage: wgsir.GlobalVarDecl): wgsir.FnDecl {
    let fn = this.#wordFns.get(storage);
    if (fn === undefined) {
      const w: wgsir.ParamDecl = [wgsir.paramKind, u32, 'word', []];
      const texel: wgsir.LetDecl = [
        wgsir.letKind,
        vec4u,
        'texel',
        [wgsir.callKind, vec4u, this.#texelFn(storage), [[wgsir.binaryKind, u32, '>>', w, lit(2)]]],
      ];
      const component: wgsir.Expr = [
        wgsir.indexKind,
        u32,
        texel,
        [wgsir.binaryKind, u32, '&', w, lit(3)],
      ];
      fn = [
        wgsir.fnKind,
        u32,
        `${storage[2] ?? 'buffer'}Word`,
        [w],
        [wgsir.blockKind, [texel, [wgsir.returnKind, component]]],
        [],
        [],
      ];
      this.#wordFns.set(storage, fn);
    }
    return fn;
  }

  /** `fn load(w: u32) -> T`, the value of type T that starts at word w of the buffer */
  #loadFn(storage: wgsir.GlobalVarDecl, type: wgsir.TypeNode): wgsir.FnDecl {
    let byType = this.#loadFns.get(storage);
    if (byType === undefined) {
      byType = new Map();
      this.#loadFns.set(storage, byType);
    }
    const key = typeKey(type);
    let fn = byType.get(key);
    if (fn === undefined) {
      const w: wgsir.ParamDecl = [wgsir.paramKind, u32, 'offset', []];
      const at = (words: number): wgsir.Expr => (words === 0 ? w : add(w, lit(words)));
      let body: wgsir.Stmt[];
      if (typeof type === 'object' && type[0] === wgsir.arrayKind) {
        body = this.#arrayLoad(storage, type, w);
      } else {
        body = [[wgsir.returnKind, this.#value(storage, type, at)]];
      }
      fn = [
        wgsir.fnKind,
        type,
        `${storage[2] ?? 'buffer'}Load`,
        [w],
        [wgsir.blockKind, body],
        [],
        [],
      ];
      byType.set(key, fn);
    }
    return fn;
  }

  /** A whole array, element by element in a loop (they can be large) */
  #arrayLoad(
    storage: wgsir.GlobalVarDecl,
    type: wgsir.ArrayTypeNode,
    w: wgsir.ParamDecl,
  ): wgsir.Stmt[] {
    if (type[2] === 0) {
      return unsupported('loading a whole runtime-sized array', 'WGSL does not allow it either');
    }
    const element = type[1];
    const result: wgsir.VarDecl = [wgsir.varKind, type, 'result', undefined];
    const i: wgsir.VarDecl = [wgsir.varKind, u32, 'i', lit(0)];
    const elementLoad: wgsir.Expr = [
      wgsir.callKind,
      element,
      this.#loadFn(storage, element),
      [add(w, stride(element) === 4 ? i : mul(i, lit(stride(element) / 4)))],
    ];
    return [
      result,
      [
        wgsir.forKind,
        i,
        [wgsir.binaryKind, wgsir.bool, '<', i, lit(type[2])],
        [wgsir.incrementKind, i],
        [
          wgsir.blockKind,
          [[wgsir.assignKind, '=', [wgsir.indexKind, element, result, i], elementLoad]],
        ],
      ],
      [wgsir.returnKind, result],
    ];
  }

  /** The expression that puts together a value of the type from the words at `at(0)` onwards */
  #value(
    storage: wgsir.GlobalVarDecl,
    type: wgsir.TypeNode,
    at: (words: number) => wgsir.Expr,
  ): wgsir.Expr {
    const word = (words: number): wgsir.Expr => [
      wgsir.callKind,
      u32,
      this.#wordFn(storage),
      [at(words)],
    ];
    const fromBits = (bits: wgsir.Expr, to: wgsir.TypeNode): wgsir.Expr => {
      const scalar = wgsir.getScalarBasis(to);
      return scalar === u32 ? bits : [wgsir.builtinCallKind, to, 'bitcast', [bits]];
    };
    const scalar = wgsir.getScalarBasis(type);
    if (scalar === wgsir.f16 || scalar === wgsir.bool) {
      return unsupported('f16 and bool values in read-only storage buffers');
    }

    if (type === wgsir.f32 || type === wgsir.i32 || type === u32) {
      return fromBits(word(0), type);
    }
    if (wgsir.isVectorType(type)) {
      const size = type[0] - wgsir.vec2Kind + 2;
      if (size === 2) {
        const bits: wgsir.Expr = [wgsir.constructKind, [wgsir.vec2Kind, u32], [word(0), word(1)]];
        return fromBits(bits, type);
      }
      // vec3 and vec4 are 16-byte aligned, so they're the first components of one texel
      const texel: wgsir.Expr = [
        wgsir.callKind,
        vec4u,
        this.#texelFn(storage),
        [[wgsir.binaryKind, u32, '>>', at(0), lit(2)]],
      ];
      const bits: wgsir.Expr =
        size === 4 ? texel : [wgsir.swizzleKind, [wgsir.vec3Kind, u32], texel, 'xyz'];
      return fromBits(bits, type);
    }
    if (wgsir.isMatrixType(type)) {
      const { columns, column, stride: columnStride } = columnInfo(type);
      return [
        wgsir.constructKind,
        type,
        Array.from({ length: columns }, (_, c) =>
          this.#value(storage, column, (words) => at(words + (c * columnStride) / 4)),
        ),
      ];
    }
    const struct = structOf(type);
    if (struct !== undefined) {
      return [
        wgsir.constructKind,
        type,
        struct[2].map(([name, memberType]) => {
          const { offset } = memberOffset(struct, name);
          return this.#loadOrValue(storage, memberType, (words) => at(words + offset / 4));
        }),
      ];
    }
    return unsupported(`loading a ${typeKey(type)} from a read-only storage buffer`);
  }

  /** Arrays (inside structs) are loaded by their own function, everything else inline */
  #loadOrValue(
    storage: wgsir.GlobalVarDecl,
    type: wgsir.TypeNode,
    at: (words: number) => wgsir.Expr,
  ): wgsir.Expr {
    if (typeof type === 'object' && type[0] === wgsir.arrayKind) {
      return [wgsir.callKind, type, this.#loadFn(storage, type), [at(0)]];
    }
    return this.#value(storage, type, at);
  }
}

const structIds = new WeakMap<object, number>();
let nextStructId = 0;

/** Tells types apart structurally, and structs by identity */
function typeKey(type: wgsir.TypeNode): string {
  if (typeof type === 'number') return String(type);
  if (type[0] === wgsir.structKind) {
    let id = structIds.get(type);
    if (id === undefined) {
      id = nextStructId++;
      structIds.set(type, id);
    }
    return `struct#${id}`;
  }
  return `[${type.map((part) => (Array.isArray(part) ? typeKey(part as wgsir.TypeNode) : String(part))).join(',')}]`;
}
