import { expect, it } from 'vitest';
import { tokenize } from '../../src/wgsir/tokenize.ts';

it('skips nested comments and preserves source offsets across unicode and every line break', () => {
  for (const br of ['\n', '\v', '\r', '\f', '\u0085', '\u2028', '\u2029']) {
    const source = `/* / /* ( */ ) */𐐀 // .x${br}\u200e.\u200f$한글 /*`;
    const tokens = [...tokenize(source)];
    expect(tokens.map((t) => t.text)).toEqual(['𐐀', '.', '$한글']);
    for (const t of tokens) expect(source.slice(t.start, t.end)).toBe(t.text);
  }
});

it('takes a complete numeric literal before operators, fields, or external identifiers', () => {
  const literals = [
    '.5f',
    '1.',
    '3e-4h',
    '0x1.fp+2f',
    '0X.Ap-3',
    '0xffu',
    '0xF',
    '0x2p4',
    '1i',
    '0u',
    '10h',
    '01.0',
  ];
  expect(
    [...tokenize(literals.join('+'))].filter((t) => t.kind === 'number').map((t) => t.text),
  ).toEqual(literals);
  expect([...tokenize('a.b >>= 1u -> x--&&y!=0')].map((t) => t.text)).toEqual([
    'a',
    '.',
    'b',
    '>>=',
    '1u',
    '->',
    'x',
    '--',
    '&&',
    'y',
    '!=',
    '0',
  ]);
});

it('reports unterminated block comments to strict consumers', () => {
  const starts: number[] = [];
  expect([...tokenize('x /* /* */', (i) => starts.push(i))]).toHaveLength(1);
  expect(starts).toEqual([2]);
});
