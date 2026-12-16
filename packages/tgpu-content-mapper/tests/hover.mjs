import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { resolvedBindings } from './specialization.mjs';
import { withServer } from './lsp.mjs';

const bindings = resolvedBindings();
await withServer('example/flow.tgpu', async (server) => {
  const { uri, text, send, request, positionOf, checkHover } = server;
  const hovers = {
    position: 'position: d.v3f',
    'scale:': 'scale: d.f32',
    1.1: "(property) '1.1': d.abstractFloat",
    bias: 'const bias: d.f32',
    '1.0': "(property) '1.0': d.abstractInt",
    count: 'const count: d.i32',
    amount: 'const amount: d.f32',
    projected: 'const projected: d.v3f',
    'scaled =': 'const scaled: d.v3f',
    height: 'const height: d.f32',
    offset: 'const offset: d.v3f',
    shifted: 'let shifted: d.u32',
    masked: 'const masked: d.u32',
    visible: 'const visible: boolean',
    cpu: 'cpu: (value: number) => number',
    intensity: 'intensity: d.f16',
    dimmed: 'const dimmed: d.f16',
    channel: 'const channel: d.f16',
    power: 'const power: d.f16',
    factor: 'const factor: d.f16',
    result: 'const result: d.f16',
  };
  for (const [token, expected] of Object.entries(hovers)) await checkHover(text, token, expected);
  await checkHover(text, '1.1', "(property) '1.1': d.abstractFloat", 1);
  await checkHover(text, '1.0', "(property) '1.0': d.abstractInt", 2);

  const definitions = await request('textDocument/definition', {
    textDocument: { uri },
    position: positionOf(text, 'projected *', 2),
  });
  assert.deepEqual(definitions[0].range.start, positionOf(text, 'projected ='));

  const poly = pathToFileURL('example/polymorphic.tgpu').href;
  const shader = readFileSync('example/polymorphic.tgpu', 'utf8');
  send({
    method: 'textDocument/didOpen',
    params: { textDocument: { uri: poly, languageId: 'typescript', version: 1, text: shader } },
  });
  const signatures = {
    squared: 'function squared<T extends d.vecBase>(v: T): T',
    'v: d.vecBase': '(parameter) v: T',
    twice: 'function twice<T extends number>(x: T): Concrete<T>',
    'product =': 'const product: Concrete<T>',
    wrapped: 'const wrapped: TgpuGenericFn<<T extends number>(x: T) => Concrete<T>>',
    combine:
      'const combine: <T0 extends number, T1 extends number>(x: T0, y: T1) => Unify<Concrete<T0>, Concrete<T1>>',
    norm: 'function norm<T extends d.v2f | d.v3h>(v: T)',
  };
  for (const [token, expected] of Object.entries(signatures))
    await checkHover(shader, token, expected, 0, poly);
  for (const [use, declaration] of [
    ['v * v', 'v: d.vecBase'],
    ['x * 2', 'x: number'],
  ]) {
    const links = await request('textDocument/definition', {
      textDocument: { uri: poly },
      position: positionOf(shader, use),
    });
    assert.deepEqual(links[0].range.start, positionOf(shader, declaration));
  }

  const compose = pathToFileURL('example/compose.tgpu').href;
  const source = readFileSync('example/compose.tgpu', 'utf8');
  send({
    method: 'textDocument/didOpen',
    params: {
      textDocument: { uri: compose, languageId: 'typescript', version: 1, text: source },
    },
  });
  for (const [name, type] of Object.entries(bindings)) {
    await checkHover(source, `${name} =`, `const ${name}: d.${type}`, 0, compose);
  }
  console.log('Verified cross-file hovers against resolved WGSL specializations.');

  // Exercise an unsaved edit and check original ranges in UTF-16. The mapper
  // itself communicates with the compiler in UTF-8 bytes.
  const edited =
    text +
    `
import { twice, combine, squared, norm, wrapped } from './polymorphic.tgpu';
const Params = d.struct({ meta: d.struct({ code: d.u32 }), list: d.arrayOf(d.f16, 2) });
const params = tgpu.accessor(Params);
declare const uniform: import('typegpu').TgpuUniform<d.U32>;
const counter = tgpu.privateVar(d.i32);
const layout = tgpu.bindGroupLayout({
  atom: { storage: d.atomic(d.u32), access: 'mutable' },
  ids: { storage: d.arrayOf(d.i32) },
  config: { uniform: d.struct({ tag: d.u32 }) },
  depth: { texture: d.textureDepth2d() },
  line: { texture: d.texture1d(d.f32) },
  sampler: { sampler: 'filtering' },
});
function one() { 'use gpu'; return 1; }
type T = d.f32;
function collision(v: d.vecBase) {
  'use gpu';
  const scale: T = 1.0;
  const T0 = 0xFF;
  return v * scale * T0;
}
function invalid(i: d.i32, u: d.u32, v: d.v2f, m: d.m3x3f) {
  'use gpu';
  const signed = i + u;
  const fromReturn = one() + u;
  const unsigned = u + 2;
  const halfSum = d.f16(1) + i;
  const fixed = attenuate(i);
  const fraction = i * 0.1;
  const widened = d.i32(3) + d.f32(2);
  const choice = i < 0 ? i : 0.1;
  const asHalf = twice(d.f16(1));
  const asUint = twice(u);
  const asInt = twice(1.0);
  const asFloat = twice(1.25);
  const asMixed = combine(1.0, u);
  const asSmall = squared(v);
  const asLarge = squared(d.vec4u(1));
  const asLength = norm(v);
  const asShort = norm(d.vec3h(1));
  const asWrapped = wrapped(d.f16(1));
  const code = params.$.meta.code;
  const item = params.$.list[1];
  const made = Params({ meta: { code: 1 }, list: [0.1, 0.2] });
  const copied = made.meta.code;
  const trig = std.sin(d.f16(0.5));
  const rounded = std.floor(u);
  const maximum = std.max(u, u, 1, 2, 3);
  const blended = std.mix(v, v, 0.5);
  const fused = std.fma(d.f16(2), i, 1);
  const reversed = std.reverseBits(u);
  const packed = std.pack2x16float(v);
  const bits = std.bitcast(d.u32, d.f32)(u);
  const slope = std.dpdx(i);
  const exponent = std.frexp(d.f32(2)).exp;
  const selected = std.select(u, i, i < 0);
  const product = std.mul(m, d.vec3f(1));
  const identifier = layout.$.ids[u];
  const tag = layout.$.config.tag;
  const size = std.arrayLength(layout.$.ids);
  const depthSample = std.textureSample(layout.$.depth, layout.$.sampler, v);
  const width = std.textureDimensions(layout.$.line);
  const loaded = std.atomicLoad(layout.$.atom);
  const exchanged = std.atomicCompareExchangeWeak(layout.$.atom, 0, u).old_value;
  const shuffled = std.subgroupShuffle(u, 1);
  const badVector = v + d.vec2i(1);
  const badShape = m * /* 🦀 */ v;
  const x: d.u32 = 1.1;
  const y = v + d.vec3f(2);
  const invalidMask = d.f32(2) & 1;
  const invalidDot = std.dot(v, d.vec3f(2));
  const invalidTrig = std.sin(d.vec2i(1));
  const invalidSelect = std.select(m, m, true);
  const matrix = m * m + m;
  const row = -d.vec3f(1) * matrix;
  const ratio = i / 2;
  const mixed = 1.0 + 1.1;
  const complement = ~u;
  const threshold = std.length(v) > 0 && i < 10;
  const alias = d.u32;
  const converted = alias(i);
  const summed = i + mixed;
  let t = d.i32(4);
  t /= 2;
  t = d.u32(1);
  const limit = uniform.$;
  const previous = counter.$;
  counter.$ += i;
  uniform.$ = u;
}
function ordinary(v: d.v2f) { return v * 2; }
`;
  send({
    method: 'textDocument/didChange',
    params: { textDocument: { uri, version: 2 }, contentChanges: [{ text: edited }] },
  });
  const diagnostics = await request('textDocument/diagnostic', { textDocument: { uri } });
  const errors = diagnostics.items
    .filter((d) => d.severity === 1)
    .map(({ code, range: { start, end } }) => [
      code,
      edited.split('\n')[start.line].slice(start.character, end.character),
    ]);
  assert.deepEqual(errors, [
    [2769, 'd.vec2i(1)'],
    [2769, 'v'],
    [2322, 'x'],
    [2769, 'd.vec3f(2)'],
    [2769, 'd.f32(2)'],
    [2345, 'd.vec3f(2)'],
    [2345, 'd.vec2i(1)'],
    [2345, 'm'],
    [2540, '$'],
    [2362, 'v'],
  ]);
  const moreHovers = {
    collision: 'function collision<T1 extends d.vecBase>(v: T1): T1',
    '0xFF': "(property) '0xFF': d.abstractInt",
    'signed =': 'signed: d.i32',
    fromReturn: 'fromReturn: d.i32',
    'unsigned =': 'unsigned: d.u32',
    halfSum: 'halfSum: d.f16',
    'fixed =': 'fixed: d.f16',
    fraction: 'fraction: d.f32',
    widened: 'widened: d.f32',
    choice: 'choice: d.i32',
    asHalf: 'asHalf: d.f16',
    asUint: 'asUint: d.u32',
    asInt: 'asInt: d.i32',
    asFloat: 'asFloat: d.f32',
    asMixed: 'asMixed: d.i32',
    asSmall: 'asSmall: d.v2f',
    asLarge: 'asLarge: d.v4u',
    asLength: 'asLength: d.f32',
    asShort: 'asShort: d.f16',
    asWrapped: 'asWrapped: d.f16',
    'code =': 'code: d.u32',
    'item =': 'item: d.f16',
    copied: 'copied: d.u32',
    'trig =': 'trig: d.f16',
    rounded: 'rounded: d.f32',
    maximum: 'maximum: d.u32',
    blended: 'blended: d.v2f',
    fused: 'fused: d.f16',
    reversed: 'reversed: d.u32',
    packed: 'packed: d.u32',
    'bits =': 'bits: d.f32',
    slope: 'slope: d.f32',
    exponent: 'exponent: d.i32',
    selected: 'selected: d.i32',
    product: 'product: d.v3f',
    identifier: 'identifier: d.i32',
    'tag =': 'tag: d.u32',
    'size =': 'size: d.u32',
    depthSample: 'depthSample: d.f32',
    width: 'width: d.u32',
    loaded: 'loaded: d.u32',
    exchanged: 'exchanged: d.u32',
    shuffled: 'shuffled: d.u32',
    'matrix =': 'matrix: d.m3x3f',
    'row =': 'row: d.v3f',
    ratio: 'ratio: d.f32',
    mixed: 'mixed: d.f32',
    complement: 'complement: d.u32',
    threshold: 'threshold: boolean',
    converted: 'converted: d.u32',
    limit: 'limit: d.u32',
    previous: 'previous: d.i32',
  };
  for (const [token, expected] of Object.entries(moreHovers))
    await checkHover(edited, token, expected);
  console.log('Verified shader and CPU hovers, definition, live edits and diagnostic ranges.');
});
