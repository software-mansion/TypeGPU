// Exercise the complete path from source to the type of a shader binding.
// A two-way check rejects a wider scalar, any and never.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getBestConversion, scalars, tables, targets } from '../scripts/conversions.mjs';

export function conversionCases() {
  assert.equal(
    readFileSync('src/conversions.d.ts', 'utf8'),
    tables(),
    'Run pnpm run generate to refresh the conversion tables.',
  );
  const values = scalars.map((type, i) => [type, ['1.0', '0.25', 'h', 'f', 'i', 'u'][i]]);
  let source = `import { d, std } from 'typegpu';
type Exact<X,Y> = 0 extends (1 & X) ? false : [X,Y] extends [Y,X] ? true : false;
type Assert<T extends true> = T;
export function check(h:d.f16, f:d.f32, i:d.i32, u:d.u32, flag:boolean) {
  'use gpu';
`;
  let count = 0;
  function check(args, expr, allowed) {
    const { targetType } = getBestConversion(args, allowed);
    const expected = (targetType.concretized ?? targetType).type;
    source += `  const result${count} = ${expr};\n  type Test${count} = Assert<Exact<typeof result${count}, d.${expected}>>;\n`;
    count++;
  }
  for (const [left, a] of values) {
    for (const [right, b] of values) {
      const pair = [left, right];
      check(pair, `${a} + ${b}`);
      check(pair, `${a} / ${b}`, targets.Float);
      check(pair, `${a} ** ${b}`, targets.Float);
      check(pair, `flag ? ${a} : ${b}`, targets.Select);
      check(pair, `std.min(${a}, ${b})`);
      check(pair, `std.add(${a}, ${b})`);
      check(pair, `std.pow(${a}, ${b})`, targets.Float);
      check(pair, `std.intdiv(${a}, ${b})`, targets.Integer);
      check(pair, `std.select(${a}, ${b}, flag)`, targets.Select);
      for (const [third, c] of values) {
        const triple = [...pair, third];
        check(triple, `std.clamp(${a}, ${b}, ${c})`);
        check(triple, `std.fma(${a}, ${b}, ${c})`, targets.Float);
        check(triple, `std.mix(${a}, ${b}, ${c})`, targets.Float);
      }
    }
  }
  return source + '}\n';
}
