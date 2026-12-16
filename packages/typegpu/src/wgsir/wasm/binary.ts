// A Code fragment is a sequence of instructions in execution order. Expressions
// leave one scalar on the operand stack. Statements leave the stack unchanged.
export type Code = number[];
export function required<T>(value: T | undefined): T {
  if (value === undefined)
    throw new Error('Missing operand or layout information in Wasm lowering');
  return value;
}

export const I32 = 0x7f;
export const F32 = 0x7d;
export const F64 = 0x7c;

export function u(n: number): Code {
  const bytes = [];
  do {
    const low = n & 127;
    n >>>= 7;
    bytes.push(n ? low | 128 : low);
  } while (n);
  return bytes;
}

export function i(n: number): Code {
  const bytes = [0x41];
  for (;;) {
    const low = n & 127;
    n >>= 7;
    // The highest payload bit is the sign bit of the last byte.
    if (n === (low & 64 ? -1 : 0)) return [...bytes, low];
    bytes.push(low | 128);
  }
}

export function f(n: number): Code {
  const view = new DataView(new ArrayBuffer(4));
  view.setFloat32(0, n, true);
  return [0x43, ...new Uint8Array(view.buffer)];
}

export const get = (index: number): Code => [0x20, ...u(index)];
export const set = (index: number): Code => [0x21, ...u(index)];
export const choose = (cond: Code, yes: Code, no: Code): Code => [...yes, ...no, ...cond, 0x1b];
export const mem = (opcode: number, offset = 0, alignment = 2): Code => [
  opcode,
  alignment,
  ...u(offset),
];

function sized(bytes: Code): Code {
  return [...u(bytes.length), ...bytes];
}

function list(items: Code[]): Code {
  return [...u(items.length), ...items.flat()];
}

function name(str: string): Code {
  return sized([...new TextEncoder().encode(str)]);
}

export interface Body {
  params: number[];
  results: number[];
  locals: number[];
  code: Code;
}

function body(fn: Body, imports: number): Code {
  const groups: Code[] = [];
  for (let j = 0; j < fn.locals.length; ) {
    const type = required(fn.locals[j]);
    let count = 1;
    while (fn.locals[j + count] === type) count++;
    groups.push([...u(count), type]);
    j += count;
  }
  // Internal calls use -(index + 1) until we know how many imports precede
  // the defined functions. All other immediates have already been encoded.
  const bytes = list(groups);
  for (const byte of fn.code) {
    if (byte < 0) bytes.push(...u(imports - byte - 1));
    else bytes.push(byte);
  }
  bytes.push(0x0b);
  return sized(bytes);
}

export interface Import {
  module: string;
  field: string;
  params: number[];
  results: number[];
}

export function encode(
  imports: Import[],
  functions: Body[],
  exports: Map<string, number>,
  stackBase: number,
  stackSize: number,
  start?: number,
): Uint8Array<ArrayBuffer> {
  const types: Code[] = [];
  const indices = new Map<string, number>();
  function signature({ params, results }: Pick<Body, 'params' | 'results'>): Code {
    const type = [0x60, ...sized(params), ...sized(results)];
    const key = type.join();
    let index = indices.get(key);
    if (index === undefined) {
      index = types.push(type) - 1;
      indices.set(key, index);
    }
    return u(index);
  }
  const ns = imports.length;
  const external = imports.map((fn) => [
    ...name(fn.module),
    ...name(fn.field),
    0,
    ...signature(fn),
  ]);
  const defined = functions.map(signature);
  const exposed = [...exports].map(([key, index]) => [...name(key), 0, ...u(ns + index)]);
  exposed.push([...name('memory'), 2, 0], [...name('__stack'), 3, 0]);
  const pages = Math.ceil((stackBase + stackSize) / 65536);
  if (pages > 65536) throw new Error('Wasm memory exceeds 4 GiB');
  const section = (id: number, bytes: Code) => [id, ...sized(bytes)];
  return new Uint8Array([
    0,
    0x61,
    0x73,
    0x6d,
    1,
    0,
    0,
    0,
    ...section(1, list(types)),
    ...section(2, list(external)),
    ...section(3, list(defined)),
    ...section(5, [1, 0, ...u(pages)]),
    ...section(6, [1, I32, 1, ...i(stackBase), 0x0b]),
    ...section(7, list(exposed)),
    ...(start === undefined ? [] : section(8, u(ns + start))),
    ...section(10, list(functions.map((fn) => body(fn, ns)))),
  ]);
}
