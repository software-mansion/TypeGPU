/**
 * Review B of the Three.js port on the linker. Every test here fails on purpose: each one states a
 * defect found by the review (see the v2 review-b report).
 */
import * as THREE from 'three/webgpu';
import WGSLNodeBuilder from 'three/src/renderers/webgpu/nodes/WGSLNodeBuilder.js';
import { expect, it } from 'vitest';
import { d, tgpu } from 'typegpu';
import { toTSL } from '@typegpu/three';

it.each(['\n  enable f16;', '/* half */ enable f16;'])(
  'drops an enable of a declaration that does not start its line (%j)',
  (text) => {
    const renderer = {
      backend: { isWebGPUBackend: true },
      hasFeature: () => false,
    } as unknown as THREE.Renderer;
    const builder = Object.assign(new WGSLNodeBuilder(), { renderer });
    builder.setShaderStage('fragment');
    builder.setBuildStage('generate');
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
    // A plain resolve keeps the directive
    expect(tgpu.resolve([f])).toContain('enable f16;');
    toTSL(f).build(builder);
    expect(builder.getCodes('fragment')).toContain('1h');
    const directives = (
      builder as unknown as { getDirectives(stage: string): string }
    ).getDirectives('fragment');
    // Empty: the header is matched with /^enable\s+([^;]+);/gm
    expect(directives).toContain('enable f16;');
  },
);
