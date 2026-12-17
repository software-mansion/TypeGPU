import * as ir from './index.ts';

/**
 * One input or output of an entry point. WGSL spreads them over parameters, struct members and
 * the return type. Targets that lower stages (GLSL `in`/`out`, CPU harnesses) read this instead.
 */
export interface EntryIo {
  readonly type: ir.TypeNode;
  /** The `@builtin` or `@location` attribute, with whatever comes along (`@interpolate`, ...) */
  readonly attributes: readonly ir.AttributeNode[];
  /** The parameter the input arrives through, `undefined` for outputs */
  readonly param: ir.ParamDecl | undefined;
  /** The struct member that holds the value, `undefined` when it's the whole value */
  readonly member: string | undefined;
}

export interface EntryPoint {
  readonly stage: ir.StageAttributeNode;
  readonly inputs: readonly EntryIo[];
  readonly outputs: readonly EntryIo[];
}

function isIoAttribute(attribute: ir.AttributeNode) {
  const kind = ir.kindOf(attribute);
  return kind === ir.builtinKind || kind === ir.locationKind;
}

function collect(
  type: ir.TypeNode,
  attributes: readonly ir.AttributeNode[],
  param: ir.ParamDecl | undefined,
  out: EntryIo[],
) {
  if (attributes.some(isIoAttribute)) {
    out.push({ type, attributes, param, member: undefined });
    return;
  }
  if (typeof type === 'object' && type[0] === ir.structKind) {
    for (const [member, memberType, memberAttributes] of type[2]) {
      out.push({ type: memberType, attributes: memberAttributes, param, member });
    }
  }
}

const cache = new WeakMap<ir.FnDecl, EntryPoint | undefined>();

/** The stage, inputs and outputs of an entry function, or `undefined` for other functions. */
export function entryPointOf(fn: ir.FnDecl): EntryPoint | undefined {
  if (cache.has(fn)) {
    return cache.get(fn);
  }
  const stage = fn[5].find(ir.isStageAttribute);
  let entry: EntryPoint | undefined;
  if (stage !== undefined) {
    const inputs: EntryIo[] = [];
    const outputs: EntryIo[] = [];
    for (const param of fn[3]) {
      collect(param[1], param[3], param, inputs);
    }
    if (fn[1] !== ir.voidType) {
      collect(fn[1], fn[6], undefined, outputs);
    }
    entry = { stage, inputs, outputs };
  }
  cache.set(fn, entry);
  return entry;
}
