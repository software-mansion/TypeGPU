import assert from 'node:assert/strict';
import { compare, type Result } from './equiv.ts';

let checks = 0;
function check(expected: Result['category'], a: string, b: string) {
  const result = compare(a, b);
  assert.equal(result.category, expected, JSON.stringify({ a, b, result }));
  if (expected !== 'equivalent') assert.ok(result.detail);
  checks++;
}
const same = (a: string, b: string) => check('equivalent', a, b);
const diff = (a: string, b: string) => check('different', a, b);
const fn = (expr: string) => 'fn f(a:i32,b:i32,c:i32)->i32{return ' + expr + ';}';

same(
  'fn f(p:i32) -> i32 {let t=p+1; {let t=t+2; use(t);} return t;}',
  'fn g(q:i32,) -> i32 {let y=((q)+1); {let z=y+2; /* a /* b */ c */ use(z,);} return y;}',
);
diff('fn f(p:i32){let x=p;{let x=x+1; use(x);}}', 'fn f(p:i32){let y=p;{let x=y+1; use(y);}}');
same(
  'fn f(){for(var i=0;i<4;i++){use(i);}use(i);}',
  'fn g(){for(var j=0;j<4;j++){use(j);}use(i);}',
);
diff(
  'fn f(){for(var i=0;i<4;i++){use(i);}use(i);}',
  'fn g(){for(var j=0;j<4;j++){use(j);}use(j);}',
);
same(
  'struct A{group:i32,reference:array<vec2<f32>>,} fn foo(a:A){ use(a.group); }',
  'fn bar(x:B){use(x.group);} struct B{group:i32,reference:array<vec2<f32> >}',
);
same('const n=4u; alias A=array<u32,(n>>1u)>;', 'alias B=array<u32,(x >> 1u),>; const x=4u;');
same(
  'const k=4; @compute @workgroup_size(k) fn main(){}',
  '@compute @workgroup_size(z,) fn main(){} const z=4;',
);
same(
  'fn h(){loop {let x=2; continuing { break if x > 0; }}}',
  'fn y(){loop {let y=2; continuing {break if (y>0);}}}',
);
same(
  'fn f(p:i32){switch p {case 1,2,: {return;} default:{}}}',
  'fn g(q:i32){switch(q){case 1,2:{return;} default:{}}}',
);
same(
  'fn f(a:i32,b:i32){if(a<b && b>0){return;}}',
  'fn f(x:i32,y:i32){if ((x < y) && (y > 0)){return;}}',
);
same(fn('(a-b)-c'), fn('a-b-c'));
diff(fn('a-(b-c)'), fn('a-b-c'));
diff(fn('(a+b)*c'), fn('a+b*c'));
diff(fn('a+b'), fn('b+a'));
diff(fn('a+1i'), fn('a+1'));
diff(fn('a+1'), fn('a+2'));
diff(fn('min(a,b)'), fn('max(a,b)'));
diff(fn('a.x'), fn('a.y'));
diff('fn f(){foo();bar();}', 'fn f(){bar();foo();}');
diff('struct A{x:i32}', 'struct B{y:i32}');
diff('fn a(x:i32){}', 'fn b(y:u32){}');
diff('fn f(){let x=1;}', 'fn f(){var x=1;}');
diff('fn f(){let x=1;}', 'fn f(){const x=1;}');
diff('fn f(){let x:i32=1;}', 'fn f(){let x:u32=1;}');
diff('fn f(){let x:i32=1;let y=1;}', 'fn f(){let x:u32=1;let y:i32=1;}');
check('annotation', 'fn f(){let x:i32=1;}', 'fn g(){let a=1;}');
check('annotation', 'const x=1;', 'const y:i32=1;');
diff('@vertex fn foo(){}', '@vertex fn bar(){}');
diff('@vertex fn foo(){}', '@fragment fn foo(){}');
diff('@group(1) @binding(0) var<uniform> x:u32;', '@group(0) @binding(0) var<uniform> x:u32;');
diff('@group(1) @binding(0) var<uniform> x:u32;', '@group(1) @binding(1) var<uniform> x:u32;');
diff('fn f(@builtin(vertex_index) x:u32){}', 'fn f(@builtin(instance_index) x:u32){}');
diff('enable f16;', 'enable subgroups;');
diff('diagnostic(off,derivative_uniformity);', 'diagnostic(warning,derivative_uniformity);');
diff('alias A=ptr<storage,u32,read>;', 'alias A=ptr<storage,u32,read_write>;');
const globals = 'var<private> x:i32;var<private> y:i32;';
diff(globals + 'fn f(){x=1;x=2;}', globals + 'fn f(){x=1;y=2;}');
same(globals + 'fn f(){x=1;y=2;}', globals + 'fn f(){y=1;x=2;}');
diff('fn f(){x=1;}', 'var<private> x:i32;fn f(){x=1;}');
check('unreachable in old', 'fn f(){} fn unused(){}', 'fn main(){}');
check('unreachable in new', 'fn f(){}', 'fn main(){} fn unused(){}');
diff('fn f(){}', 'fn f(){} @compute @workgroup_size(1) fn m(){}');
check('parse error', 'fn f(){}', 'fn f(){');
console.log(checks + ' checks passed');
