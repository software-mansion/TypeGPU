// Exercise the complete path from source to the type of a shader binding.
// A two-way check rejects a wider scalar, any and never.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { d, getBestConversion, scalars, tables, targets } from '../scripts/conversions.mjs';

export function conversionCases() {
  assert.equal(
    readFileSync('src/conversions.d.ts', 'utf8'),
    tables(),
    'Run pnpm run generate to refresh the conversion tables.',
  );
  const values = scalars.map((type, i) => [type, ['1.0', '0.25', 'h', 'f', 'i', 'u'][i]]);
  let source = `import { d, std } from 'typegpu';
import { twice, combine, wrapped } from '../../example/polymorphic.tgpu';
type Exact<X,Y> = 0 extends (1 & X) ? false : [X,Y] extends [Y,X] ? true : false;
type Assert<T extends true> = T;
// Boxing keeps the raw call result observable even though the mapper
// materializes the binding itself.
declare function box<T>(value: T): { value: T };
const cpu = twice(42);
type CPU = Assert<Exact<typeof cpu, number>>;
function scale(x: number) { 'use gpu'; const y = 2 * x; const z = y + x; return (z - 1) % 3; }
function half(x: number) { 'use gpu'; return x / 2; }
function power(x: number) { 'use gpu'; return x ** 2; }
function fraction(x: number) { 'use gpu'; return x * 0.25; }
function constant(x: number) { 'use gpu'; return 1.0; }
export function check(h:d.f16, f:d.f32, i:d.i32, u:d.u32, flag:boolean) {
  'use gpu';
`;
  let count = 0;
  function checkCall(expr, expected) {
    source += `  const raw${count} = box(${expr});\n  type Call${count} = Assert<Exact<typeof raw${count}.value, d.${expected.type}>>;\n`;
    count++;
  }
  function check(args, expr, allowed) {
    const { targetType } = getBestConversion(args, allowed);
    const expected = (targetType.concretized ?? targetType).type;
    source += `  const result${count} = ${expr};\n  type Test${count} = Assert<Exact<typeof result${count}, d.${expected}>>;\n`;
    count++;
  }
  for (const [left, a] of values) {
    const x = left.concretized ?? left;
    for (const fn of ['twice', 'wrapped', 'scale']) checkCall(`${fn}(${a})`, x);
    for (const fn of ['half', 'power']) {
      checkCall(`${fn}(${a})`, getBestConversion([x, d.abstractInt], targets.Float).targetType);
    }
    checkCall(`fraction(${a})`, getBestConversion([x, d.abstractFloat]).targetType);
    checkCall(`constant(${a})`, d.i32);
    for (const [right, b] of values) {
      const y = right.concretized ?? right;
      checkCall(`combine(${a}, ${b})`, getBestConversion([x, y]).targetType);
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
