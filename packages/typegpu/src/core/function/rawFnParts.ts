import type { ResolutionCtx } from '../../types.ts';
import * as wgsir from '../../wgsir/index.ts';

/**
 * Raw WGSL functions are parsed as text (see `extractArgs`), but after their externals are
 * replaced, they're text interleaved with IR nodes. Each node is put back into the text as a
 * marker made of private-use characters, which the parser treats like any other identifier
 * character, and markers are turned back into nodes when the pieces are reassembled.
 */
const MARKER_START = '';
const MARKER_END = '';
const markerRegex = /(\d+)/g;

export interface MarkedCode {
  readonly text: string;
  readonly nodes: readonly wgsir.Node[];
}

export function markParts(parts: wgsir.RawParts): MarkedCode {
  const nodes: wgsir.Node[] = [];
  let text = '';
  for (const part of parts) {
    if (typeof part === 'string') {
      text += part;
    } else {
      text += `${MARKER_START}${nodes.length}${MARKER_END}`;
      nodes.push(part);
    }
  }
  return { text, nodes };
}

/**
 * Turns (a piece of) marked text back into raw parts.
 */
export function unmark(marked: MarkedCode, text: string): (string | wgsir.Node)[] {
  const parts: (string | wgsir.Node)[] = [];
  let lastEnd = 0;
  for (const match of text.matchAll(markerRegex)) {
    if (match.index > lastEnd) {
      parts.push(text.slice(lastEnd, match.index));
    }
    parts.push(marked.nodes[Number(match[1])] as wgsir.Node);
    lastEnd = match.index + match[0].length;
  }
  if (lastEnd < text.length) {
    parts.push(text.slice(lastEnd));
  }
  return parts;
}

/**
 * A readable version of (a piece of) marked text, for error messages.
 */
export function describeMarked(ctx: ResolutionCtx, marked: MarkedCode, text: string): string {
  return text.replace(markerRegex, (_, idx: string) => {
    const node = marked.nodes[Number(idx)] as wgsir.Node;
    return wgsir.isType(node) ? compactType(ctx, node) : nameHintOf(node);
  });
}

/**
 * A type spelled without whitespace, the way raw function headers have always been printed.
 * The spelling goes through the context (see `ResolutionCtx.describe`), so it's only bundled
 * together with resolution.
 */
function compactType(ctx: ResolutionCtx, type: wgsir.TypeNode): string {
  return ctx.describe(type).replace(/\s/g, '');
}

/**
 * Appends `parts` to `target`, merging adjacent pieces of text.
 */
export function pushParts(
  target: (string | wgsir.Node)[],
  ...parts: readonly (string | wgsir.Node)[]
): void {
  for (const part of parts) {
    if (part === '') {
      continue;
    }
    const last = target[target.length - 1];
    if (typeof part === 'string' && typeof last === 'string') {
      target[target.length - 1] = last + part;
    } else {
      target.push(part);
    }
  }
}

function collectStructs(type: wgsir.TypeNode, out: wgsir.TypeNode[]): void {
  if (typeof type !== 'object') {
    return;
  }
  switch (type[0]) {
    case wgsir.structKind:
      out.push(type);
      return;
    case wgsir.arrayKind:
      collectStructs(type[1], out);
      return;
    case wgsir.ptrKind:
      collectStructs(type[2], out);
      return;
  }
}

function nameHintOf(node: wgsir.Node): string {
  if (typeof node === 'object' && node[0] >= wgsir.TAG_DECL && typeof node[2] === 'string') {
    return node[2];
  }
  return '<unknown>';
}

/**
 * A type as spelled in a raw function's header: without whitespace (that's how the header has
 * always been printed), with structs left as nodes so that the flattener names them.
 */
export function typeParts(ctx: ResolutionCtx, type: wgsir.TypeNode): (string | wgsir.Node)[] {
  if (typeof type === 'object') {
    switch (type[0]) {
      case wgsir.structKind:
        return [type];
      case wgsir.arrayKind: {
        const parts: (string | wgsir.Node)[] = ['array<'];
        pushParts(parts, ...typeParts(ctx, type[1]), type[2] === 0 ? '>' : `,${type[2]}>`);
        return parts;
      }
      case wgsir.ptrKind: {
        const parts: (string | wgsir.Node)[] = [`ptr<${type[1]},`];
        pushParts(parts, ...typeParts(ctx, type[2]), type[1] === 'storage' ? `,${type[3]}>` : '>');
        return parts;
      }
    }
  }
  return [compactType(ctx, type)];
}

/**
 * Checks that a type written in a raw WGSL header matches the type in the function's shell.
 * Types are compared by spelling. Structs (and other types) passed in as externals have to be
 * the same nodes as the structs at the same place in the shell's type, while structs spelled out
 * by name only have to match the name.
 *
 * @param wgslType The type in the header, whitespace already stripped, or `undefined` if the
 *   header doesn't specify it.
 * @returns The type to put in the header.
 */
export function checkAndReturnType(
  ctx: ResolutionCtx,
  marked: MarkedCode,
  name: string,
  wgslType: string | undefined,
  jsType: wgsir.TypeNode,
): (string | wgsir.Node)[] {
  const jsParts = typeParts(ctx, jsType);
  if (wgslType === undefined) {
    return jsParts;
  }

  // Where each struct of the shell's type starts in its spelling
  let jsText = '';
  const jsStructsAt = new Map<number, wgsir.Node>();
  for (const part of jsParts) {
    if (typeof part === 'string') {
      jsText += part;
    } else {
      jsStructsAt.set(jsText.length, part);
      jsText += compactType(ctx, part as wgsir.TypeNode);
    }
  }

  const wgslParts = unmark(marked, wgslType);
  let wgslText = '';
  let sameStructs = true;
  let externalStructCount = 0;
  for (const part of wgslParts) {
    if (typeof part === 'string') {
      wgslText += part;
    } else if (wgsir.isType(part)) {
      const start = wgslText.length;
      wgslText += compactType(ctx, part);
      const externalStructs: wgsir.TypeNode[] = [];
      collectStructs(part, externalStructs);
      externalStructCount += externalStructs.length;
      const shellStructs = [...jsStructsAt]
        .filter(([at]) => at >= start && at < wgslText.length)
        .map(([, struct]) => struct);
      if (
        shellStructs.length !== externalStructs.length ||
        shellStructs.some((struct, i) => struct !== externalStructs[i])
      ) {
        sameStructs = false;
      }
    } else {
      wgslText += nameHintOf(part);
    }
  }

  if (wgslText !== jsText || !sameStructs) {
    throw new Error(
      `Type mismatch between TGPU shell and WGSL code string: ${name}, JS type "${jsText}", WGSL type "${wgslText}".`,
    );
  }

  // Structs spelled out by name are only text in the header, the shell's type references them
  return externalStructCount === jsStructsAt.size ? wgslParts : jsParts;
}

/**
 * Whether the identifier appears in the text of the code (not counting externals, which have
 * already been replaced by nodes).
 */
export function isArgUsedInBody(argName: string, marked: MarkedCode): boolean {
  return new RegExp(`\\b${argName}\\b`).test(marked.text);
}
