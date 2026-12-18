import { DEV } from '../../shared/env.ts';
import { isPtr, isWgslArray, isWgslStruct } from '../../data/wgslTypes.ts';
import { builtins, validateIdentifier } from '../../nameUtils.ts';
import { getName } from '../../shared/meta.ts';
import {
  enableKind,
  requiresKind,
  diagnosticKind,
  isRoot,
  useKind,
  type Node,
  type RawParts,
  type UseNode,
  type DiagnosticSeverity,
  type DirectiveNode,
  type Language,
} from '../../wgsir/index.ts';
import { tokenize, type Token } from '../../wgsir/tokenize.ts';
import { readHeader } from '../function/extractArgs.ts';
import type { ExternalMap } from './externals.ts';

export interface RawShell {
  argTypes: readonly unknown[];
  returnType: unknown;
}

/** Lookup is deferred so a module declaration can shadow an earlier use, even a getter. */
export interface RawReference {
  externals: ExternalMap;
  path: string[];
  /** Original source, including trivia between namespace components. */
  text: string;
  ends: number[];
  shadowed?: ReadonlySet<string>;
}
// A bare token marks a free name in an inline fragment. Its final part
// index is known only after the preceding external references are bound.
export type Parts = (string | RawReference | Token)[];

export const rawSnippet = Symbol('rawSnippet');
// The generator and the header reader recognize declarations without
// importing their implementation (which itself needs the template reader).
export abstract class RawDeclaration {
  abstract $uses(dependencyMap: ExternalMap): this;
}
type RawToken = Token & { scope?: ExternalMap | undefined };
type Inline = { [rawSnippet]?: () => { source: string; externals: ExternalMap } };

const enumAttributes = ['builtin', 'interpolate', 'diagnostic'];

/** Reading a raw fragment must not invoke an external getter. */
function externalValue(map: ExternalMap, key: string): unknown {
  return Object.getOwnPropertyDescriptor(map, key)?.value;
}

export function checkAlias(map: ExternalMap, key: string, value: unknown) {
  if (Object.hasOwn(map, key) && map[key] !== value) {
    throw new Error(
      `Key '${key}' appears in externals despite already being used for argument/return type.${DEV ? ' Please rename this external.' : ''}`,
    );
  }
}

function startsPath(token: Token, previous: Token | undefined) {
  return token.kind === 'ident' && previous?.text !== '.' && previous?.text !== '@';
}

function unclosedComment(): never {
  throw new SyntaxError('Raw code ends inside a block comment');
}

/** A snippet can supply a parameter list, or even the opening brace. Its own
 * externals retain their scope. Ordinary body snippets stay opaque references. */
function functionTokens(code: string, externals: ExternalMap) {
  const tokens: RawToken[] = [];
  let source = '';
  let inHeader = true;
  // A block comment may start and end in different parameter snippets.
  let inComment = false;
  const expanding = new Set<Inline>();
  function append(text: string, scope?: ExternalMap) {
    let pos = 0;
    for (const token of tokenize(text, () => {
      if (!inHeader) unclosedComment();
      inComment = true;
    })) {
      if (inComment && text.startsWith('*/', token.start)) {
        inComment = false;
        pos = token.end + 1;
        continue;
      }
      if (!inComment && token.text === '{') inHeader = false;
      if (inHeader && startsPath(token, tokens.at(-1))) {
        const value = externalValue(scope ?? externals, token.text) as Inline | undefined;
        const snippet = value?.[rawSnippet]?.();
        if (snippet && value) {
          if (expanding.has(value)) throw new Error('Recursive raw header snippet');
          expanding.add(value);
          if (!inComment) source += text.slice(pos, token.start);
          append(snippet.source, snippet.externals);
          expanding.delete(value);
          pos = token.end;
          continue;
        }
      }
      if (inComment || token.start < pos) continue;
      const offset = source.length - pos;
      tokens.push(
        offset || scope
          ? { ...token, start: token.start + offset, end: token.end + offset, scope }
          : token,
      );
    }
    if (!inComment) source += text.slice(pos);
  }
  append(code);
  return { tokens, source };
}

