import type { Rule } from './canonical.ts';
import assert from 'node:assert/strict';
import type { Entry } from './corpus.ts';
import { compareCanonicalRecords, compareRecords } from './records.ts';
import { compare, compareCanonical, type Result } from './equiv.ts';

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
same('fn f(){sink = ;}', 'fn g(){sink=;}');
diff('fn f(){sink = ;}', 'fn g(){sink=1;}');
diff('enable foo,,bar;', 'enable foo,bar;');
diff('diagnostic(off);', 'diagnostic(on);');
check('parse error', 'enable f16;', 'enable f16');

function record(
  id: number,
  name: string | null,
  code: string,
  deps: number[] = [],
  request = 0,
  language: Entry['language'] = 'wgsl',
): Entry {
  return {
    file: 'case',
    test: 'example',
    index: id,
    kind: 'record',
    language,
    code,
    options: {},
    record: { link: 0, request, id, name, deps },
  };
}
function records(category: ReturnType<typeof compareRecords>['category'], a: Entry[], b: Entry[]) {
  const result = compareRecords(a, b);
  assert.equal(result.category, category, JSON.stringify({ a, b, result }));
  if (result.category === 'equivalent') assert.equal(result.pairs.size, a.length);
  else assert.ok(result.detail);
  checks++;
}
const x = record(0, 'x', 'const x = 1;');
const y = record(1, 'y', 'const y = 2;');
const read = record(2, 'read', 'fn read() -> i32 {return x;}', [0, 1], 1);
const old = [x, y, read];
const swapped = [record(7, 'b', 'const b=2;'), record(3, 'a', 'const a=1;')];
const renamed = (deps: number[]) => record(9, 'get', 'fn get()->i32{return (a);}', deps, 1);
records('equivalent', old, [...swapped, renamed([7, 3, 7])]);
records('record dependencies', old, [...swapped, renamed([3])]);
records('different records', old, [
  ...swapped,
  record(9, 'get', 'fn get()->i32{return b;}', [7, 3], 1),
]);
records('different records', old, [x, y, record(2, 'read', read.code, [0, 1], 0)]);
records('record error', old, [...swapped, renamed([3, 5])]);
records('record error', old, [x, y, record(2, 'wrong', read.code, [0, 1], 1)]);
records('record error', old, [x, x, read]);
records('record error', [x], [record(0, 'x', 'const x=1;const y=2;')]);
records('different records', [x], [record(0, null, x.code)]);
records('equivalent', [record(0, null, 'enable f16;')], [record(3, null, 'enable f16;')]);
const empty = record(0, null, '');
records('equivalent', [empty], [record(3, null, '')]);
records('different records', [empty], [record(3, null, 'enable f16;')]);
records('record error', [empty], [record(3, 'missing', '')]);
records('record dependencies', [empty, y, read], [empty, y, record(2, 'read', read.code, [1], 1)]);
const twin = record(1, 'y', 'const y = 1;');
const host = (dep: number) => record(2, 'f', 'fn f(){}', [dep]);
records('equivalent', [x, twin, host(0)], [x, twin, host(1)]);
records('record dependencies', [x, y, host(0)], [x, y, host(1)]);
const gl = (id: number, deps: number[], code = 'float f(){return a;}') =>
  record(id, 'f', code, deps, 1, 'glsl');
const uniform = record(0, 'a', 'uniform float a;', [], 0, 'glsl');
records('equivalent', [uniform, gl(1, [0])], [uniform, gl(8, [0])]);
records(
  'different records',
  [uniform, gl(1, [0])],
  [uniform, gl(1, [0], 'float f(){ return a; }')],
);
records('record dependencies', [uniform, gl(1, [0])], [uniform, gl(1, [])]);

function reject(a: string, b: string) {
  const v = compareCanonical(a, b, true);
  assert.notEqual(v.strict.category, 'parse error', JSON.stringify(v));
  assert.equal(v.category, 'different', JSON.stringify({ a, b, v }));
  checks++;
}

// Prove each rule in isolation in both directions. Apply a nearby mutation
// to the alternate spelling and retry with every rule enabled.
function rule(name: Rule, a: string, b: string, mutant: string) {
  for (const [left, right] of [
    [a, b],
    [b, a],
  ] as const) {
    const v = compareCanonical(left, right, name === 'nearest-even');
    assert.equal(v.category, 'equivalent-canonical', JSON.stringify({ left, right, v }));
    assert.deepEqual(v.rules, [name]);
    assert.notEqual(v.strict.category, 'equivalent');
    checks++;
  }
  reject(a, mutant);
}
const byBuiltin =
  '@vertex fn v(@builtin(vertex_index) a:u32,@builtin(instance_index) b:u32) -> @builtin(position) vec4f {let n = a-b; return vec4f(f32(n));}';
