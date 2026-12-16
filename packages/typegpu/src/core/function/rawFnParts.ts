import type { BaseData } from '../../data/wgslTypes.ts';
import { builtins } from '../../nameUtils.ts';
import type { ResolutionCtx } from '../../types.ts';
import * as wgsir from '../../wgsir/index.ts';
import { rawHeader, rawTokens } from '../../wgsir/rawTokens.ts';
import { collectDeclarations } from '../resolve/moduleRoots.ts';

type Parts = (string | wgsir.Node)[];

// Unlike a raw function, a declare has no self reference and prints no name inline.
function anonymous(node: wgsir.Node): node is wgsir.RawDecl {
  return typeof node === 'object' && node[0] === wgsir.rawDeclKind && !node[3].includes(node);
}

/**
 * Inline snippets contribute text to the same lexical scope as the caller.
 * Only real holes have an entry at their offset. No user text (even a NUL
 * inside a comment) can be mistaken for an external.
 */
export function rawSource(target: Parts, parts: wgsir.RawParts, keys: ReadonlyMap<number, string>) {
  const deps = new Set<wgsir.GlobalDecl>();
  let text = '';
  const holes = new Map<number, wgsir.Node>();
  const names = new Map<number, string>();
  function append(input: wgsir.RawParts) {
    for (const [i, part] of input.entries()) {
      if (typeof part === 'string') {
        text += part;
      } else if (typeof part === 'object' && part[0] === wgsir.rawExprKind) {
        append(part[2]);
      } else if (typeof part === 'object' && part[0] === wgsir.rawStmtKind) {
        append(part[1]);
      } else {
        // Only dependencies in the expanded text count. A snippet's result
        // type is metadata and by itself contributes no declaration.
        collectDeclarations(part, (decl) => deps.add(decl));
        if (anonymous(part)) continue;
        const name = input === parts ? keys.get(i) : undefined;
        if (name) names.set(text.length, name);
        holes.set(text.length, part);
        text += '\0';
      }
    }
  }
  append(parts);
  // The declaration order includes externals in the discarded header prefix,
  // attributes and comments.
  for (const dep of deps) pushParts(target, [wgsir.useKind, dep]);
  return { text, holes, names, deps };
}

