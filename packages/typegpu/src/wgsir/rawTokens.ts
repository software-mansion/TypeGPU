/**
 * Only the words and punctuation needed for raw WGSL substitutions. Skip comments, but
 * keep offsets into the original text so that callers can preserve the trivia verbatim.
 * Include $ in external identifiers. Directive names still go through validateIdentifier.
 */
export function* rawTokens(code: string): Generator<RegExpExecArray> {
  const token =
    /\/\/[^\n\r\v\f\u0085\u2028\u2029]*|\/\*|[$\p{XID_Continue}]+|[^\s\u0085\u200e\u200f]/gu;
  const delimiter = /\/\*|\*\//g;
  let match;
  while ((match = token.exec(code))) {
    if (match[0] === '/*') {
      delimiter.lastIndex = token.lastIndex;
      let depth = 1;
      while (depth) {
        const next = delimiter.exec(code);
        if (!next) return;
        depth += next[0] === '/*' ? 1 : -1;
      }
      token.lastIndex = delimiter.lastIndex;
    } else if (!match[0].startsWith('//')) {
      yield match;
    }
  }
}

/**
 * Read up to the opening brace, leaving the iterator positioned in the body.
 * The initial scan for automatic aliases can see an incomplete header (e.g.
 * the opening brace is in a snippet). Only the expanded header is required
 * to be complete.
 */
export function rawHeader(tokens: Generator<RegExpExecArray>) {
  const args: {
    identifier: RegExpExecArray[];
    type: RegExpExecArray[];
    colon: number;
    end: number;
  }[] = [];
  let identifier: RegExpExecArray[] = [];
  let type: RegExpExecArray[] = [];
  let colon = -1;
  let depth = 0;
  let started = false;
  let closed = false;
  let arrow = '';
  let attribute = false;
  while (true) {
    const next = tokens.next();
    const token = next.value;
    if (!token || token[0] === '{') {
      return { args, type, body: closed ? token?.index : undefined };
    }
    const word = token[0];
    if (!started) {
      // Alias discovery also accepts a parameter-list fragment without '('.
      started = word === '(' || word === ':';
      if (word === ':') colon = token.index;
    } else if (attribute || word === '@') {
      attribute = true;
      if (word === '(') depth++;
      if (word === ')' && --depth === 0) attribute = false;
    } else if (closed) {
      if (arrow.length < 2) arrow += word;
      else if (arrow === '->') type.push(token);
    } else if (!depth && (word === ',' || word === ')')) {
      if (identifier.length || type.length) {
        args.push({ identifier, type, colon, end: token.index });
      }
      closed = word === ')';
      identifier = [];
      type = [];
      colon = -1;
    } else if (word === ':') {
      colon = token.index;
    } else {
      if (word === '<') depth++;
      if (word === '>') depth--;
      (colon < 0 ? identifier : type).push(token);
    }
  }
}