const reordered =
  '@vertex fn v(@builtin(instance_index) x:u32,@builtin(vertex_index) y:u32) -> @builtin(position) vec4f {let n = y-x; return vec4f(f32(n));}';
rule('entry-input-order', byBuiltin, reordered, reordered.replace('y-x', 'x-y'));
const byLocation =
  '@fragment fn f(@location(0) a:f32,@location(1) b:f32) -> @location(0) f32 {return a-b;}';
const reversed =
  '@fragment fn f(@location(1) b:f32,@location(0) a:f32) -> @location(0) f32 {return a-b;}';
rule('entry-input-order', byLocation, reversed, reversed.replace('location(1)', 'location(2)'));
reject(byLocation, reversed.replace('b:f32', '@interpolate(flat) b:f32'));
reject('fn f(a:f32,b:f32)->f32{return a-b;}', 'fn f(b:f32,a:f32)->f32{return a-b;}');
const kernel = '@compute @workgroup_size(4) fn main(){}';
const call = 'fn get(x:i32)->i32{return x;}';
rule(
  'pointer-roundtrip',
  'fn f(p:ptr<function,i32>,q:ptr<function,i32>){let x=&(*p);}',
  'fn f(p:ptr<function,i32>,q:ptr<function,i32>){let x=p;}',
  'fn f(p:ptr<function,i32>,q:ptr<function,i32>){let x=q;}',
);
reject('fn f(p:i32){let x=&(*p);}', 'fn f(p:i32){let x=p;}');
const storagePointers =
  '@group(0) @binding(0) var<storage,read> data:array<u32>;' +
  '@group(0) @binding(1) var<storage,read> other:array<u32>;' +
  'fn f(){let p=&data;let q=&other;let n=arrayLength(';
rule(
  'pointer-roundtrip',
  storagePointers + '&(*p));}',
  storagePointers + 'p);}',
  storagePointers + 'q);}',
);
reject(storagePointers + '&(*p));}', storagePointers.replace('read', 'read_write') + 'p);}');
rule('private-zero', 'var<private> x:u32;', 'var<private> x=0u;', 'var<private> x=1u;');
reject('var<private> x:i32;', 'var<private> x=0u;');
reject('var<workgroup> x:u32;', 'var<workgroup> x=0u;');
rule('annotation', 'const x:u32=1u;', 'const y=1u;', 'const y=1i;');
rule(
  'annotation',
  'fn f(p:u32){let x:u32=p;}',
  'fn f(q:u32){let y=q;}',
  'fn f(q:u32){let y=q+1u;}',
);
rule('annotation', 'fn f(){var i:i32=-1;}', 'fn f(){var i=-1;}', 'fn f(){var i:f32=-1;}');
rule(
  'annotation',
  call + 'fn f(){let x:i32=get(1);}',
  call + 'fn f(){let x=get(1);}',
  call + 'fn f(){let x=get(2);}',
);
rule('numeric', 'const x=0x1f;', 'const x=31;', 'const x=31u;');
rule('numeric', 'const x=0x1.8p1f;', 'const x=3.0f;', 'const x=3.0;');
rule(
  'numeric',
  'const x=9007199254740993;',
  'const y=0x20000000000001;',
  'const y=9007199254740992;',
);
rule(
  'nearest-even',
  'const x=1.0899999737739563f;',
  'const x=1.09f;',
  'const x=1.0899999141693115f;',
);
rule(
  'nearest-even',
  'enable f16;const x=1.00048828125h;',
  'enable f16;const x=1h;',
  'enable f16;const x=1.00048828126h;',
);
rule('workgroup-size', kernel, kernel.replace('4', '4,1,1'), kernel.replace('4', '4,2,1'));
rule(
  'default-case',
  'fn f(){switch 1 {default:{}}}',
  'fn f(){switch 1 {case default:{}}}',
  'fn f(){switch 1 {case default:{return;}}}',
);
rule(
  'default-case',
  'fn f(){switch 1 {case default,1:{}}}',
  'fn f(){switch 1 {case 1,default {}}}',
  'fn f(){switch 1 {case 2,default {}}}',
);
rule(
  'array-constructor',
  'const a=array<vec2f,2>(vec2f(),vec2f());',
  'const a=array(vec2f(),vec2f());',
  'const a=array(vec2f(),vec2f(1));',
);
rule('empty-statement', ';fn f(){;return;;}', 'fn f(){return;}', 'fn f(){}');
rule(
  'directives',
  'enable f16,clip_distances,f16;requires x,y;diagnostic(off,a);',
  'diagnostic(off,a);requires y;enable clip_distances;requires x;enable f16;',
  'diagnostic(off,a);requires y;enable clip_distances;enable f16;',
);
rule('shorthand', 'alias A=vec2<f32>;', 'alias A=vec2f;', 'alias A=vec2u;');
rule('shorthand', 'alias A=mat2x3<f32>;', 'alias A=mat2x3f;', 'alias A=mat3x2f;');
rule(
  'alias',
  'alias A=u32;alias B=A;fn f(x:B){}',
  'alias A=u32;alias B=A;fn f(x:u32){}',
  'alias A=u32;alias B=A;fn f(x:i32){}',
);
rule(
  'integer-return',
  'fn f()->i32{return 1;}',
  'fn f()->i32{return 1i;}',
  'fn f()->i32{return 2i;}',
);
rule(
  'unreachable',
  kernel + 'fn unused(){helper();}fn helper(){}',
  kernel,
  kernel.replace('{}', '{helper();}') + 'fn helper(){}',
);
rule(
  'discarded-call',
  call + 'fn f(){_=get(1);}',
  call + 'fn f(){get(1);}',
  call + 'fn f(){get(2);}',
);

