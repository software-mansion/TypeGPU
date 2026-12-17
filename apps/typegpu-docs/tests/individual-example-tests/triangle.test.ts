/**
 * @vitest-environment jsdom
 */

import { describe, expect } from 'vitest';
import { it } from 'typegpu-testing-utility';
import { runExampleTest, setupCommonMocks } from './utils/baseTest.ts';

describe('triangle example', () => {
  setupCommonMocks();

  it('should produce valid code', async ({ device }) => {
    const shaderCodes = await runExampleTest(
      {
        category: 'simple',
        name: 'triangle',
        expectedCalls: 1,
      },
      device,
    );

    expect(shaderCodes).toMatchInlineSnapshot(`
      "fn getGradientColor(ratio: f32) -> vec4f {
        return mix(vec4f(0.7689999938011169, 0.3919999897480011, 1, 1), vec4f(0.11400000005960464, 0.44699999690055847, 0.9409999847412109, 1), ratio);
      }

      struct FragmentIn {
        @location(0) uv: vec2f,
      }

      @fragment fn fragment(input: FragmentIn) -> @location(0) vec4f {
        return getGradientColor((input.uv.x + input.uv.y) / 2f);
      }

      const pos = array<vec2f, 3>(vec2f(0, 0.5), vec2f(-0.5), vec2f(0.5, -0.5));

      const uv = array<vec2f, 3>(vec2f(0.5, 1), vec2f(), vec2f(1, 0));

      struct VertexOut {
        @builtin(position) position: vec4f,
        @location(0) uv: vec2f,
      }

      struct VertexIn {
        @builtin(vertex_index) vertexIndex: u32,
      }

      @vertex fn vertex(input: VertexIn) -> VertexOut {
        return VertexOut(vec4f(pos[input.vertexIndex], 0f, 1f), uv[input.vertexIndex]);
      }"
    `);
  });
});
