import * as THREE from 'three/webgpu';
import WGSLNodeBuilder from 'three/src/renderers/webgpu/nodes/WGSLNodeBuilder.js';
import { expect, it } from 'vitest';
import { d, tgpu } from 'typegpu';
import { toTSL } from '@typegpu/three';

function makeBuilder() {
  const renderer = {
    backend: { isWebGPUBackend: true },
    hasFeature: () => false,
  } as unknown as THREE.Renderer;
  const builder = Object.assign(new WGSLNodeBuilder(), { renderer });
  builder.setShaderStage('fragment');
  builder.setBuildStage('generate');
  return builder as typeof builder & { getDirectives(stage: string): string };
}

it.each(['\n  enable f16;', '/* half */ enable f16;'])(
  'installs a declaration’s enable after whitespace or a comment (%j)',
  (text) => {
    const builder = makeBuilder();
    const enable = tgpu['~unstable'].declare(text);
    const f = tgpu.fn(
      [],
      d.f32,
    )(() => {
      'use gpu';
      enable.$;
      const value = d.f16(1);
      return d.f32(value);
    });
    expect(tgpu.resolve([f])).toContain('enable f16;');
    toTSL(f).build(builder);
    expect(builder.getCodes('fragment')).toContain('1h');
    expect(builder.getDirectives('fragment')).toBe('enable f16;');
  },
);

it('installs only the built records’ directives, once per stage', () => {
  const builder = makeBuilder();
  const prelude = tgpu['~unstable'].declare(`
    /* enable clip_distances; */ enable subgroups;
    requires packed_4x8_integer_dot_product;
    diagnostic(off, derivative_uniformity);
  `);
  const helper = tgpu.fn(
    [],
    d.f32,
  )(() => {
    'use gpu';
    prelude.$;
    return d.f32(1);
  });
  const a = toTSL(helper);
  a.getNodeType(builder);
  toTSL(() => {
    'use gpu';
    const half = d.f16(2);
    return d.f32(half);
  }).build(builder);
  expect(builder.getDirectives('fragment')).toBe('enable f16;');
  a.build(builder);
  toTSL(() => {
    'use gpu';
    return helper();
  }).build(builder);
  expect(builder.getDirectives('fragment').split('\n')).toEqual([
    'enable f16;',
    'enable subgroups;',
    'requires packed_4x8_integer_dot_product;',
    'diagnostic(off, derivative_uniformity);',
  ]);
  expect(builder.getDirectives('vertex')).toBe('');
  expect(builder.getCodes('fragment')).not.toContain('diagnostic');
});

it('rejects conflicting diagnostic settings within one stage', () => {
  const builder = makeBuilder();
  function install(text: string) {
    const prelude = tgpu['~unstable'].declare(text);
    toTSL(() => {
      'use gpu';
      prelude.$;
      return d.f32(1);
    }).build(builder);
  }
  install('diagnostic(off, derivative_uniformity);');
  expect(() => install('diagnostic(error, derivative_uniformity);')).toThrow(/Conflicting/);
});
