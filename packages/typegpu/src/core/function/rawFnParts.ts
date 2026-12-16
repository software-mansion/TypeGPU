import type { ResolutionCtx } from '../../types.ts';
import * as wgsir from '../../wgsir/index.ts';
import { rawTokens } from '../../wgsir/rawTokens.ts';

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

export function markParts(parts: Iterable<string | wgsir.Node>): MarkedCode {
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

/** Only inline snippets share their caller's source. Declarations remain opaque references. */
function* inlineParts(parts: wgsir.RawParts): Generator<string | wgsir.Node> {
  for (const part of parts) {
    if (typeof part === 'object' && part[0] === wgsir.rawExprKind) {
      yield* inlineParts(part[2]);
    } else if (typeof part === 'object' && part[0] === wgsir.rawStmtKind) {
      yield* inlineParts(part[1]);
    } else {
      yield part;
    }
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
 * @param spelled Collects the structs that the header spells out by name, by name.
 * @returns The type to put in the header.
 */
export function checkAndReturnType(
  ctx: ResolutionCtx,
  marked: MarkedCode,
  name: string,
  wgslType: string | undefined,
  jsType: wgsir.TypeNode,
  spelled: Map<string, wgsir.Node>,
): (string | wgsir.Node)[] {
  const jsParts = typeParts(ctx, jsType);
  if (wgslType === undefined || (jsParts.length === 1 && jsParts[0] === wgslType)) return jsParts;

  // Normalize both sides into text interleaved with struct references. In particular,
  // array<T, N> and an external containing the whole array type compare the same way.
  const source = markParts(inlineParts(unmark(marked, wgslType)));
  const actual: (string | wgsir.Node)[] = [];
  for (const [word, index] of rawTokens(source.text)) {
    if (index !== undefined) {
      const part = source.nodes[Number(index)] as wgsir.Node;
      if (wgsir.isType(part)) {
        pushParts(actual, ...typeParts(ctx, part));
      } else {
        pushParts(
          actual,
          typeof part === 'object' && part[0] === wgsir.literalKind
            ? ctx.describe(part)
            : nameHintOf(part),
        );
      }
      continue;
    }

    // Only a literal name at the shell's struct position can stand for that struct.
    // In array<array,2> the first 'array' is part of the prefix.
    const expected = jsParts[actual.length];
    if (
      typeof expected === 'object' &&
      expected[0] === wgsir.structKind &&
      actual.at(-1) === jsParts[actual.length - 1] &&
      (word === expected[1] || spelled.get(word) === expected)
    ) {
      if (spelled.has(word) && spelled.get(word) !== expected) {
        throw new Error('Two different structs in the WGSL signature are named ' + word + '.');
      }
      spelled.set(word, expected);
      actual.push(expected);
    } else {
      pushParts(actual, word);
    }
  }

  if (actual.length !== jsParts.length || actual.some((part, i) => part !== jsParts[i])) {
    const describe = (part: string | wgsir.Node) =>
      typeof part === 'string' ? part : compactType(ctx, part as wgsir.TypeNode);
    throw new Error(
      `Type mismatch between TGPU shell and WGSL code string: ${name}, JS type "${jsParts.map(describe).join('')}", WGSL type "${actual.map(describe).join('')}".`,
    );
  }
  return jsParts;
}

/**
 * Replaces the names of structs spelled out in a header (see `checkAndReturnType`) in the text
 * parts of the body by the structs, so that the header and the body (e.g. a constructor call)
 * keep referring to the same struct when the flattener renames it.
 */
export function bindSpelledNames(
  parts: wgsir.RawParts,
  spelled: ReadonlyMap<string, wgsir.Node>,
  params: readonly { identifier: string }[],
): wgsir.RawParts {
  if (!spelled.size) return parts;
  // Snippets are pasted into the caller's lexical scope. A comment or a
  // constructor call can span any number of snippet and external boundaries.
  const marked = markParts(inlineParts(parts));
  const tokens = [...rawTokens(marked.text)];
  const result: (string | wgsir.Node)[] = [];
  let lastEnd = 0;
  for (const [i, match] of tokens.entries()) {
    const struct = spelled.get(match[0]);
    if (!struct) continue;
    // A bare value can shadow the struct. Only bind constructors, annotations,
    // array element types and the store type in ptr<address_space, T, ...>.
    const prev = tokens[i - 1]?.[0];
    const next = tokens[i + 1]?.[0];
    if (prev === '.' || next === '<') continue;
    const call = next === '(';
    const type =
      prev === ':' ||
      (prev === '<' && tokens[i - 2]?.[0] === 'array') ||
      (prev === ',' && tokens[i - 4]?.[0] === 'ptr' && tokens[i - 3]?.[0] === '<');
    if (!call && !type) continue;
    if (call && params.some((param) => param.identifier === match[0])) {
      throw new Error(`The parameter '${match[0]}' shadows the struct constructor.`);
    }
    pushParts(result, ...unmark(marked, marked.text.slice(lastEnd, match.index)), struct);
    lastEnd = match.index + match[0].length;
  }
  if (!lastEnd) return parts;
  pushParts(result, ...unmark(marked, marked.text.slice(lastEnd)));
  return result;
}

/**
 * Whether the identifier appears in the code, including the text of raw code inserted into it
 * (e.g. a `rawCodeSnippet` external, whose text used to be pasted in before this check).
 */
export function isArgUsedInBody(argName: string, marked: MarkedCode): boolean {
  const pattern = new RegExp(`\\b${argName}\\b`);
  return pattern.test(marked.text) || rawTextMatches(marked.nodes, pattern);
}

/**
 * Whether `pattern` matches a text part of raw code, or of raw code nested in it (snippets
 * using other snippets). Declarations are only referenced by the code, their text isn't part of
 * it.
 */
export function rawTextMatches(
  parts: wgsir.RawParts,
  pattern: RegExp,
  visited = new Set<object>(),
): boolean {
  for (const part of parts) {
    if (typeof part === 'string') {
      if (pattern.test(part)) {
        return true;
      }
    } else if (typeof part === 'object' && !visited.has(part)) {
      visited.add(part);
      const nested =
        part[0] === wgsir.rawExprKind
          ? part[2]
          : part[0] === wgsir.rawStmtKind
            ? part[1]
            : undefined;
      if (nested !== undefined && rawTextMatches(nested, pattern, visited)) {
        return true;
      }
    }
  }
  return false;
}
