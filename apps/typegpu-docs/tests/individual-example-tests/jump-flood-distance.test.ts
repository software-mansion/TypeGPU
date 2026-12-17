/**
 * @vitest-environment jsdom
 */

import { describe, expect } from 'vitest';
import { it } from 'typegpu-testing-utility';
import { runExampleTest, setupCommonMocks } from './utils/baseTest.ts';
import { mockResizeObserver } from './utils/commonMocks.ts';

describe('jump flood (distance) example', () => {
  setupCommonMocks();

  it('should produce valid code', async ({ device }) => {
    const shaderCodes = await runExampleTest(
      {
        category: 'algorithms',
        name: 'jump-flood-distance',
        expectedCalls: 4,
        setupMocks: mockResizeObserver,
      },
      device,
    );

    expect(shaderCodes).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> sizeUniform: vec3u;

      @group(1) @binding(1) var writeView: texture_storage_2d<rgba16float, write>;

      @group(1) @binding(0) var maskTexture: texture_storage_2d<r32uint, read>;

      fn wrappedCallback(x: u32, y: u32, _arg_2: u32) {
        let size = textureDimensions(writeView);
        let pos = vec2f(f32(x), f32(y));
        let uv = pos / vec2f(size);
        let mask = textureLoad(maskTexture, vec2i(i32(x), i32(y))).x;
        let inside = mask > 0u;
        let invalid = vec2f(-1);
        let insideCoord = select(invalid, uv, inside);
        let outsideCoord = select(uv, invalid, inside);
        textureStore(writeView, vec2i(i32(x), i32(y)), vec4f(insideCoord, outsideCoord));
      }

      @compute @workgroup_size(16, 16) fn mainCompute(@builtin(global_invocation_id) id: vec3u) {
        if (any(id >= sizeUniform)) {
          return;
        }
        wrappedCallback(id.x, id.y, id.z);
      }

      @group(0) @binding(0) var<uniform> sizeUniform: vec3u;

      @group(0) @binding(1) var<uniform> offsetUniform: i32;

      @group(1) @binding(1) var readView: texture_storage_2d<rgba16float, read>;

      struct SampleResult {
        inside: vec2f,
        outside: vec2f,
      }

      fn sampleWithOffset(tex: texture_storage_2d<rgba16float, read>, pos: vec2i, offset: vec2i) -> SampleResult {
        let dims = textureDimensions(tex);
        let samplePos = pos + offset;
        let outOfBounds = samplePos.x < 0i || samplePos.y < 0i || samplePos.x >= i32(dims.x) || samplePos.y >= i32(dims.y);
        let safePos = clamp(samplePos, vec2i(), vec2i(dims - 1u));
        let loaded = textureLoad(tex, safePos);
        let inside = loaded.xy;
        let outside = loaded.zw;
        return SampleResult(select(inside, vec2f(-1), outOfBounds), select(outside, vec2f(-1), outOfBounds));
      }

      @group(1) @binding(0) var writeView: texture_storage_2d<rgba16float, write>;

      fn wrappedCallback(x: u32, y: u32, _arg_2: u32) {
        let offset = offsetUniform;
        let size = textureDimensions(readView);
        let pos = vec2f(f32(x), f32(y));
        var bestInsideCoord = vec2f(-1);
        var bestOutsideCoord = vec2f(-1);
        var bestInsideDist = 3.4028234663852886e+38f;
        var bestOutsideDist = 3.4028234663852886e+38f;
        {
          let sample = sampleWithOffset(readView, vec2i(i32(x), i32(y)), vec2i(-1i * offset, -1i * offset));
          if (sample.inside.x >= 0f) {
            let dInside = distance(pos, sample.inside * vec2f(size));
            if (dInside < bestInsideDist) {
              bestInsideDist = dInside;
              bestInsideCoord = sample.inside;
            }
          }
          if (sample.outside.x >= 0f) {
            let dOutside = distance(pos, sample.outside * vec2f(size));
            if (dOutside < bestOutsideDist) {
              bestOutsideDist = dOutside;
              bestOutsideCoord = sample.outside;
            }
          }
        }
        {
          let sample_1 = sampleWithOffset(readView, vec2i(i32(x), i32(y)), vec2i(-1i * offset, 0i * offset));
          if (sample_1.inside.x >= 0f) {
            let dInside_1 = distance(pos, sample_1.inside * vec2f(size));
            if (dInside_1 < bestInsideDist) {
              bestInsideDist = dInside_1;
              bestInsideCoord = sample_1.inside;
            }
          }
          if (sample_1.outside.x >= 0f) {
            let dOutside_1 = distance(pos, sample_1.outside * vec2f(size));
            if (dOutside_1 < bestOutsideDist) {
              bestOutsideDist = dOutside_1;
              bestOutsideCoord = sample_1.outside;
            }
          }
        }
        {
          let sample_2 = sampleWithOffset(readView, vec2i(i32(x), i32(y)), vec2i(-1i * offset, 1i * offset));
          if (sample_2.inside.x >= 0f) {
            let dInside_2 = distance(pos, sample_2.inside * vec2f(size));
            if (dInside_2 < bestInsideDist) {
              bestInsideDist = dInside_2;
              bestInsideCoord = sample_2.inside;
            }
          }
          if (sample_2.outside.x >= 0f) {
            let dOutside_2 = distance(pos, sample_2.outside * vec2f(size));
            if (dOutside_2 < bestOutsideDist) {
              bestOutsideDist = dOutside_2;
              bestOutsideCoord = sample_2.outside;
            }
          }
        }
        {
          let sample_3 = sampleWithOffset(readView, vec2i(i32(x), i32(y)), vec2i(0i * offset, -1i * offset));
          if (sample_3.inside.x >= 0f) {
            let dInside_3 = distance(pos, sample_3.inside * vec2f(size));
            if (dInside_3 < bestInsideDist) {
              bestInsideDist = dInside_3;
              bestInsideCoord = sample_3.inside;
            }
          }
          if (sample_3.outside.x >= 0f) {
            let dOutside_3 = distance(pos, sample_3.outside * vec2f(size));
            if (dOutside_3 < bestOutsideDist) {
              bestOutsideDist = dOutside_3;
              bestOutsideCoord = sample_3.outside;
            }
          }
        }
        {
          let sample_4 = sampleWithOffset(readView, vec2i(i32(x), i32(y)), vec2i(0i * offset, 0i * offset));
          if (sample_4.inside.x >= 0f) {
            let dInside_4 = distance(pos, sample_4.inside * vec2f(size));
            if (dInside_4 < bestInsideDist) {
              bestInsideDist = dInside_4;
              bestInsideCoord = sample_4.inside;
            }
          }
          if (sample_4.outside.x >= 0f) {
            let dOutside_4 = distance(pos, sample_4.outside * vec2f(size));
            if (dOutside_4 < bestOutsideDist) {
              bestOutsideDist = dOutside_4;
              bestOutsideCoord = sample_4.outside;
            }
          }
        }
        {
          let sample_5 = sampleWithOffset(readView, vec2i(i32(x), i32(y)), vec2i(0i * offset, 1i * offset));
          if (sample_5.inside.x >= 0f) {
            let dInside_5 = distance(pos, sample_5.inside * vec2f(size));
            if (dInside_5 < bestInsideDist) {
              bestInsideDist = dInside_5;
              bestInsideCoord = sample_5.inside;
            }
          }
          if (sample_5.outside.x >= 0f) {
            let dOutside_5 = distance(pos, sample_5.outside * vec2f(size));
            if (dOutside_5 < bestOutsideDist) {
              bestOutsideDist = dOutside_5;
              bestOutsideCoord = sample_5.outside;
            }
          }
        }
        {
          let sample_6 = sampleWithOffset(readView, vec2i(i32(x), i32(y)), vec2i(1i * offset, -1i * offset));
          if (sample_6.inside.x >= 0f) {
            let dInside_6 = distance(pos, sample_6.inside * vec2f(size));
            if (dInside_6 < bestInsideDist) {
              bestInsideDist = dInside_6;
              bestInsideCoord = sample_6.inside;
            }
          }
          if (sample_6.outside.x >= 0f) {
            let dOutside_6 = distance(pos, sample_6.outside * vec2f(size));
            if (dOutside_6 < bestOutsideDist) {
              bestOutsideDist = dOutside_6;
              bestOutsideCoord = sample_6.outside;
            }
          }
        }
        {
          let sample_7 = sampleWithOffset(readView, vec2i(i32(x), i32(y)), vec2i(1i * offset, 0i * offset));
          if (sample_7.inside.x >= 0f) {
            let dInside_7 = distance(pos, sample_7.inside * vec2f(size));
            if (dInside_7 < bestInsideDist) {
              bestInsideDist = dInside_7;
              bestInsideCoord = sample_7.inside;
            }
          }
          if (sample_7.outside.x >= 0f) {
            let dOutside_7 = distance(pos, sample_7.outside * vec2f(size));
            if (dOutside_7 < bestOutsideDist) {
              bestOutsideDist = dOutside_7;
              bestOutsideCoord = sample_7.outside;
            }
          }
        }
        {
          let sample_8 = sampleWithOffset(readView, vec2i(i32(x), i32(y)), vec2i(1i * offset, 1i * offset));
          if (sample_8.inside.x >= 0f) {
            let dInside_8 = distance(pos, sample_8.inside * vec2f(size));
            if (dInside_8 < bestInsideDist) {
              bestInsideDist = dInside_8;
              bestInsideCoord = sample_8.inside;
            }
          }
          if (sample_8.outside.x >= 0f) {
            let dOutside_8 = distance(pos, sample_8.outside * vec2f(size));
            if (dOutside_8 < bestOutsideDist) {
              bestOutsideDist = dOutside_8;
              bestOutsideCoord = sample_8.outside;
            }
          }
        }
        textureStore(writeView, vec2i(i32(x), i32(y)), vec4f(bestInsideCoord, bestOutsideCoord));
      }

      @compute @workgroup_size(16, 16) fn mainCompute(@builtin(global_invocation_id) id: vec3u) {
        if (any(id >= sizeUniform)) {
          return;
        }
        wrappedCallback(id.x, id.y, id.z);
      }

      @group(0) @binding(0) var<uniform> sizeUniform: vec3u;

      @group(1) @binding(1) var readView: texture_storage_2d<rgba16float, read>;

      @group(2) @binding(0) var distTexture: texture_storage_2d<rgba16float, write>;

      fn wrappedCallback(x: u32, y: u32, _arg_2: u32) {
        let pos = vec2f(f32(x), f32(y));
        let size = textureDimensions(readView);
        let texel = textureLoad(readView, vec2i(i32(x), i32(y)));
        let insideCoord = texel.xy;
        let outsideCoord = texel.zw;
        var insideDist = 3.4028234663852886e+38f;
        var outsideDist = 3.4028234663852886e+38f;
        if (insideCoord.x >= 0f) {
          insideDist = distance(pos, insideCoord * vec2f(size));
        }
        if (outsideCoord.x >= 0f) {
          outsideDist = distance(pos, outsideCoord * vec2f(size));
        }
        let signedDist = insideDist - outsideDist;
        textureStore(distTexture, vec2i(i32(x), i32(y)), vec4f(signedDist, 0f, 0f, 0f));
      }

      @compute @workgroup_size(16, 16) fn mainCompute(@builtin(global_invocation_id) id: vec3u) {
        if (any(id >= sizeUniform)) {
          return;
        }
        wrappedCallback(id.x, id.y, id.z);
      }

      struct fullScreenTriangle_Output {
        @builtin(position) pos: vec4f,
        @location(0) uv: vec2f,
      }

      @vertex fn fullScreenTriangle(@builtin(vertex_index) vertexIndex: u32) -> fullScreenTriangle_Output {
        const pos = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
        const uv = array<vec2f, 3>(vec2f(0, 1), vec2f(2, 1), vec2f(0, -1));

        return fullScreenTriangle_Output(vec4f(pos[vertexIndex], 0, 1), uv[vertexIndex]);
      }

      @group(1) @binding(0) var distTexture: texture_2d<f32>;

      @group(1) @binding(1) var sampler_1: sampler;

      struct VisualizationParams {
        showInside: u32,
        showOutside: u32,
      }

      @group(0) @binding(0) var<uniform> paramsUniform: VisualizationParams;

      const outsideGradient = array<vec3f, 5>(vec3f(0.05000000074505806, 0.05000000074505806, 0.15000000596046448), vec3f(0.20000000298023224, 0.10000000149011612, 0.4000000059604645), vec3f(0.6000000238418579, 0.20000000298023224, 0.5), vec3f(0.949999988079071, 0.5, 0.30000001192092896), vec3f(1, 0.949999988079071, 0.800000011920929));

      const insideGradient = array<vec3f, 5>(vec3f(0.05000000074505806, 0.05000000074505806, 0.15000000596046448), vec3f(0.10000000149011612, 0.20000000298023224, 0.30000001192092896), vec3f(0.20000000298023224, 0.44999998807907104, 0.550000011920929), vec3f(0.4000000059604645, 0.75, 0.699999988079071), vec3f(0.8999999761581421, 1, 0.949999988079071));

      struct distanceFrag_Input {
        @location(0) uv: vec2f,
      }

      @fragment fn distanceFrag(_arg_0: distanceFrag_Input) -> @location(0) vec4f {
        let size = textureDimensions(distTexture);
        var dist = textureSample(distTexture, sampler_1, _arg_0.uv).x;
        if (paramsUniform.showInside == 0u && dist < 0f) {
          dist = 0f;
        }
        if (paramsUniform.showOutside == 0u && dist > 0f) {
          dist = 0f;
        }
        let unsigned = abs(dist);
        let maxDist = f32(max(size.x, size.y)) * 0.25f;
        let t = saturate(unsigned / maxDist);
        let gradientPos = t * 4f;
        let idx = u32(gradientPos);
        let frac = fract(gradientPos);
        let outsideBase = mix(outsideGradient[min(idx, 4u)], outsideGradient[min(idx + 1u, 4u)], frac);
        let insideBase = mix(insideGradient[min(idx, 4u)], insideGradient[min(idx + 1u, 4u)], frac);
        var baseColor = outsideBase;
        if (dist < 0f) {
          baseColor = insideBase;
        }
        let contourFreq = maxDist / 12f;
        let contour = smoothstep(0f, 0.15f, abs(fract(unsigned / contourFreq) - 0.5f));
        let color = baseColor * (0.7f + 0.3f * contour);
        return vec4f(color, 1f);
      }"
    `);
  });
});
