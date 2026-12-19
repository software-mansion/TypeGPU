/**
 * @vitest-environment jsdom
 */

import { describe, expect } from 'vitest';
import { it } from 'typegpu-testing-utility';
import { d } from 'typegpu';
import { getSharedValue } from '../../src/examples/common/getSharedValue.ts';
import { runExampleTest, setupCommonMocks } from './utils/baseTest.ts';

describe('gradient tiles example', () => {
  setupCommonMocks();

  it('keeps the other axis when the two sliders change in turn', ({ root }) => {
    const uniform = root.createUniform(d.vec2f);
    const span = getSharedValue(uniform, d.vec2f(10));
    const uploaded = new Float32Array(uniform.buffer.arrayBuffer, 0, 2);

    expect([...uploaded]).toEqual([10, 10]);
    span.value = d.vec2f(4, span.value.y);
    span.value = d.vec2f(span.value.x, 7);
    expect([...uploaded]).toEqual([4, 7]);
  });

  it('should produce valid code', async ({ device }) => {
    const shaderCodes = await runExampleTest(
      {
        category: 'simple',
        name: 'gradient-tiles',
        expectedCalls: 1,
      },
      device,
    );

    expect(shaderCodes).toMatchInlineSnapshot(`
      "struct fullScreenTriangle_Output {
        @builtin(position) pos: vec4f,
        @location(0) uv: vec2f,
      }

      @vertex fn fullScreenTriangle(@builtin(vertex_index) vertexIndex: u32) -> fullScreenTriangle_Output {
        const pos = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
        const uv = array<vec2f, 3>(vec2f(0, 1), vec2f(2, 1), vec2f(0, -1));

        return fullScreenTriangle_Output(vec4f(pos[vertexIndex], 0, 1), uv[vertexIndex]);
      }

      @group(0) @binding(0) var<uniform> spanUniform: vec2f;

      struct fragment_Input {
        @location(0) uv: vec2f,
      }

      @fragment fn fragment(_arg_0: fragment_Input) -> @location(0) vec4f {
        let red = (floor((_arg_0.uv.x * spanUniform.x)) / spanUniform.x);
        let green = (floor((_arg_0.uv.y * spanUniform.y)) / spanUniform.y);
        return vec4f(red, green, 0.5f, 1f);
      }"
    `);
  });
});
