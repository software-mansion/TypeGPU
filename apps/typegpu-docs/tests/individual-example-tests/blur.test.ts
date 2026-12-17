/**
 * @vitest-environment jsdom
 */

import { describe, expect } from 'vitest';
import { it } from 'typegpu-testing-utility';
import { runExampleTest, setupCommonMocks } from './utils/baseTest.ts';
import { mockCreateImageBitmap, mockImageLoading } from './utils/commonMocks.ts';

describe('blur example', () => {
  setupCommonMocks();

  it('should produce valid code', async ({ device }) => {
    const shaderCodes = await runExampleTest(
      {
        category: 'image-processing',
        name: 'blur',
        setupMocks: () => {
          mockImageLoading();
          mockCreateImageBitmap();
        },
        expectedCalls: 2,
      },
      device,
    );

    expect(shaderCodes).toMatchInlineSnapshot(`
      "struct Settings {
        filterDim: i32,
        blockDim: u32,
      }

      @group(0) @binding(0) var<uniform> settingsUniform: Settings;

      @group(1) @binding(1) var inTexture: texture_2d<f32>;

      @group(1) @binding(0) var<uniform> flip: u32;

      var<workgroup> tileData: array<array<vec3f, 128>, 4>;

      @group(0) @binding(1) var sampler_1: sampler;

      @group(1) @binding(2) var outTexture: texture_storage_2d<rgba8unorm, write>;

      @compute @workgroup_size(32) fn computeFn(@builtin(workgroup_id) wid: vec3u, @builtin(local_invocation_id) lid: vec3u) {
        let settings = &settingsUniform;
        let filterOffset = i32(f32((*settings).filterDim - 1i) / 2f);
        let dims = vec2i(textureDimensions(inTexture));
        let baseIndex = vec2i(wid.xy * vec2u((*settings).blockDim, 4u) + lid.xy * vec2u(4, 1)) - vec2i(filterOffset, 0i);
        {
          var loadIndex = baseIndex + vec2i();
          if (flip != 0u) {
            loadIndex = loadIndex.yx;
          }
          tileData[0][lid.x * 4u + 0u] = textureSampleLevel(inTexture, sampler_1, (vec2f(loadIndex) + vec2f(0.5)) / vec2f(dims), 0).rgb;
        }
        {
          var loadIndex_1 = baseIndex + vec2i(1, 0);
          if (flip != 0u) {
            loadIndex_1 = loadIndex_1.yx;
          }
          tileData[0][lid.x * 4u + 1u] = textureSampleLevel(inTexture, sampler_1, (vec2f(loadIndex_1) + vec2f(0.5)) / vec2f(dims), 0).rgb;
        }
        {
          var loadIndex_2 = baseIndex + vec2i(2, 0);
          if (flip != 0u) {
            loadIndex_2 = loadIndex_2.yx;
          }
          tileData[0][lid.x * 4u + 2u] = textureSampleLevel(inTexture, sampler_1, (vec2f(loadIndex_2) + vec2f(0.5)) / vec2f(dims), 0).rgb;
        }
        {
          var loadIndex_3 = baseIndex + vec2i(3, 0);
          if (flip != 0u) {
            loadIndex_3 = loadIndex_3.yx;
          }
          tileData[0][lid.x * 4u + 3u] = textureSampleLevel(inTexture, sampler_1, (vec2f(loadIndex_3) + vec2f(0.5)) / vec2f(dims), 0).rgb;
        }
        {
          var loadIndex_4 = baseIndex + vec2i(0, 1);
          if (flip != 0u) {
            loadIndex_4 = loadIndex_4.yx;
          }
          tileData[1][lid.x * 4u + 0u] = textureSampleLevel(inTexture, sampler_1, (vec2f(loadIndex_4) + vec2f(0.5)) / vec2f(dims), 0).rgb;
        }
        {
          var loadIndex_5 = baseIndex + vec2i(1);
          if (flip != 0u) {
            loadIndex_5 = loadIndex_5.yx;
          }
          tileData[1][lid.x * 4u + 1u] = textureSampleLevel(inTexture, sampler_1, (vec2f(loadIndex_5) + vec2f(0.5)) / vec2f(dims), 0).rgb;
        }
        {
          var loadIndex_6 = baseIndex + vec2i(2, 1);
          if (flip != 0u) {
            loadIndex_6 = loadIndex_6.yx;
          }
          tileData[1][lid.x * 4u + 2u] = textureSampleLevel(inTexture, sampler_1, (vec2f(loadIndex_6) + vec2f(0.5)) / vec2f(dims), 0).rgb;
        }
        {
          var loadIndex_7 = baseIndex + vec2i(3, 1);
          if (flip != 0u) {
            loadIndex_7 = loadIndex_7.yx;
          }
          tileData[1][lid.x * 4u + 3u] = textureSampleLevel(inTexture, sampler_1, (vec2f(loadIndex_7) + vec2f(0.5)) / vec2f(dims), 0).rgb;
        }
        {
          var loadIndex_8 = baseIndex + vec2i(0, 2);
          if (flip != 0u) {
            loadIndex_8 = loadIndex_8.yx;
          }
          tileData[2][lid.x * 4u + 0u] = textureSampleLevel(inTexture, sampler_1, (vec2f(loadIndex_8) + vec2f(0.5)) / vec2f(dims), 0).rgb;
        }
        {
          var loadIndex_9 = baseIndex + vec2i(1, 2);
          if (flip != 0u) {
            loadIndex_9 = loadIndex_9.yx;
          }
          tileData[2][lid.x * 4u + 1u] = textureSampleLevel(inTexture, sampler_1, (vec2f(loadIndex_9) + vec2f(0.5)) / vec2f(dims), 0).rgb;
        }
        {
          var loadIndex_10 = baseIndex + vec2i(2);
          if (flip != 0u) {
            loadIndex_10 = loadIndex_10.yx;
          }
          tileData[2][lid.x * 4u + 2u] = textureSampleLevel(inTexture, sampler_1, (vec2f(loadIndex_10) + vec2f(0.5)) / vec2f(dims), 0).rgb;
        }
        {
          var loadIndex_11 = baseIndex + vec2i(3, 2);
          if (flip != 0u) {
            loadIndex_11 = loadIndex_11.yx;
          }
          tileData[2][lid.x * 4u + 3u] = textureSampleLevel(inTexture, sampler_1, (vec2f(loadIndex_11) + vec2f(0.5)) / vec2f(dims), 0).rgb;
        }
        {
          var loadIndex_12 = baseIndex + vec2i(0, 3);
          if (flip != 0u) {
            loadIndex_12 = loadIndex_12.yx;
          }
          tileData[3][lid.x * 4u + 0u] = textureSampleLevel(inTexture, sampler_1, (vec2f(loadIndex_12) + vec2f(0.5)) / vec2f(dims), 0).rgb;
        }
        {
          var loadIndex_13 = baseIndex + vec2i(1, 3);
          if (flip != 0u) {
            loadIndex_13 = loadIndex_13.yx;
          }
          tileData[3][lid.x * 4u + 1u] = textureSampleLevel(inTexture, sampler_1, (vec2f(loadIndex_13) + vec2f(0.5)) / vec2f(dims), 0).rgb;
        }
        {
          var loadIndex_14 = baseIndex + vec2i(2, 3);
          if (flip != 0u) {
            loadIndex_14 = loadIndex_14.yx;
          }
          tileData[3][lid.x * 4u + 2u] = textureSampleLevel(inTexture, sampler_1, (vec2f(loadIndex_14) + vec2f(0.5)) / vec2f(dims), 0).rgb;
        }
        {
          var loadIndex_15 = baseIndex + vec2i(3);
          if (flip != 0u) {
            loadIndex_15 = loadIndex_15.yx;
          }
          tileData[3][lid.x * 4u + 3u] = textureSampleLevel(inTexture, sampler_1, (vec2f(loadIndex_15) + vec2f(0.5)) / vec2f(dims), 0).rgb;
        }
        workgroupBarrier();
        {
          var writeIndex = baseIndex + vec2i();
          if (flip != 0u) {
            writeIndex = writeIndex.yx;
          }
          let center = i32(4u * lid.x) + 0i;
          if (center >= filterOffset && center < 128i - filterOffset && all(writeIndex < dims)) {
            var acc = vec3f();
            for (var f = 0; f < (*settings).filterDim; f++) {
              let i = center + f - filterOffset;
              acc = acc + tileData[0][i] * (1f / f32((*settings).filterDim));
            }
            textureStore(outTexture, writeIndex, vec4f(acc, 1f));
          }
        }
        {
          var writeIndex_1 = baseIndex + vec2i(1, 0);
          if (flip != 0u) {
            writeIndex_1 = writeIndex_1.yx;
          }
          let center_1 = i32(4u * lid.x) + 1i;
          if (center_1 >= filterOffset && center_1 < 128i - filterOffset && all(writeIndex_1 < dims)) {
            var acc_1 = vec3f();
            for (var f_1 = 0; f_1 < (*settings).filterDim; f_1++) {
              let i_1 = center_1 + f_1 - filterOffset;
              acc_1 = acc_1 + tileData[0][i_1] * (1f / f32((*settings).filterDim));
            }
            textureStore(outTexture, writeIndex_1, vec4f(acc_1, 1f));
          }
        }
        {
          var writeIndex_2 = baseIndex + vec2i(2, 0);
          if (flip != 0u) {
            writeIndex_2 = writeIndex_2.yx;
          }
          let center_2 = i32(4u * lid.x) + 2i;
          if (center_2 >= filterOffset && center_2 < 128i - filterOffset && all(writeIndex_2 < dims)) {
            var acc_2 = vec3f();
            for (var f_2 = 0; f_2 < (*settings).filterDim; f_2++) {
              let i_2 = center_2 + f_2 - filterOffset;
              acc_2 = acc_2 + tileData[0][i_2] * (1f / f32((*settings).filterDim));
            }
            textureStore(outTexture, writeIndex_2, vec4f(acc_2, 1f));
          }
        }
        {
          var writeIndex_3 = baseIndex + vec2i(3, 0);
          if (flip != 0u) {
            writeIndex_3 = writeIndex_3.yx;
          }
          let center_3 = i32(4u * lid.x) + 3i;
          if (center_3 >= filterOffset && center_3 < 128i - filterOffset && all(writeIndex_3 < dims)) {
            var acc_3 = vec3f();
            for (var f_3 = 0; f_3 < (*settings).filterDim; f_3++) {
              let i_3 = center_3 + f_3 - filterOffset;
              acc_3 = acc_3 + tileData[0][i_3] * (1f / f32((*settings).filterDim));
            }
            textureStore(outTexture, writeIndex_3, vec4f(acc_3, 1f));
          }
        }
        {
          var writeIndex_4 = baseIndex + vec2i(0, 1);
          if (flip != 0u) {
            writeIndex_4 = writeIndex_4.yx;
          }
          let center_4 = i32(4u * lid.x) + 0i;
          if (center_4 >= filterOffset && center_4 < 128i - filterOffset && all(writeIndex_4 < dims)) {
            var acc_4 = vec3f();
            for (var f_4 = 0; f_4 < (*settings).filterDim; f_4++) {
              let i_4 = center_4 + f_4 - filterOffset;
              acc_4 = acc_4 + tileData[1][i_4] * (1f / f32((*settings).filterDim));
            }
            textureStore(outTexture, writeIndex_4, vec4f(acc_4, 1f));
          }
        }
        {
          var writeIndex_5 = baseIndex + vec2i(1);
          if (flip != 0u) {
            writeIndex_5 = writeIndex_5.yx;
          }
          let center_5 = i32(4u * lid.x) + 1i;
          if (center_5 >= filterOffset && center_5 < 128i - filterOffset && all(writeIndex_5 < dims)) {
            var acc_5 = vec3f();
            for (var f_5 = 0; f_5 < (*settings).filterDim; f_5++) {
              let i_5 = center_5 + f_5 - filterOffset;
              acc_5 = acc_5 + tileData[1][i_5] * (1f / f32((*settings).filterDim));
            }
            textureStore(outTexture, writeIndex_5, vec4f(acc_5, 1f));
          }
        }
        {
          var writeIndex_6 = baseIndex + vec2i(2, 1);
          if (flip != 0u) {
            writeIndex_6 = writeIndex_6.yx;
          }
          let center_6 = i32(4u * lid.x) + 2i;
          if (center_6 >= filterOffset && center_6 < 128i - filterOffset && all(writeIndex_6 < dims)) {
            var acc_6 = vec3f();
            for (var f_6 = 0; f_6 < (*settings).filterDim; f_6++) {
              let i_6 = center_6 + f_6 - filterOffset;
              acc_6 = acc_6 + tileData[1][i_6] * (1f / f32((*settings).filterDim));
            }
            textureStore(outTexture, writeIndex_6, vec4f(acc_6, 1f));
          }
        }
        {
          var writeIndex_7 = baseIndex + vec2i(3, 1);
          if (flip != 0u) {
            writeIndex_7 = writeIndex_7.yx;
          }
          let center_7 = i32(4u * lid.x) + 3i;
          if (center_7 >= filterOffset && center_7 < 128i - filterOffset && all(writeIndex_7 < dims)) {
            var acc_7 = vec3f();
            for (var f_7 = 0; f_7 < (*settings).filterDim; f_7++) {
              let i_7 = center_7 + f_7 - filterOffset;
              acc_7 = acc_7 + tileData[1][i_7] * (1f / f32((*settings).filterDim));
            }
            textureStore(outTexture, writeIndex_7, vec4f(acc_7, 1f));
          }
        }
        {
          var writeIndex_8 = baseIndex + vec2i(0, 2);
          if (flip != 0u) {
            writeIndex_8 = writeIndex_8.yx;
          }
          let center_8 = i32(4u * lid.x) + 0i;
          if (center_8 >= filterOffset && center_8 < 128i - filterOffset && all(writeIndex_8 < dims)) {
            var acc_8 = vec3f();
            for (var f_8 = 0; f_8 < (*settings).filterDim; f_8++) {
              let i_8 = center_8 + f_8 - filterOffset;
              acc_8 = acc_8 + tileData[2][i_8] * (1f / f32((*settings).filterDim));
            }
            textureStore(outTexture, writeIndex_8, vec4f(acc_8, 1f));
          }
        }
        {
          var writeIndex_9 = baseIndex + vec2i(1, 2);
          if (flip != 0u) {
            writeIndex_9 = writeIndex_9.yx;
          }
          let center_9 = i32(4u * lid.x) + 1i;
          if (center_9 >= filterOffset && center_9 < 128i - filterOffset && all(writeIndex_9 < dims)) {
            var acc_9 = vec3f();
            for (var f_9 = 0; f_9 < (*settings).filterDim; f_9++) {
              let i_9 = center_9 + f_9 - filterOffset;
              acc_9 = acc_9 + tileData[2][i_9] * (1f / f32((*settings).filterDim));
            }
            textureStore(outTexture, writeIndex_9, vec4f(acc_9, 1f));
          }
        }
        {
          var writeIndex_10 = baseIndex + vec2i(2);
          if (flip != 0u) {
            writeIndex_10 = writeIndex_10.yx;
          }
          let center_10 = i32(4u * lid.x) + 2i;
          if (center_10 >= filterOffset && center_10 < 128i - filterOffset && all(writeIndex_10 < dims)) {
            var acc_10 = vec3f();
            for (var f_10 = 0; f_10 < (*settings).filterDim; f_10++) {
              let i_10 = center_10 + f_10 - filterOffset;
              acc_10 = acc_10 + tileData[2][i_10] * (1f / f32((*settings).filterDim));
            }
            textureStore(outTexture, writeIndex_10, vec4f(acc_10, 1f));
          }
        }
        {
          var writeIndex_11 = baseIndex + vec2i(3, 2);
          if (flip != 0u) {
            writeIndex_11 = writeIndex_11.yx;
          }
          let center_11 = i32(4u * lid.x) + 3i;
          if (center_11 >= filterOffset && center_11 < 128i - filterOffset && all(writeIndex_11 < dims)) {
            var acc_11 = vec3f();
            for (var f_11 = 0; f_11 < (*settings).filterDim; f_11++) {
              let i_11 = center_11 + f_11 - filterOffset;
              acc_11 = acc_11 + tileData[2][i_11] * (1f / f32((*settings).filterDim));
            }
            textureStore(outTexture, writeIndex_11, vec4f(acc_11, 1f));
          }
        }
        {
          var writeIndex_12 = baseIndex + vec2i(0, 3);
          if (flip != 0u) {
            writeIndex_12 = writeIndex_12.yx;
          }
          let center_12 = i32(4u * lid.x) + 0i;
          if (center_12 >= filterOffset && center_12 < 128i - filterOffset && all(writeIndex_12 < dims)) {
            var acc_12 = vec3f();
            for (var f_12 = 0; f_12 < (*settings).filterDim; f_12++) {
              let i_12 = center_12 + f_12 - filterOffset;
              acc_12 = acc_12 + tileData[3][i_12] * (1f / f32((*settings).filterDim));
            }
            textureStore(outTexture, writeIndex_12, vec4f(acc_12, 1f));
          }
        }
        {
          var writeIndex_13 = baseIndex + vec2i(1, 3);
          if (flip != 0u) {
            writeIndex_13 = writeIndex_13.yx;
          }
          let center_13 = i32(4u * lid.x) + 1i;
          if (center_13 >= filterOffset && center_13 < 128i - filterOffset && all(writeIndex_13 < dims)) {
            var acc_13 = vec3f();
            for (var f_13 = 0; f_13 < (*settings).filterDim; f_13++) {
              let i_13 = center_13 + f_13 - filterOffset;
              acc_13 = acc_13 + tileData[3][i_13] * (1f / f32((*settings).filterDim));
            }
            textureStore(outTexture, writeIndex_13, vec4f(acc_13, 1f));
          }
        }
        {
          var writeIndex_14 = baseIndex + vec2i(2, 3);
          if (flip != 0u) {
            writeIndex_14 = writeIndex_14.yx;
          }
          let center_14 = i32(4u * lid.x) + 2i;
          if (center_14 >= filterOffset && center_14 < 128i - filterOffset && all(writeIndex_14 < dims)) {
            var acc_14 = vec3f();
            for (var f_14 = 0; f_14 < (*settings).filterDim; f_14++) {
              let i_14 = center_14 + f_14 - filterOffset;
              acc_14 = acc_14 + tileData[3][i_14] * (1f / f32((*settings).filterDim));
            }
            textureStore(outTexture, writeIndex_14, vec4f(acc_14, 1f));
          }
        }
        {
          var writeIndex_15 = baseIndex + vec2i(3);
          if (flip != 0u) {
            writeIndex_15 = writeIndex_15.yx;
          }
          let center_15 = i32(4u * lid.x) + 3i;
          if (center_15 >= filterOffset && center_15 < 128i - filterOffset && all(writeIndex_15 < dims)) {
            var acc_15 = vec3f();
            for (var f_15 = 0; f_15 < (*settings).filterDim; f_15++) {
              let i_15 = center_15 + f_15 - filterOffset;
              acc_15 = acc_15 + tileData[3][i_15] * (1f / f32((*settings).filterDim));
            }
            textureStore(outTexture, writeIndex_15, vec4f(acc_15, 1f));
          }
        }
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

      @group(0) @binding(0) var renderView: texture_2d<f32>;

      @group(0) @binding(1) var sampler_1: sampler;

      struct renderFragment_Input {
        @location(0) uv: vec2f,
      }

      @fragment fn renderFragment(input: renderFragment_Input) -> @location(0) vec4f {
        return textureSample(renderView, sampler_1, input.uv);
      }"
    `);
  });
});
