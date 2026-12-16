import { stringifyType } from '../../wgsir/flattenWgsl.ts';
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
export function typeParts(type: wgsir.TypeNode): (string | wgsir.Node)[] {
  if (typeof type === 'object') {
    switch (type[0]) {
      case wgsir.structKind:
        return [type];
      case wgsir.arrayKind: {
        const parts: (string | wgsir.Node)[] = ['array<'];
        pushParts(parts, ...typeParts(type[1]), type[2] === 0 ? '>' : `,${type[2]}>`);
        return parts;
      }
      case wgsir.ptrKind: {
        const parts: (string | wgsir.Node)[] = [`ptr<${type[1]},`];
        pushParts(parts, ...typeParts(type[2]), type[1] === 'storage' ? `,${type[3]}>` : '>');
        return parts;
      }
    }
  }
  return [stringifyType(type).replace(/\s/g, '')];
}

/**
 * Checks that a type written in a raw WGSL header matches the type in the function's shell.
 * Structs (and other types passed in as externals) are compared by node identity, everything
 * else by spelling.
 *
 * @param wgslType The type in the header, whitespace already stripped, or `undefined` if the
 *   header doesn't specify it.
 * @returns The type to put in the header.
 */
export function checkAndReturnType(
  marked: MarkedCode,
  name: string,
  wgslType: string | undefined,
  jsType: wgsir.TypeNode,
): (string | wgsir.Node)[] {
  const jsText = stringifyType(jsType).replace(/\s/g, '');

  if (wgslType === undefined) {
    return typeParts(jsType);
  }

  const jsStructs: wgsir.TypeNode[] = [];
  collectStructs(jsType, jsStructs);

  const wgslStructs: wgsir.TypeNode[] = [];
  const wgslText = wgslType.replace(markerRegex, (_, idx: string) => {
    const node = marked.nodes[Number(idx)] as wgsir.Node;
    if (wgsir.isType(node)) {
      collectStructs(node, wgslStructs);
      return stringifyType(node).replace(/\s/g, '');
    }
    return nameHintOf(node);
  });

  if (
    wgslText !== jsText ||
    jsStructs.length !== wgslStructs.length ||
    jsStructs.some((struct, i) => struct !== wgslStructs[i])
  ) {
    throw new Error(
      `Type mismatch between TGPU shell and WGSL code string: ${name}, JS type "${jsText}", WGSL type "${wgslText}".`,
    );
  }

  return unmark(marked, wgslType);
}

/**
 * Whether the identifier appears in the text of the code (not counting externals, which have
 * already been replaced by nodes).
 */
export function isArgUsedInBody(argName: string, marked: MarkedCode): boolean {
  return new RegExp(`\\b${argName}\\b`).test(marked.text);
}