rule(
  'materialization',
  'fn f(a:vec2f){_=a[1i];}',
  'fn f(a:vec2f){_=a[1];}',
  'fn f(a:vec2f){_=a[0];}',
);
rule(
  'materialization',
  'const a=array<i32,2>(1,2);',
  'const a=array<i32,2>(1i,2i);',
  'const a=array<i32,2>(1i,3i);',
);
rule(
  'materialization',
  'const a=array<f32,1>(0.5);',
  'const a=array<f32,1>(0.5f);',
  'const a=array<f32,1>(0.25f);',
);
rule(
  'materialization',
  'fn f()->f32{return -1;}',
  'fn f()->f32{return -1f;}',
  'fn f()->f32{return -2f;}',
);
rule(
  'materialization',
  'fn f(){var v=vec3f();v.xy+=2;}',
  'fn f(){var v=vec3f();v.xy+=2f;}',
  'fn f(){var v=vec3f();v.xy+=3f;}',
);
rule('materialization', 'fn f(){var x=2;}', 'fn f(){var x=2i;}', 'fn f(){var x=2u;}');
rule(
  'materialization',
  'fn f(){let v=vec2u(1,2);}',
  'fn f(){let v=vec2u(1u,2u);}',
  'fn f(){let v=vec2u(1u,3u);}',
);
rule(
  'materialization',
  call + 'fn f(){_=get(1);}',
  call + 'fn f(){_=get(1i);}',
  call + 'fn f(){_=get(2i);}',
);
const storage =
  '@group(0) @binding(0) var<storage,read_write> v:array<vec3f>;fn g(p:ptr<storage,vec3f,read_write>){}';
rule(
  'pointer-roundtrip',
  storage + 'fn f(){let p=&v[0];g(&*p);}',
  storage + 'fn f(){let p=&v[0];g(p);}',
  storage + 'fn f(){let p=&v[1];g(p);}',
);
reject(storage + 'fn f(){let p=&v[0];g(&*p);}', storage + 'fn f(){let p=&v[0];g(&v[1]);}');
const deref = (t: string, body: string) => 'fn f(p:ptr<function,' + t + '>){' + body + '}';
rule(
  'materialization',
  deref('vec4u', '(*p)+=1;'),
  deref('vec4u', '*p+=1u;'),
  deref('vec4u', '*p+=2u;'),
);
rule('materialization', deref('i32', '*p-=1;'), deref('i32', '*p-=1i;'), deref('i32', '*p-=2i;'));
reject(deref('vec4f', '*p+=1;'), deref('vec4f', '*p+=1u;'));
reject('fn f(){(*q)+=1;}', 'fn f(){(*q)+=1u;}');
const small = 'fn f(){const a=3;';
rule('materialization', small + 'let b=a;}', small + 'let b=i32(a);}', small + 'let b=u32(a);}');
rule('materialization', small + '_=a+1i;}', small + '_=i32(a)+1i;}', small + '_=a+1;}');
reject('fn f(){const a=2147483648;let b=a;}', 'fn f(){const a=2147483648;let b=i32(a);}');
reject(small + 'const b=a;}', small + 'const b=i32(a);}');
const gamma = 'const gamma=2.2;fn f()->f32{return ';
rule('materialization', gamma + '1f/gamma;}', gamma + '1f/f32(gamma);}', gamma + '1.0/gamma;}');
reject(gamma + '1f/gamma;}', gamma + 'f32(1.0/gamma);}');
reject('fn f()->f32{return -0;}', 'fn f()->f32{return -0f;}');
reject('const x=1;', 'const x=1i;');
reject('const x=vec2f(0.1);', 'const x=vec2f(0.1f);');
reject('const x=vec2f(16777217);', 'const x=vec2f(16777217f);');
reject('fn f(a:vec2f){_=a[0i];}', 'fn f(a:vec2f){_=a[0u];}');
reject('fn f(){_=unknown(1);}', 'fn f(){_=unknown(1i);}');
reject('const a=0.4;const b=0.02;const x=a+b;', 'const a=0.4;const b=0.02;const x=f32(a)+f32(b);');

