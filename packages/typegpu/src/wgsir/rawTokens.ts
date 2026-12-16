/**
 * Only the words and punctuation needed for raw WGSL substitutions. Skip comments, but
 * keep offsets into the original text so that callers can preserve the trivia verbatim.
 * An external marker from markParts is one token, with the node index in capture 1.
 */
export function* rawTokens(code: string): Generator<RegExpExecArray> {
  const token =
    /\/\/[^\n\r\v\f\u0085\u2028\u2029]*|\/\*|\ue000(\d+)\ue001|\p{XID_Continue}+|[^\s\u0085\u200e\u200f]/gu;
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