type Source = ReturnType<typeof rawSource>;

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
export function pushParts(target: Parts, ...parts: readonly (string | wgsir.Node)[]): void {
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
function typeParts(ctx: ResolutionCtx, type: wgsir.TypeNode): Parts {
  if (typeof type === 'object') {
    switch (type[0]) {
      case wgsir.structKind:
        return [type];
      case wgsir.arrayKind: {
        const parts: Parts = ['array<'];
        pushParts(parts, ...typeParts(ctx, type[1]), type[2] === 0 ? '>' : `,${type[2]}>`);
        return parts;
      }
      case wgsir.ptrKind: {
        const parts: Parts = [`ptr<${type[1]},`];
        pushParts(parts, ...typeParts(ctx, type[2]), type[1] === 'storage' ? `,${type[3]}>` : '>');
        return parts;
      }
    }
  }
  return [compactType(ctx, type)];
}

/** Compare compact spelling, keeping each struct as a reference until flattening. */
function checkType(
  ctx: ResolutionCtx,
  source: Source,
  name: string,
  tokens: RegExpExecArray[],
  jsType: wgsir.TypeNode,
  spelled: Map<string, wgsir.StructTypeNode>,
): Parts {
  const jsParts = typeParts(ctx, jsType);
  if (!tokens.length) return jsParts;

  const actual: Parts = [];
  for (const token of tokens) {
    const word = token[0];
    const part = source.holes.get(token.index);
    if (part !== undefined) {
      if (wgsir.isType(part)) {
        const key = source.names.get(token.index);
        if (key && typeof part === 'object' && part[0] === wgsir.structKind) spelled.set(key, part);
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

/** Copy source ranges including holes inside comments, which the lexer skips. */
export function copyRange(parts: Parts, source: Source, start = 0, end = source.text.length) {
  const text = source.text.slice(start, end);
  let pos = 0;
  for (let i = text.indexOf('\0'); i >= 0; i = text.indexOf('\0', i + 1)) {
    const node = source.holes.get(start + i);
    if (node !== undefined) {
      pushParts(parts, text.slice(pos, i), node);
      pos = i + 1;
    }
  }
  pushParts(parts, text.slice(pos));
}

export function appendRawFunction(
  parts: Parts,
  ctx: ResolutionCtx,
  source: Source,
  argTypes: readonly BaseData[],
  returnType: BaseData | undefined,
  automatic: ReadonlySet<string>,
) {
  const tokens = rawTokens(source.text);
  const { args, type, body } = rawHeader(tokens);
  if (body === undefined) throw new Error('Invalid wgsl code!');
  if (args.length !== argTypes.length) {
    throw new Error(
      `WGSL implementation has ${args.length} arguments, while the shell has ${argTypes.length} arguments.`,
    );
  }

  const spelled = new Map<string, wgsir.StructTypeNode>();
  const params = new Set<string>();
  pushParts(parts, '(');
  for (const [i, arg] of args.entries()) {
    if (i) pushParts(parts, ', ');
    let name = '';
    for (const token of arg.identifier) {
      const part = source.holes.get(token.index);
      name += part === undefined ? token[0] : (source.names.get(token.index) ?? nameHintOf(part));
      pushParts(parts, part ?? token[0]);
    }
    params.add(name);
    pushParts(
      parts,
      ': ',
      ...checkType(
        ctx,
        source,
        `parameter ${name}`,
        arg.type,
        ctx.resolve(argTypes[i]).value as wgsir.TypeNode,
        spelled,
      ),
    );
  }
  pushParts(parts, ')');
  if (returnType !== undefined) {
    pushParts(
      parts,
      ' -> ',
      ...checkType(
        ctx,
        source,
        'return type',
        type,
        ctx.resolve(returnType).value as wgsir.TypeNode,
        spelled,
      ),
    );
  }
  pushParts(parts, ' ');

  if (!spelled.size) return copyRange(parts, source, body);

  // A snippet can bring its own callable into scope via a declaration.
  // Its literal references still belong to that declaration, even if a
  // parameter type in the caller uses the same alias.
  const declared = new Set<string>();
  for (const dep of source.deps) {
    if (!anonymous(dep)) continue;
    const text = dep[3].map((part) => (typeof part === 'string' ? part : '\0')).join('');
    let previous = '';
    for (const [word] of rawTokens(text)) {
      if (previous === 'fn' || previous === 'struct' || previous === 'alias') declared.add(word);
      previous = word;
    }
  }

  // The iterator is already past the opening brace. Look one token ahead
  // for calls, and back as far as the 'ptr' in ptr<function,T>.
  let start = body;
  const prev: string[] = [];
  const locals = new Set<string>();
  let current = tokens.next();
  while (!current.done) {
    const token = current.value;
    current = tokens.next();
    const next = current.value?.[0];
    const key = source.names.get(token.index);
    const word = key ?? token[0];
    const struct = spelled.get(word);
    if (!key && (prev[0] === 'let' || prev[0] === 'var' || prev[0] === 'const')) {
      // A local like Pair_1 may already occupy the name chosen for Pair.
      locals.add(word.replace(/_\d+$/, ''));
    }
    if (struct && (key || !declared.has(word))) {
      const memberOrTemplate = prev[0] === '.' || (next === '<' && builtins.has(word));
      const call = next === '(';
      const annotation =
        prev[0] === ':' ||
        (prev[0] === '<' && prev[1] === 'array') ||
        (prev[0] === ',' && prev[2] === '<' && prev[3] === 'ptr');
      if (!memberOrTemplate && call && params.has(word)) {
        throw new Error(`The parameter '${word}' shadows the struct constructor.`);
      }
      // Automatic externals substitute directly like explicit ones, except
      // in fields, template heads and names that would collide with locals.
      const restore =
        key &&
        automatic.has(key) &&
        (memberOrTemplate || (!call && !annotation && struct[1] && locals.has(struct[1])));
      const bind = !key && !memberOrTemplate && (call || annotation);
      if (restore || bind) {
        copyRange(parts, source, start, token.index);
        pushParts(parts, restore ? word : struct);
        start = token.index + token[0].length;
      }
    }
    prev.unshift(word);
    if (prev.length > 4) prev.pop();
  }
  copyRange(parts, source, start);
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
