import type { Boundary } from '../cpuBoundary.ts';
import type { WasmValue } from '../flattenWasm.ts';
import * as ir from '../index.ts';
import { required } from './binary.ts';
import { type Layout, slots } from './layout.ts';

function checkLength(value: ArrayLike<unknown>, n: number) {
  if (value.length !== n) throw new TypeError(`Expected ${n} components, got ${value.length}`);
}

// Specialize the wrapper once per export. In particular, do not build a flat
// argument array or walk the layout at call time. Wasm itself returns a fresh
// array for multiple results and a single number for one (even a one-field struct).
export function wrap(
  target: WebAssembly.ExportValue,
  stack: WebAssembly.Global,
  params: Layout[],
  result: Layout,
  boundary?: Boundary,
): (...args: WasmValue[]) => WasmValue | undefined {
  const setup: string[] = [];
  function unpack(info: Layout, expr: string): string[] {
    const arg = `a${setup.length}`;
    setup.push(`const ${arg} = $required(${expr});`);
    if (info.scalar) return [info.scalar === ir.bool ? `+!!${arg}` : arg];
    if (info.fields) {
      return info.fields.flatMap((m) => unpack(m.layout, `${arg}[${JSON.stringify(m.name)}]`));
    }
    const n = required(info.count);
    const type = info.type;
    if (ir.isVectorType(type) || ir.isMatrixType(type)) {
      const custom = boundary?.read?.(type, arg);
      if (custom) {
        if (custom.length !== slots(info).length) throw new Error('Invalid boundary lane count');
        return type[1] === ir.bool ? custom.map((x) => `+!!(${x})`) : custom;
      }
    }
    if (ir.isMatrixType(type)) {
      // The low-level API also accepts a sequence of column vectors.
      const rows = required(info.element?.count);
      const flat = `flat${setup.length}`;
      setup.push(`const ${flat} = typeof ${arg}[0] === 'number';
        $check(${arg}, ${flat} ? ${n * rows} : ${n});`);
      for (let j = 0; j < n; j++) setup.push(`if (!${flat}) $check(${arg}[${j}], ${rows});`);
      return Array.from(
        { length: n * rows },
        (_, j) => `(${flat} ? ${arg}[${j}] : ${arg}[${Math.floor(j / rows)}][${j % rows}])`,
      );
    }
    setup.push(`$check(${arg}, ${n});`);
    return Array.from({ length: n }, (_, j) =>
      unpack(required(info.element), `${arg}[${j}]`),
    ).flat();
  }

  const outputs = slots(result);
  let index = 0;
  function lane() {
    const value = outputs.length === 1 ? 'r' : `r[${index}]`;
    const { type } = required(outputs[index++]);
    return type === ir.bool ? `!!${value}` : type === ir.u32 ? `(${value} >>> 0)` : value;
  }
  function pack(info: Layout): string {
    if (info.type === ir.voidType) return 'undefined';
    if (info.scalar) return lane();
    if (info.fields) {
      return `{${info.fields.map((m) => `[${JSON.stringify(m.name)}]: ${pack(m.layout)}`).join(', ')}}`;
    }
    if (ir.isVectorType(info.type) || ir.isMatrixType(info.type)) {
      const lanes = slots(info).map(lane);
      const built = boundary?.build?.(info.type, lanes);
      if (built !== undefined) return built;
      // A top-level multi-value result is already a fresh flat array.
      if (info === result && outputs.every((s) => s.type !== ir.bool && s.type !== ir.u32))
        return 'r';
      return `[${lanes.join(', ')}]`;
    }
    return `[${Array.from({ length: required(info.count) }, () => pack(required(info.element))).join(', ')}]`;
  }

  const args = params.map((_, j) => `p${j}`);
  const inputs = params.flatMap((p, j) => unpack(p, required(args[j])));
  // Traps skip Wasm epilogues. Restore the shadow stack on the exceptional path.
  // oxlint-disable-next-line typescript-eslint/no-implied-eval -- trusted compiler hooks
  return new Function(
    '$call',
    '$stack',
    '$host',
    '$check',
    '$required',
    `
    return (${args.join(', ')}) => {
      ${setup.join('\n')}
      const base = $stack.value;
      try {
        const r = $call(${inputs.join(', ')});
        return ${pack(result)};
      } catch (error) {
        $stack.value = base;
        throw error;
      }
    };`,
  )(target, stack, boundary?.host, checkLength, required);
}
