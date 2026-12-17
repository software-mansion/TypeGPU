import { tokenize, type Token } from './wgsir/tokenize.ts';

function unclosedComment(): never {
  throw new SyntaxError(
    'Block comment opening without corresponding closing found during minification.',
  );
}

/** Minify the assembled module. Only remove trivia between existing tokens. */
export function minify(code: string): string {
  let result = '';
  let previous: Token | undefined;
  for (const token of tokenize(code, unclosedComment)) {
    if (previous && previous.end === token.start) {
      if (previous.text === '*' && token.text === '/') {
        throw new SyntaxError(
          'Block comment closing without corresponding opening found during minification.',
        );
      }
    } else if (previous && needsSpace(previous, token)) {
      result += ' ';
    }
    result += token.text;
    previous = token;
  }
  return result;
}

function needsSpace(left: Token, right: Token) {
  if (
    (left.kind !== 'punctuation' || left.text === '.') &&
    (right.kind !== 'punctuation' || right.text === '.')
  )
    return true;
  // Removing the gap must not create a comment or a new operator.
  return ['//', '/*', '*/', '--', '++', '&&', '||', '->', '<<', '>>'].includes(
    left.text.at(-1) + right.text.charAt(0),
  );
}