function aliases(
  header: ReturnType<typeof readHeader>,
  shell: RawShell,
  explicit: ExternalMap,
  auto: ExternalMap,
) {
  function bind(type: RawToken[], schema: unknown) {
    let i = 0;
    while (type[i + 1]?.text === '<') {
      if (isWgslArray(schema) && type[i]?.text === 'array') {
        schema = schema.elementType;
        i += 2;
      } else if (isPtr(schema) && type[i]?.text === 'ptr') {
        schema = schema.inner;
        i += 4;
      } else return;
    }
    const token = type[i];
    if (token?.kind !== 'ident' || type[i + 1]?.text === '.' || !isWgslStruct(schema)) return;
    const name = token.text;
    // Only the struct's own name refers to it, no other spelling is inferred (main c11cef31e)
    if (name !== getName(schema)) return;
    if (name in auto && auto[name] !== schema) {
      throw new Error(`Key '${name}' refers to different structs in the same signature.`);
    }
    checkAlias(token.scope ?? explicit, name, schema);
    auto[name] = schema;
  }
  header.args.forEach((arg, i) => bind(arg.type, shell.argTypes[i]));
  if (header.ret) bind(header.ret.type, shell.returnType);
}

/** Only move complete, leading WGSL directives. Templates can also contain arbitrary text. */
function directiveEnd(tokens: Token[], i: number, out: DirectiveNode[]): number {
  const kind = tokens[i++]?.text;
  function name() {
    const text = tokens[i++]?.text;
    return text && validateIdentifier(text).success ? text : undefined;
  }
  const nodes: DirectiveNode[] = [];
  function take(s: string) {
    if (tokens[i]?.text !== s) return false;
    i++;
    return true;
  }
  if (kind === 'diagnostic') {
    if (!take('(')) return 0;
    const severity = tokens[i++]?.text as DiagnosticSeverity;
    if (!['error', 'warning', 'info', 'off'].includes(severity) || !take(',')) return 0;
    let rule = name();
    if (!rule) return 0;
    if (take('.')) {
      const suffix = name();
      if (!suffix) return 0;
      rule += '.' + suffix;
    }
    nodes.push([diagnosticKind, severity, rule]);
    take(',');
    if (!take(')')) return 0;
  } else if (kind === 'enable' || kind === 'requires') {
    do {
      const feature = name();
      if (!feature) return 0;
      nodes.push([kind === 'enable' ? enableKind : requiresKind, feature]);
    } while (take(',') && tokens[i]?.text !== ';');
  } else return 0;
  if (!take(';')) return 0;
  for (const node of nodes) out.push(node);
  return i;
}

/** Only a function with a written parameter list needs header expansion and aliases. */
export function rawSource(
  code: string,
  externals: ExternalMap,
  shell?: RawShell,
  language: Language = 'wgsl',
) {
  return rawFragment(
    code,
    externals,
    language,
    false,
    shell && {
      shell,
      expand: functionTokens,
      read: readSignature,
    },
  );
}

