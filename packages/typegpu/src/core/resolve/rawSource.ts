import { isPtr, isWgslArray, isWgslStruct } from '../../data/wgslTypes.ts';
import { builtins, validateIdentifier } from '../../nameUtils.ts';
import { getName } from '../../shared/meta.ts';
import {
  enableKind,
  requiresKind,
  diagnosticKind,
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
export type Parts = (string | RawReference)[];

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
export function externalValue(map: ExternalMap, key: string): unknown {
  return Object.getOwnPropertyDescriptor(map, key)?.value;
}

export function checkAlias(map: ExternalMap, key: string, value: unknown) {
  if (Object.hasOwn(map, key) && map[key] !== value) {
    throw new Error(
      `Key '${key}' appears in externals despite already being used for argument/return type. Please rename this external.`,
    );
  }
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
      if (
        inHeader &&
        token.kind === 'ident' &&
        tokens.at(-1)?.text !== '.' &&
        tokens.at(-1)?.text !== '@'
      ) {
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

function aliases(header: ReturnType<typeof readHeader>, shell: RawShell, explicit: ExternalMap) {
  const auto: ExternalMap = Object.create(null);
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
  return auto;
}

/** Only move complete, leading WGSL directives. Templates can also contain arbitrary text. */
function directiveEnd(tokens: Token[], i: number, out: DirectiveNode[]): number {
  const kind = tokens[i++]?.text;
  const name = () => validateIdentifier(tokens[i++]?.text ?? '').success;
  const nodes: DirectiveNode[] = [];
  function take(s: string) {
    if (tokens[i]?.text !== s) return false;
    i++;
    return true;
  }
  if (kind === 'diagnostic') {
    if (!take('(')) return 0;
    const severity = tokens[i++]?.text as DiagnosticSeverity;
    if (!['error', 'warning', 'info', 'off'].includes(severity) || !take(',') || !name()) return 0;
    let rule = tokens[i - 1]?.text as string;
    if (take('.')) {
      if (!name()) return 0;
      rule += '.' + tokens[i - 1]?.text;
    }
    nodes.push([diagnosticKind, severity, rule]);
    take(',');
    if (!take(')')) return 0;
  } else if (kind === 'enable' || kind === 'requires') {
    do {
      if (!name()) return 0;
      nodes.push([kind === 'enable' ? enableKind : requiresKind, tokens[i - 1]?.text as string]);
    } while (take(',') && tokens[i]?.text !== ';');
  } else return 0;
  if (!take(';')) return 0;
  for (const node of nodes) out.push(node);
  return i;
}

export function rawSource(
  code: string,
  externals: ExternalMap,
  shell?: RawShell,
  language: Language = 'wgsl',
  inline = false,
) {
  const invalid = Object.keys(externals).find((key) => key.includes('.'));
  if (invalid) throw new Error(`External key '${invalid}' contains invalid character '.'`);
  let trailingLineComment = false;
  const { tokens, source }: { tokens: RawToken[]; source: string } = shell
    ? functionTokens(code, externals)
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
  // Inline snippets may acquire automatic type bindings from a caller. Keep the
  // free token positions relative to their text part, independent of hole lengths.
  const free: { part: number; offset: number; name: string }[] = [];
  const directives: DirectiveNode[] = [];
  const comments: string[] = [];
  let start = 0;
  let i = 0;
  if (language === 'wgsl') {
    let end;
    while ((end = directiveEnd(tokens, i, directives))) {
      while (i < end) {
        const token = tokens[i++] as Token;
        const gap = source.slice(start, token.start);
        if (gap.includes('/')) comments.push(gap);
        start = token.end;
      }
    }
  }

  const signature = shell && readHeader(tokens, i);
  const dependencies: Token[] = [];
  if (signature) {
    signature.args = signature.args.filter(({ identifier, type }) => {
      const value = externalValue((identifier as RawToken).scope ?? externals, identifier.text);
      if (type.length || !(value instanceof RawDeclaration)) return true;
      dependencies.push(identifier);
      return false;
    });
  }
  const automatic: ExternalMap =
    signature && shell ? aliases(signature, shell, externals) : Object.create(null);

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
    const path = [name];
    const ends = [name.length];
    let last = first;
    while (list[index + 1]?.text === '.' && list[index + 2]?.kind === 'ident') {
      index += 2;
      last = list[index] as RawToken;
      path.push(last.text);
      ends.push(compact ? last.text.length + 1 + (ends.at(-1) as number) : last.end - first.start);
    }
    return {
      externals: map,
      path,
      ends,
      text: compact ? path.join('.') : source.slice(first.start, last.end),
    };
  }

  function compact(list: RawToken[]): Parts {
    if (list[0]?.text === '@' && enumAttributes.includes(list[1]?.text ?? '')) {
      return list.map((t) => t.text);
    }
    const parts: Parts = [];
    for (let j = 0; j < list.length; j++) {
      const t = list[j] as RawToken;
      const prev = list[j - 1]?.text;
      const ref = t.kind === 'ident' && prev !== '.' && prev !== '@' && reference(list, j, true);
      parts.push(ref || t.text);
      if (ref) j += 2 * (ref.path.length - 1);
    }
    return parts;
  }

  const header = signature && {
    prefix: compact(tokens.slice(i, signature.begin).concat(dependencies)),
    args: signature.args.map((a) => ({
      identifier: a.identifier.text,
      attributes: a.attributes.map(compact),
      type: compact(a.type),
    })),
    ret: signature.ret && {
      attributes: signature.ret.attributes.map(compact),
      type: compact(signature.ret.type),
    },
  };
  if (signature) {
    i = signature.end;
    start = (tokens[i] as Token).start;
  }

  const parts: Parts = [];
  const scopes: Set<string>[] = [];
  let shadowed: Set<string> | undefined;
  let params = new Set(header?.args.map((a) => a.identifier));
  const locals = new Set(params);
  let local: string | undefined;
  let struct = false;
  let parameterList = false;
  let forLoop = false;
  let parens = 0;
  const loops = new Set<number>();
  for (; i < tokens.length; i++) {
    const token = tokens[i] as RawToken;
    const word = token.text;
    const prev = tokens[i - 1]?.text;
    const next = tokens[i + 1]?.text;
    if (language === 'glsl' && !scopes.length) {
      // GLSL puts the type before a declarator. Exclude parameters and array sizes.
      if (word === '(' || word === '[') parens++;
      if (word === ')' || word === ']') parens--;
      if (
        !parens &&
        token.kind === 'ident' &&
        tokens[i - 1]?.kind === 'ident' &&
        /^[(;=,[{]$/.test(next ?? '')
      ) {
        declared.add(word);
        continue;
      }
    }
    if (word === '{') {
      shadowed = undefined;
      scopes.push(params);
      params = new Set();
      parameterList = false;
      if (forLoop) loops.add(scopes.length);
      forLoop = false;
    } else if (word === '}') {
      shadowed = undefined;
      if (loops.delete(scopes.length)) scopes.pop();
      scopes.pop();
      struct = false;
    } else if (word === ';' && local) {
      shadowed = undefined;
      scopes.at(-1)?.add(local);
      local = undefined;
    } else if (prev === '@' && enumAttributes.includes(word) && next === '(') {
      // The arguments of these attributes are enumerants, not expressions.
      while (i < tokens.length && tokens[i]?.text !== ')') i++;
    } else if (token.kind === 'ident' && prev !== '.' && prev !== '@') {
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
        struct = word === 'struct';
        parameterList = word === 'fn';
      } else if ((struct || parameterList) && next === ':') {
        if (parameterList) {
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
          if (inline && !(next === '<' && builtins.has(word))) {
            free.push({ part: parts.length, offset: token.start - start, name: word });
          }
          continue;
        }
        if (token.start > start) parts.push(source.slice(start, token.start));
        // A pasted snippet sees the bindings at this occurrence, including
        // the outer binding in the initializer of a shadowing declaration.
        if (locals.size) {
          if (!shadowed) {
            shadowed = new Set();
            for (const scope of scopes) for (const name of scope) shadowed.add(name);
          }
          ref.shadowed = shadowed;
        }
        parts.push(ref);
        start = token.start + ref.text.length;
        i += 2 * (ref.path.length - 1);
      }
    }
  }
  if (start < source.length) parts.push(source.slice(start));
  if (declared.size) {
    for (const [j, part] of parts.entries()) {
      if (typeof part !== 'string' && declared.has(part.path[0] as string)) parts[j] = part.text;
    }
  }
  return {
    language,
    trailingLineComment,
    header,
    parts,
    directives,
    directiveComments: comments.join(''),
    declared,
    locals,
    used,
    automatic,
    free,
    inline,
  };
}
