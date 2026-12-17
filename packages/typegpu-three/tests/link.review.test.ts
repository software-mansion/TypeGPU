import * as TSL from 'three/tsl';
import * as THREE from 'three/webgpu';
import WGSLNodeBuilder from 'three/src/renderers/webgpu/nodes/WGSLNodeBuilder.js';
import { expect, it } from 'vitest';
import { d, tgpu } from 'typegpu';
import { fromTSL, toTSL } from '@typegpu/three';

it('installs an enable hoisted from a TypeGPU declaration', () => {
  const renderer = {
    backend: { isWebGPUBackend: true },
    hasFeature: () => false,
  } as unknown as THREE.Renderer;
  const builder = Object.assign(new WGSLNodeBuilder(), { renderer });
  builder.setShaderStage('fragment');
  builder.setBuildStage('generate');
  const enable = tgpu['~unstable'].declare('enable f16;');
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
  const code = builder.getCodes('fragment');
  expect(code).toContain('1h');
  const directives = (builder as unknown as { getDirectives(stage: string): string }).getDirectives(
    'fragment',
  );
  expect(directives + code).toContain('enable f16;');
});

it('retries analysis after a dependency throws', () => {
  class Flaky extends THREE.Node {
    attempts = 0;
    analyze() {
      if (++this.attempts === 1) throw new Error('not ready');
    }
    getNodeType() {
      return 'float';
    }
  }
  const renderer = {
    backend: { isWebGPUBackend: true },
    hasFeature: () => false,
  } as unknown as THREE.Renderer;
  const builder = Object.assign(new WGSLNodeBuilder(), { renderer });
  builder.setShaderStage('fragment');
  builder.setBuildStage('analyze');
  const dep = new Flaky();
  const x = fromTSL(TSL.nodeObject(dep), d.f32);
  const node = toTSL(tgpu.fn([], d.f32)(() => x.$));
  expect(() => node.analyze(builder)).toThrow(/not ready/);
  node.analyze(builder);
  expect(dep.attempts).toBe(2);
});