function readSignature(
  shell: RawShell,
  externals: ExternalMap,
  tokens: RawToken[],
  i: number,
  automatic: ExternalMap,
  reference: (list: RawToken[], index: number, compact: boolean) => RawReference | undefined,
) {
  const signature = readHeader(tokens, i);
  const declarations: Token[] = [];
  signature.args = signature.args.filter(({ identifier, type }) => {
    const value = externalValue((identifier as RawToken).scope ?? externals, identifier.text);
    if (type.length || !(value instanceof RawDeclaration)) return true;
    declarations.push(identifier);
    return false;
  });

  aliases(signature, shell, externals, automatic);
  function compact(list: RawToken[]): Parts {
    if (list[0]?.text === '@' && enumAttributes.includes(list[1]?.text ?? '')) {
      return list.map((t) => t.text);
    }
    const parts: Parts = [];
    for (let j = 0; j < list.length; j++) {
      const t = list[j] as RawToken;
      const ref = startsPath(t, list[j - 1]) && reference(list, j, true);
      parts.push(ref || t.text);
      if (ref) j += 2 * (ref.path.length - 1);
    }
    return parts;
  }

  function field(arg: { attributes: Token[][]; type: Token[] }) {
    return { attributes: arg.attributes.map(compact), type: compact(arg.type) };
  }
  const prefix = compact(tokens.slice(i, signature.begin).concat(declarations));
  const args = signature.args.map((a) => ({ identifier: a.identifier.text, ...field(a) }));
  const ret = signature.ret && field(signature.ret);

  // Only ordinary functions bind a written signature. Delay lookup until the
  // caller can resolve header and body references under the same probe.
  function bind(partsOf: (parts: Parts) => RawParts) {
    const dependencies: UseNode[] = [];
    function headerParts(parts: Parts, discard = false) {
      const result: (string | Node)[] = [];
      for (const part of partsOf(parts)) {
        if (typeof part === 'object' && part[0] === useKind) dependencies.push(part);
        // Split nested type closers after inserting snippets. Shift expressions
        // are not part of the shell's type grammar.
        else if (part === '>>' && !discard) result.push('>', '>');
        else if (!discard) result.push(part);
        else if (typeof part === 'object' && isRoot(part)) dependencies.push([useKind, part]);
      }
      return result;
    }

    function bindField(arg: ReturnType<typeof field>) {
      for (const attr of arg.attributes) headerParts(attr, true);
      return headerParts(arg.type);
    }

    headerParts(prefix, true);
    return {
      dependencies,
      args: args.map((arg) => ({ identifier: arg.identifier, type: bindField(arg) })),
      ret: ret && bindField(ret),
    };
  }
  return { end: signature.end, prefix, args, ret, bind };
}

