import { required } from './required.ts';
export interface Token {
  value: string;
  start: number;
  end: number;
}

const lexeme =
  /\s+|\/\/[^\n\r\u0085\u2028\u2029]*|\/\*|[_\p{XID_Start}]\p{XID_Continue}*|0[xX](?:[\da-f]+(?:\.[\da-f]*)?|\.[\da-f]+)(?:p[+-]?\d+[fh]?|[iu]?)|(?:\d+\.\d*|\.\d+|\d+)(?:e[+-]?\d+)?[fiuh]?|>>=|<<=|->|&&|\|\||\+\+|--|<<|>>|[=!<>+\-*/%|&^]=|./iuy;
export const identifier = /^[_\p{XID_Start}]/u;

export function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let depth = 0;
  const pending: { depth: number; token: Token }[] = [];
  for (let i = 0; i < source.length; ) {
    lexeme.lastIndex = i;
    const start = i;
    const value = required(lexeme.exec(source))[0];
    i += value.length;
    if (/^\s|^\/\//.test(value)) continue;
    if (value === '/*') {
      let nesting = 1;
      while (nesting) {
        if (i >= source.length) throw new Error('Unclosed block comment at ' + start);
        if (source.startsWith('/*', i)) {
          nesting++;
          i += 2;
        } else if (source.startsWith('*/', i)) {
          nesting--;
          i += 2;
        } else i++;
      }
      continue;
    }

    // Discover template lists before parsing expressions. In particular, ">>"
    // closes two nested lists but is a shift in array<u32, (n >> 1)>.
    const token = { value, start, end: i };
    if (value === '<' && identifier.test(tokens.at(-1)?.value ?? '')) {
      pending.push({ depth, token });
    } else if (value.startsWith('>') && pending.at(-1)?.depth === depth) {
      required(pending.pop()).token.value = 'template<';
      token.value = 'template>';
      token.end = i = start + 1;
    } else if (value === '(' || value === '[') {
      depth++;
    } else if (value === ')' || value === ']' || value === '&&' || value === '||') {
      while (pending.at(-1)?.depth === depth) pending.pop();
      if (value === ')' || value === ']') depth--;
    } else if ([';', '{', ':', '='].includes(value)) {
      pending.length = 0;
    }
    tokens.push(token);
  }
  tokens.push({ value: '', start: source.length, end: source.length });
  return tokens;
}