reject('const x:i32=1;', 'const x=1;');
reject('const x:f32=1.0;', 'const x=1.0;');
reject('fn f(){let x:f32=unknown();}', 'fn f(){let x=unknown();}');
reject('fn f(){let x:u32=1;}', 'fn f(){let x=1;}');
reject('const x=array<u32,2>(1,2);', 'const x=array(1,2);');
reject('const x=array<u32,3>(1u,2u);', 'const x=array(1u,2u);');
reject('const x=0x1.0000001p0f;', 'const x=1f;');
reject('const x=0x1p-149f;', 'const x=0f;');
reject('const x=1.000000000000000000001f;', 'const x=1f;');
reject('const x=1.0f;', 'const x=1.0h;');
reject('fn f(){_=abs(1);}', 'fn f(){abs(1);}');
reject('@must_use ' + call + 'fn f(){_=get(1);}', '@must_use ' + call + 'fn f(){get(1);}');
reject('fn f(){}fn g(){}', 'fn f(){}');
reject(kernel + 'override n=1u;', kernel);
reject(kernel + 'const_assert true;', kernel);
reject('enable f16;', 'requires f16;');
reject('diagnostic(off,a);diagnostic(info,b);', 'diagnostic(info,b);diagnostic(off,a);');
reject('fn f(){for(;;){break;}}', 'fn f(){for(;false;){break;}}');
reject(globals + kernel.replace('{}', '{x=1;x=2;}'), globals + kernel.replace('{}', '{x=1;y=2;}'));
reject(
  'struct A{x:i32}struct B{x:i32}fn f(a:A){let b:B=a;}',
  'struct A{x:i32}struct B{x:i32}fn f(a:A){let b=a;}',
);
assert.equal(
  compareCanonical('const x=0.1f;', 'const x=0.10000000149011612f;').category,
  'different',
);
assert.equal(compareCanonical('fn f(){}', 'fn f(){}').category, 'identical');
assert.equal(compareCanonical(fn('a+b'), fn('((a+b))')).category, 'equivalent');
assert.deepEqual(
  compareCanonical(kernel + 'const x:u32=1u;', kernel.replace('4', '4,1') + 'const y=1u;').rules,
  ['annotation', 'workgroup-size'],
);
assert.deepEqual(
  compareCanonical('alias A=f32;fn f(x:vec2<A>){}', 'alias A=f32;fn f(x:vec2f){}').rules,
  ['shorthand', 'alias'],
);
assert.equal(
  compareCanonical('enable f16,f16;alias A=A;', 'enable f16;alias A=A;').category,
  'different',
);
rule('workgroup-size', kernel, kernel.replace('4', '4,0x1u'), kernel.replace('4', '4,0x2u'));
const typed = record(0, 'n', 'const n:u32=1u;');
const get = record(1, 'f', 'fn f(){ let a:u32=n; }', [0]);
const inferred = [record(2, 'm', 'const m=1u;'), record(3, 'g', 'fn g(){let b=m;}', [2])];
assert.deepEqual(compareCanonicalRecords([typed, get], inferred).rules, ['annotation']);
assert.equal(
  compareCanonicalRecords([typed, get], [typed, record(1, 'f', 'fn f(){let a=n;}')]).result
    .category,
  'record dependencies',
);
assert.equal(
  compareCanonicalRecords([typed, get], [typed, record(1, 'f', 'fn f(){let a=n;}', [0], 1)]).result
    .category,
  'different records',
);
console.log(checks + ' checks passed plus verdict and record assertions');