export function rawFragment(
  code: string,
  externals: ExternalMap,
  language: Language = 'wgsl',
  inline = false,
  reader?: { shell: RawShell; expand: typeof functionTokens; read: typeof readSignature },
) {
  const invalid = Object.keys(externals).find((key) => key.includes('.'));
  if (invalid) throw new Error(`External key '${invalid}' contains invalid character '.'`);
  let trailingLineComment = false;
  const { tokens, source }: { tokens: RawToken[]; source: string } = reader
    ? reader.expand(code, externals)
    : {
        tokens: [
          ...tokenize(code, unclosedComment, () => {
            trailingLineComment = true;
          }),
        ],
        source: code,
      };
  const declared = new Set<string>();
  const used = new Set<string>();
  const directives: DirectiveNode[] = [];
  let directiveComments = '';
  let start = 0;
  let i = 0;
  if (language === 'wgsl') {
    let end;
    while ((end = directiveEnd(tokens, i, directives))) {
      while (i < end) {
        const token = tokens[i++] as Token;
        const gap = source.slice(start, token.start);
        if (gap.includes('/')) directiveComments += gap;
        start = token.end;
      }
    }
  }

  const automatic: ExternalMap = Object.create(null);
  function reference(list: RawToken[], index: number, compact: boolean): RawReference | undefined {
    const first = list[index] as RawToken;
    const name = first.text;
    const map =
      first.scope && Object.hasOwn(first.scope, name)
        ? first.scope
        : name in automatic
          ? automatic
          : (first.scope ?? externals);
    if (
      !Object.hasOwn(map, name) ||
      (list[index + 1]?.text === '<' && builtins.has(name) && map === automatic)
    )
      return;
    const path: string[] = [];
    const ends: number[] = [];
    let length = 0;
    do {
      const field = list[index] as Token;
      length = compact
        ? length + (path.length ? 1 : 0) + field.text.length
        : field.end - first.start;
      path.push(field.text);
      ends.push(length);
      index += 2;
    } while (list[index - 1]?.text === '.' && list[index]?.kind === 'ident');
    return {
      externals: map,
      path,
      ends,
      text: compact ? path.join('.') : source.slice(first.start, first.start + length),
    };
  }

  const header = reader?.read(reader.shell, externals, tokens, i, automatic, reference);
  if (header) {
    i = header.end;
    start = (tokens[i] as Token).start;
  }

  const parts: Parts = [];
  const scopes: Set<string>[] = [];
  let shadowed: Set<string> | undefined;
  let params = new Set(header?.args.map((a) => a.identifier));
  const locals = new Set(params);
  let local: string | undefined;
  let declaration = '';
  let forLoop = false;
  let parens = 0;
  for (; i < tokens.length; i++) {
    const token = tokens[i] as RawToken;
    const word = token.text;
    const prev = tokens[i - 1];
    const next = tokens[i + 1]?.text;
    if (language === 'glsl' && !scopes.length) {
      // GLSL puts the type before a declarator. Exclude parameters and array sizes.
      if (word === '(' || word === '[') parens++;
      if (word === ')' || word === ']') parens--;
      if (
        !parens &&
        token.kind === 'ident' &&
        prev?.kind === 'ident' &&
        /^[(;=,[{]$/.test(next ?? '')
      ) {
        declared.add(word);
        continue;
      }
    }
    if (word === '{') {
      shadowed = undefined;
      // A for initializer and its body leave scope together. The initializer
      // already pushed the scope, so a loop needs only one pop.
      if (!forLoop) scopes.push(params);
      params = new Set();
      if (declaration === 'fn') declaration = '';
      forLoop = false;
    } else if (word === '}') {
      shadowed = undefined;
      scopes.pop();
      declaration = '';
    } else if (word === ';' && local) {
      shadowed = undefined;
      scopes.at(-1)?.add(local);
      local = undefined;
    } else if (prev?.text === '@' && enumAttributes.includes(word) && next === '(') {
      // The arguments of these attributes are enumerants, not expressions.
      while (i < tokens.length && tokens[i]?.text !== ')') i++;
    } else if (startsPath(token, prev)) {
      if (word === 'for') {
        scopes.push(new Set());
        forLoop = true;
      } else if (
        language === 'wgsl' &&
        ['var', 'let', 'const', 'override', 'struct', 'alias', 'fn'].includes(word)
      ) {
        if (word === 'var' && next === '<') {
          while (i < tokens.length && tokens[i]?.text !== '>') i++;
        }
        const name = tokens[++i]?.text;
        if (!name) break;
        if (!scopes.length) declared.add(name);
        else {
          locals.add(name);
          local = name; // the initializer can still read the outer binding
        }
        declaration = word;
      } else if ((declaration === 'struct' || declaration === 'fn') && next === ':') {
        if (declaration === 'fn') {
          params.add(word);
          locals.add(word);
        }
      } else if (scopes.some((scope) => scope.has(word))) {
        if (next === '(' && word in automatic) {
          throw new Error(`A parameter or local '${word}' shadows the struct constructor.`);
        }
      } else {
        const ref = reference(tokens, i, false);
        if (!ref) {
          used.add(word);
          if (!inline || (next === '<' && builtins.has(word))) continue;
        }
        if (token.start > start) parts.push(source.slice(start, token.start));
        // A pasted snippet sees the bindings at this occurrence, including
        // the outer binding in the initializer of a shadowing declaration.
        if (ref) {
          if (locals.size) {
            if (!shadowed) {
              shadowed = new Set();
              for (const scope of scopes) for (const name of scope) shadowed.add(name);
            }
            ref.shadowed = shadowed;
          }
          i += 2 * (ref.path.length - 1);
        }
        const part = ref ?? token;
        parts.push(part);
        start = token.start + part.text.length;
      }
    }
  }
  if (start < source.length) parts.push(source.slice(start));
  if (declared.size) {
    for (const [j, part] of parts.entries()) {
      if (typeof part !== 'string' && 'path' in part && declared.has(part.path[0] as string))
        parts[j] = part.text;
    }
  }
  return {
    language,
    trailingLineComment,
    header,
    parts,
    directives,
    directiveComments,
    declared,
    locals,
    used,
    automatic,
    inline,
  };
}
