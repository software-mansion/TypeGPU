import * as ir from '../index.ts';

export type Scalar = ir.ScalarTypeNode | typeof ir.abstractInt | typeof ir.abstractFloat;

// Fail while flattening if a malformed node would emit an undefined lane.
export function at<T>(values: readonly T[], i = 0): T {
  const x = values[i];
  if (x === undefined) throw new Error(`Missing component ${i} in JS lowering`);
  return x;
}

interface Field {
  name: string;
  type: Layout;
  start: number;
  offset: number;
}

// A value is a sequence of scalars. Only its representation in a buffer has padding.
// Keep both sizes so indexing doesn't have to enumerate a whole storage array.
export interface Layout {
  width: number;
  size: number;
  align: number;
  scalar?: Scalar;
  fields?: Field[];
  element?: Layout;
  count?: number;
  stride?: number;
}

function roundUp(n: number, align: number) {
  return Math.ceil(n / align) * align;
}

function sequence(element: Layout, count: number, vector = false): Layout {
  const stride = roundUp(element.size, element.align);
  return {
    element,
    count,
    stride,
    align: vector ? element.align * (count === 3 ? 4 : count) : element.align,
    size: stride * count,
    width: element.width * count,
  };
}

export function layout(type: ir.TypeNode): Layout {
  if (type === ir.voidType) return { width: 0, size: 0, align: 1 };
  if (ir.isScalarType(type) || type === ir.abstractInt || type === ir.abstractFloat) {
    const size = type === ir.f16 ? 2 : 4;
    return { scalar: type, width: 1, size, align: size };
  }
  if (ir.isVectorType(type)) {
    return sequence(layout(type[1] ?? ir.abstractFloat), type[0] - ir.vec2Kind + 2, true);
  }
  if (ir.isMatrixType(type)) {
    const index = type[0] - ir.mat2x2Kind;
    const column = sequence(layout(type[1] ?? ir.abstractFloat), (index % 3) + 2, true);
    return sequence(column, Math.floor(index / 3) + 2);
  }
  if (typeof type === 'object') {
    switch (type[0]) {
      case ir.intrinsicTypeKind:
      case ir.atomicKind:
        return layout(type[1]);
      case ir.arrayKind:
        return sequence(layout(type[1]), type[2]);
      case ir.structKind: {
        let align = 1;
        let size = 0;
        let width = 0;
        const fields: Field[] = [];
        for (const [name, member, attributes] of type[2]) {
          const field = layout(member);
          let alignment = field.align;
          let bytes = field.size;
          for (const attr of attributes) {
            if (typeof attr === 'number') continue;
            if (attr[0] === ir.alignKind) alignment = attr[1];
            if (attr[0] === ir.sizeKind) bytes = attr[1];
          }
          size = roundUp(size, alignment);
          fields.push({ name, type: field, start: width, offset: size });
          align = Math.max(align, alignment);
          size += bytes;
          width += field.width;
        }
        return { fields, align, size: roundUp(size, align), width };
      }
      case ir.arrayExprKind:
        throw new Error('Resolve override-sized arrays before flattening to JS');
      case ir.externalNameKind:
        throw new Error(`Unresolved external type ${type[1]}`);
      case ir.ptrKind:
        throw new Error('A pointer cannot be copied as a JS value');
      case ir.bufferKind:
        throw new Error('Untyped buffer views are not available on the CPU');
    }
  }
  throw new Error('Textures and samplers are not available on the CPU');
}

export function lanes(type: Layout): Scalar[] {
  if (type.scalar) return [type.scalar];
  if (type.fields) return type.fields.flatMap((f) => lanes(f.type));
  if (!type.element) return [];
  if (!type.count) throw new Error('Cannot copy a runtime-sized array by value');
  return Array(type.count).fill(lanes(type.element)).flat();
}

// A place is a compiler-side description of an address. Only the buffer or
// array offset is dynamic. Small indexed locals use a conditional per lane.
export type Place =
  | { kind: 'local'; values: string[] }
  | { kind: 'array' | 'buffer'; name: string; offset: string }
  | { kind: 'choice'; index: string; choices: Place[] };

export function project(base: Place, start: number, offset: number, width: number): Place {
  switch (base.kind) {
    case 'local':
      return { kind: 'local', values: base.values.slice(start, start + width) };
    case 'choice':
      return { ...base, choices: base.choices.map((p) => project(p, start, offset, width)) };
    default: {
      const by = base.kind === 'buffer' ? offset : start;
      return by ? { ...base, offset: `(${base.offset} + ${by})` } : base;
    }
  }
}

export function index(base: Place, type: Layout, i: string | number): Place {
  if (!type.element || !type.stride || type.count === undefined)
    throw new Error('Expected an indexable value');
  const width = type.element.width;
  if (typeof i === 'number') return project(base, i * width, i * type.stride, width);
  if (base.kind === 'array' || base.kind === 'buffer') {
    const stride = base.kind === 'buffer' ? type.stride : width;
    return { ...base, offset: `(${base.offset} + ${i} * ${stride})` };
  }
  return {
    kind: 'choice',
    index: i,
    choices: Array.from({ length: type.count }, (_, n) => index(base, type, n)),
  };
}

