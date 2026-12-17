export interface Token {
  readonly kind: 'ident' | 'number' | 'punctuation';
  readonly text: string;
  /** Half-open UTF-16 offsets. Gaps between tokens contain only trivia. */
  readonly start: number;
  readonly end: number;
}

/**
 * Lex WGSL, including TypeGPU's $ extension for external identifiers.
 * Keep maximal operators (the parser splits >> in template lists). Unknown
 * punctuation and unfinished comments are tolerated for partial snippets.
 */
export function* tokenize(
  source: string,
  onUnclosedComment?: (start: number) => void,
  onTrailingLineComment?: () => void,
): Generator<Token> {
  const token =
    /[\t-\r \u0085\u200e\u200f\u2028\u2029]+|\/\/[^\n\r\v\f\u0085\u2028\u2029]*|\/\*|([$_\p{XID_Start}][$\p{XID_Continue}]*)|(0[xX](?:(?:[\da-fA-F]+\.[\da-fA-F]*|\.[\da-fA-F]+)(?:[pP][+-]?\d+[fh]?)?|[\da-fA-F]+(?:[pP][+-]?\d+[fh]?|[iu]?))|(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?[fh]?|\d+[eE][+-]?\d+[fh]?|(?:0|[1-9]\d*)[iufh]?)|(>>=?|<<=?|->|\+\+|--|&&|\|\||[=!<>+*/%&|^-]=|.)/gsu;
  const delimiter = /\/\*|\*\//g;
  let match;
  while ((match = token.exec(source))) {
    if (match[0] === '/*') {
      delimiter.lastIndex = token.lastIndex;
      let depth = 1;
      while (depth) {
        const next = delimiter.exec(source);
        if (!next) {
          onUnclosedComment?.(match.index);
          return;
        }
        depth += next[0] === '/*' ? 1 : -1;
      }
      token.lastIndex = delimiter.lastIndex;
    } else if (token.lastIndex === source.length && match[0].startsWith('//')) {
      onTrailingLineComment?.();
    } else if (match[1] || match[2] || match[3]) {
      yield {
        kind: match[1] ? 'ident' : match[2] ? 'number' : 'punctuation',
        text: match[0],
        start: match.index,
        end: token.lastIndex,
      };
    }
  }
}
