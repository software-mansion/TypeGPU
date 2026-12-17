import { tokenize, type Token } from '../../wgsir/tokenize.ts';

/** Read just the signature. A shell accepts untyped parameters and an optional return. */
export function readHeader(tokens: Token[]) {
  let i = 0;
  const at = () => tokens[i]?.text;
  const attributes = () => {
    const attrs: Token[][] = [];
    while (at() === '@') {
      const start = i;
      i += 2;
      if (at() === '(') {
        let depth = 1;
        i++;
        while (depth && at()) {
          if (at() === '(') depth++;
          if (at() === ')') depth--;
          i++;
        }
      }
      attrs.push(tokens.slice(start, i));
    }
    return attrs;
  };
  while (at() && at() !== '(' && at() !== '{') {
    if (at() === '@') attributes();
    else i++;
  }
  if (at() !== '(') throw new Error('Invalid wgsl code!');
  const begin = i++;
  const args: { identifier: Token; attributes: Token[][]; type: Token[] }[] = [];
  while (at() && at() !== ')') {
    const attrs = attributes();
    const identifier = tokens[i++];
    if (identifier?.kind !== 'ident') throw new Error('Invalid wgsl code!');
    const type: Token[] = [];
    if (at() === ':') {
      i++;
      let angles = 0;
      let parens = 0;
      while (i < tokens.length) {
        const word = at();
        if (!parens) {
          if (word === ')' || (!angles && word === ',')) break;
          if (word === '<') angles++;
          if (word === '>') angles--;
          if (word === '>>') angles -= 2;
        }
        if (word === '(') parens++;
        if (word === ')') parens--;
        type.push(tokens[i++] as Token);
      }
    }
    args.push({ identifier, attributes: attrs, type });
    if (at() === ',') i++;
    else if (at() !== ')') throw new Error('Invalid wgsl code!');
  }
  i++;
  const arrow = at() === '->';
  if (arrow) i++;
  const attrs = attributes();
  const start = i;
  while (at() && at() !== '{') i++;
  if (!at()) throw new Error('Invalid wgsl code!');
  const ret = arrow ? { attributes: attrs, type: tokens.slice(start, i) } : undefined;
  return { args, ret, begin, end: i };
}

const compact = (list: Token[]) => list.map((t) => t.text).join('');

export function extractArgs(rawCode: string) {
  const tokens = [...tokenize(rawCode)];
  const { args, ret, begin, end } = readHeader(tokens);
  return {
    args: args.map((a) => ({
      identifier: a.identifier.text,
      attributes: a.attributes.map(compact),
      type: compact(a.type) || undefined,
    })),
    ret: ret && { attributes: ret.attributes.map(compact), type: compact(ret.type) },
    range: { begin: tokens[begin]?.start, end: tokens[end]?.start },
  };
}