export function format(scalar: Scalar) {
  switch (scalar) {
    case ir.f16:
      return 'Float16';
    case ir.f32:
      return 'Float32';
    case ir.i32:
      return 'Int32';
    case ir.u32:
      return 'Uint32';
    default:
      throw new Error('Buffer members must be host-shareable');
  }
}

// Build the read or write of one scalar. The arguments of a store have
// already been evaluated, even when multiple lanes alias the same variable.
function access(place: Place, scalar: Scalar, value?: string): string {
  if (place.kind === 'choice') {
    return place.choices
      .map((p) => access(p, scalar, value))
      .reduceRight((rest, expr, i) => `(${place.index} === ${i} ? ${expr} : ${rest})`);
  }
  if (place.kind === 'buffer') {
    const method = value === undefined ? 'get' : 'set';
    const arg = value === undefined ? '' : `, ${value}`;
    return `${place.name}.${method}${format(scalar)}(${place.offset}${arg}, true)`;
  }
  const name = place.kind === 'local' ? at(place.values) : `${place.name}[${place.offset}]`;
  return value === undefined ? name : `(${name} = ${value})`;
}

export function accessLanes(place: Place, type: Layout, values?: string[]): string[] {
  if (type.scalar) return [access(place, type.scalar, values?.[0])];
  if (type.fields) {
    return type.fields.flatMap((f) =>
      accessLanes(
        project(place, f.start, f.offset, f.type.width),
        f.type,
        values?.slice(f.start, f.start + f.type.width),
      ),
    );
  }
  const element = type.element;
  if (!type.count || !element) throw new Error('Cannot copy a runtime-sized array by value');
  const width = element.width;
  return Array.from({ length: type.count }, (_, i) =>
    accessLanes(index(place, type, i), element, values?.slice(i * width, (i + 1) * width)),
  ).flat();
}

/**
 * How vectors and matrices cross the boundary of exported functions. Both hooks return JS
 * source, and may return `undefined` to fall back to arrays of lanes (flat, column-major,
 * no padding). Emitted code can refer to the factory's `$host` argument.
 */
export interface Boundary {
  /** Expressions reading each lane of a vector or matrix argument. */
  read?(type: ir.VectorTypeNode | ir.MatrixTypeNode, arg: string): string[] | undefined;
  /** An expression building a vector or matrix return value out of its lanes. */
  build?(type: ir.VectorTypeNode | ir.MatrixTypeNode, lanes: string[]): string | undefined;
}

// The JS boundary uses flat column-major matrices, arrays of elements and
// objects with the original field names. Computed keys also work for __proto__.
export function unpack(type: ir.TypeNode, arg: string, boundary?: Boundary): string[] {
  if (typeof type === 'object') {
    switch (type[0]) {
      case ir.intrinsicTypeKind:
        return unpack(type[1], arg, boundary);
      case ir.structKind:
        return type[2].flatMap(([name, t]) =>
          unpack(t, `${arg}[${JSON.stringify(name)}]`, boundary),
        );
      case ir.arrayKind:
        return Array.from({ length: type[2] }, (_, i) =>
          unpack(type[1], `${arg}[${i}]`, boundary),
        ).flat();
    }
  }
  if (ir.isScalarType(type) || typeof type === 'number') return [arg];
  const custom = (ir.isVectorType(type) || ir.isMatrixType(type)) && boundary?.read?.(type, arg);
  if (custom) return custom;
  return Array.from({ length: layout(type).width }, (_, i) => `${arg}[${i}]`);
}

export function pack(
  type: ir.TypeNode,
  values: string[],
  typed: boolean,
  boundary?: Boundary,
): string {
  if (typeof type === 'object') {
    switch (type[0]) {
      case ir.intrinsicTypeKind:
        return pack(type[1], values, typed, boundary);
      case ir.structKind: {
        const fields = type[2].map(
          ([name, t]) => `[${JSON.stringify(name)}]: ${pack(t, values, typed, boundary)}`,
        );
        return `{${fields.join(', ')}}`;
      }
      case ir.arrayKind:
        return `[${Array.from({ length: type[2] }, () => pack(type[1], values, typed, boundary)).join(', ')}]`;
    }
  }
  if (typeof type === 'number') return at(values.splice(0, 1));
  const own = values.splice(0, layout(type).width);
  const custom = (ir.isVectorType(type) || ir.isMatrixType(type)) && boundary?.build?.(type, own);
  if (custom) return custom;
  const array = `[${own.join(', ')}]`;
  const basis = ir.getScalarBasis(type);
  return typed && basis && basis !== ir.bool ? `new ${format(basis)}Array(${array})` : array;
}
