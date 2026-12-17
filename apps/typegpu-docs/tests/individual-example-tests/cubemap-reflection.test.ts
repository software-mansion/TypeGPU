/**
 * @vitest-environment jsdom
 */

import { describe, expect } from 'vitest';
import { it } from 'typegpu-testing-utility';
import { runExampleTest, setupCommonMocks } from './utils/baseTest.ts';
import {
  mockCreateImageBitmap,
  mockImageLoading,
  mockResizeObserver,
} from './utils/commonMocks.ts';

describe('cubemap reflection example', () => {
  setupCommonMocks();

  it('should produce valid code', async ({ device }) => {
    const shaderCodes = await runExampleTest(
      {
        category: 'rendering',
        name: 'cubemap-reflection',
        setupMocks: () => {
          mockImageLoading();
          mockCreateImageBitmap({ width: 2048, height: 2048 });
          mockResizeObserver();
        },
        expectedCalls: 3,
      },
      device,
    );

    expect(shaderCodes).toMatchInlineSnapshot(`
      "struct ComputeVertex {
        position: vec2u,
        normal: vec2u,
      }

      @group(0) @binding(0) var<storage, read> prevVertices: array<ComputeVertex>;

      @group(0) @binding(1) var<storage, read_write> nextVertices: array<ComputeVertex>;

      @group(0) @binding(2) var<uniform> smoothFlag: u32;

      fn unpackVec2u(packed: vec2u) -> vec4f {
        let xy = unpack2x16float(packed.x);
        let zw = unpack2x16float(packed.y);
        return vec4f(xy, zw);
      }

      fn calculateMidpoint(v1: vec4f, v2: vec4f) -> vec4f {
        return vec4f(0.5f * (v1.xyz + v2.xyz), 1f);
      }

      fn getAverageNormal(v1: vec4f, v2: vec4f, v3: vec4f) -> vec4f {
        let edge1 = v2.xyz - v1.xyz;
        let edge2 = v3.xyz - v1.xyz;
        return normalize(vec4f(cross(edge1, edge2), 0f));
      }

      fn packVec2u(toPack: vec4f) -> vec2u {
        let xy = pack2x16float(toPack.xy);
        let zw = pack2x16float(toPack.zw);
        return vec2u(xy, zw);
      }

      @compute @workgroup_size(256) fn computeFn(@builtin(global_invocation_id) gid: vec3u) {
        let prevVertices_1 = &prevVertices;
        let nextVertices_1 = &nextVertices;
        let smoothFlag_1 = smoothFlag;
        let triangleCount = u32(f32(arrayLength(prevVertices_1)) / 3f);
        let triangleIndex = gid.x + gid.y * 65535u;
        if (triangleIndex >= triangleCount) {
          return;
        }
        let baseIndexPrev = triangleIndex * 3u;
        let v1 = unpackVec2u((*prevVertices_1)[baseIndexPrev].position);
        let v2 = unpackVec2u((*prevVertices_1)[baseIndexPrev + 1u].position);
        let v3 = unpackVec2u((*prevVertices_1)[baseIndexPrev + 2u].position);
        let v12 = vec4f(normalize(calculateMidpoint(v1, v2).xyz), 1f);
        let v23 = vec4f(normalize(calculateMidpoint(v2, v3).xyz), 1f);
        let v31 = vec4f(normalize(calculateMidpoint(v3, v1).xyz), 1f);
        var newVertices = array<vec4f, 12>(v1, v12, v31, v2, v23, v12, v3, v31, v23, v12, v23, v31);
        let baseIndexNext = triangleIndex * 12u;
        {
          let reprojectedVertex = &newVertices[0];
          const triBase = 0;
          var normal = *reprojectedVertex;
          if (smoothFlag_1 == 0u) {
            normal = getAverageNormal(newVertices[triBase], newVertices[triBase + 1i], newVertices[triBase + 2i]);
          }
          let outIndex = baseIndexNext + 0u;
          let nextVertex = &(*nextVertices_1)[outIndex];
          (*nextVertex).position = packVec2u(*reprojectedVertex);
          (*nextVertex).normal = packVec2u(normal);
        }
        {
          let reprojectedVertex_1 = &newVertices[1];
          const triBase_1 = 0;
          var normal_1 = *reprojectedVertex_1;
          if (smoothFlag_1 == 0u) {
            normal_1 = getAverageNormal(newVertices[triBase_1], newVertices[triBase_1 + 1i], newVertices[triBase_1 + 2i]);
          }
          let outIndex_1 = baseIndexNext + 1u;
          let nextVertex_1 = &(*nextVertices_1)[outIndex_1];
          (*nextVertex_1).position = packVec2u(*reprojectedVertex_1);
          (*nextVertex_1).normal = packVec2u(normal_1);
        }
        {
          let reprojectedVertex_2 = &newVertices[2];
          const triBase_2 = 0;
          var normal_2 = *reprojectedVertex_2;
          if (smoothFlag_1 == 0u) {
            normal_2 = getAverageNormal(newVertices[triBase_2], newVertices[triBase_2 + 1i], newVertices[triBase_2 + 2i]);
          }
          let outIndex_2 = baseIndexNext + 2u;
          let nextVertex_2 = &(*nextVertices_1)[outIndex_2];
          (*nextVertex_2).position = packVec2u(*reprojectedVertex_2);
          (*nextVertex_2).normal = packVec2u(normal_2);
        }
        {
          let reprojectedVertex_3 = &newVertices[3];
          const triBase_3 = 3;
          var normal_3 = *reprojectedVertex_3;
          if (smoothFlag_1 == 0u) {
            normal_3 = getAverageNormal(newVertices[triBase_3], newVertices[triBase_3 + 1i], newVertices[triBase_3 + 2i]);
          }
          let outIndex_3 = baseIndexNext + 3u;
          let nextVertex_3 = &(*nextVertices_1)[outIndex_3];
          (*nextVertex_3).position = packVec2u(*reprojectedVertex_3);
          (*nextVertex_3).normal = packVec2u(normal_3);
        }
        {
          let reprojectedVertex_4 = &newVertices[4];
          const triBase_4 = 3;
          var normal_4 = *reprojectedVertex_4;
          if (smoothFlag_1 == 0u) {
            normal_4 = getAverageNormal(newVertices[triBase_4], newVertices[triBase_4 + 1i], newVertices[triBase_4 + 2i]);
          }
          let outIndex_4 = baseIndexNext + 4u;
          let nextVertex_4 = &(*nextVertices_1)[outIndex_4];
          (*nextVertex_4).position = packVec2u(*reprojectedVertex_4);
          (*nextVertex_4).normal = packVec2u(normal_4);
        }
        {
          let reprojectedVertex_5 = &newVertices[5];
          const triBase_5 = 3;
          var normal_5 = *reprojectedVertex_5;
          if (smoothFlag_1 == 0u) {
            normal_5 = getAverageNormal(newVertices[triBase_5], newVertices[triBase_5 + 1i], newVertices[triBase_5 + 2i]);
          }
          let outIndex_5 = baseIndexNext + 5u;
          let nextVertex_5 = &(*nextVertices_1)[outIndex_5];
          (*nextVertex_5).position = packVec2u(*reprojectedVertex_5);
          (*nextVertex_5).normal = packVec2u(normal_5);
        }
        {
          let reprojectedVertex_6 = &newVertices[6];
          const triBase_6 = 6;
          var normal_6 = *reprojectedVertex_6;
          if (smoothFlag_1 == 0u) {
            normal_6 = getAverageNormal(newVertices[triBase_6], newVertices[triBase_6 + 1i], newVertices[triBase_6 + 2i]);
          }
          let outIndex_6 = baseIndexNext + 6u;
          let nextVertex_6 = &(*nextVertices_1)[outIndex_6];
          (*nextVertex_6).position = packVec2u(*reprojectedVertex_6);
          (*nextVertex_6).normal = packVec2u(normal_6);
        }
        {
          let reprojectedVertex_7 = &newVertices[7];
          const triBase_7 = 6;
          var normal_7 = *reprojectedVertex_7;
          if (smoothFlag_1 == 0u) {
            normal_7 = getAverageNormal(newVertices[triBase_7], newVertices[triBase_7 + 1i], newVertices[triBase_7 + 2i]);
          }
          let outIndex_7 = baseIndexNext + 7u;
          let nextVertex_7 = &(*nextVertices_1)[outIndex_7];
          (*nextVertex_7).position = packVec2u(*reprojectedVertex_7);
          (*nextVertex_7).normal = packVec2u(normal_7);
        }
        {
          let reprojectedVertex_8 = &newVertices[8];
          const triBase_8 = 6;
          var normal_8 = *reprojectedVertex_8;
          if (smoothFlag_1 == 0u) {
            normal_8 = getAverageNormal(newVertices[triBase_8], newVertices[triBase_8 + 1i], newVertices[triBase_8 + 2i]);
          }
          let outIndex_8 = baseIndexNext + 8u;
          let nextVertex_8 = &(*nextVertices_1)[outIndex_8];
          (*nextVertex_8).position = packVec2u(*reprojectedVertex_8);
          (*nextVertex_8).normal = packVec2u(normal_8);
        }
        {
          let reprojectedVertex_9 = &newVertices[9];
          const triBase_9 = 9;
          var normal_9 = *reprojectedVertex_9;
          if (smoothFlag_1 == 0u) {
            normal_9 = getAverageNormal(newVertices[triBase_9], newVertices[triBase_9 + 1i], newVertices[triBase_9 + 2i]);
          }
          let outIndex_9 = baseIndexNext + 9u;
          let nextVertex_9 = &(*nextVertices_1)[outIndex_9];
          (*nextVertex_9).position = packVec2u(*reprojectedVertex_9);
          (*nextVertex_9).normal = packVec2u(normal_9);
        }
        {
          let reprojectedVertex_10 = &newVertices[10];
          const triBase_10 = 9;
          var normal_10 = *reprojectedVertex_10;
          if (smoothFlag_1 == 0u) {
            normal_10 = getAverageNormal(newVertices[triBase_10], newVertices[triBase_10 + 1i], newVertices[triBase_10 + 2i]);
          }
          let outIndex_10 = baseIndexNext + 10u;
          let nextVertex_10 = &(*nextVertices_1)[outIndex_10];
          (*nextVertex_10).position = packVec2u(*reprojectedVertex_10);
          (*nextVertex_10).normal = packVec2u(normal_10);
        }
        {
          let reprojectedVertex_11 = &newVertices[11];
          const triBase_11 = 9;
          var normal_11 = *reprojectedVertex_11;
          if (smoothFlag_1 == 0u) {
            normal_11 = getAverageNormal(newVertices[triBase_11], newVertices[triBase_11 + 1i], newVertices[triBase_11 + 2i]);
          }
          let outIndex_11 = baseIndexNext + 11u;
          let nextVertex_11 = &(*nextVertices_1)[outIndex_11];
          (*nextVertex_11).position = packVec2u(*reprojectedVertex_11);
          (*nextVertex_11).normal = packVec2u(normal_11);
        }
      }

      @group(1) @binding(0) var cubemap: texture_cube<f32>;

      @group(1) @binding(1) var texSampler: sampler;

      struct cubeFragmentFn_Input {
        @location(0) texCoord: vec3f,
      }

      @fragment fn cubeFragmentFn(input: cubeFragmentFn_Input) -> @location(0) vec4f {
        return textureSample(cubemap, texSampler, normalize(input.texCoord));
      }

      struct Camera {
        view: mat4x4f,
        projection: mat4x4f,
        position: vec4f,
      }

      @group(0) @binding(0) var<uniform> camera: Camera;

      struct cubeVertexFn_Output {
        @builtin(position) pos: vec4f,
        @location(0) texCoord: vec3f,
      }

      @vertex fn cubeVertexFn(@location(0) position: vec3f) -> cubeVertexFn_Output {
        let viewPos = (camera.view * vec4f(position.xyz, 0f)).xyz;
        return cubeVertexFn_Output(camera.projection * vec4f(viewPos, 1f), position.xyz);
      }

      struct DirectionalLight {
        direction: vec3f,
        color: vec3f,
        intensity: f32,
      }

      @group(0) @binding(1) var<uniform> light: DirectionalLight;

      struct Material {
        ambient: vec3f,
        diffuse: vec3f,
        specular: vec3f,
        shininess: f32,
        reflectivity: f32,
      }

      @group(0) @binding(2) var<uniform> material: Material;

      struct Camera {
        view: mat4x4f,
        projection: mat4x4f,
        position: vec4f,
      }

      @group(0) @binding(0) var<uniform> camera: Camera;

      @group(1) @binding(0) var cubemap: texture_cube<f32>;

      @group(1) @binding(1) var texSampler: sampler;

      struct fragmentFn_Input {
        @location(0) normal: vec4f,
        @location(1) worldPos: vec4f,
      }

      @fragment fn fragmentFn(input: fragmentFn_Input) -> @location(0) vec4f {
        let normalizedNormal = normalize(input.normal.xyz);
        let normalizedLightDir = normalize(light.direction);
        let ambientLight = material.ambient * light.color * light.intensity;
        let diffuseFactor = max(dot(normalizedNormal, normalizedLightDir), 0f);
        let diffuseLight = material.diffuse * light.color * light.intensity * diffuseFactor;
        let viewDirection = normalize(camera.position.xyz - input.worldPos.xyz);
        let reflectionDirection = reflect(-normalizedLightDir, normalizedNormal);
        let specularFactor = pow(max(dot(viewDirection, reflectionDirection), 0f), material.shininess);
        let specularLight = material.specular * light.color * light.intensity * specularFactor;
        let reflectionVector = reflect(-viewDirection, normalizedNormal);
        let environmentColor = textureSample(cubemap, texSampler, reflectionVector);
        let directLighting = ambientLight + (diffuseLight + specularLight);
        let finalColor = mix(directLighting, environmentColor.rgb, material.reflectivity);
        return vec4f(finalColor, 1f);
      }

      struct vertexFn_Output {
        @builtin(position) pos: vec4f,
        @location(0) normal: vec4f,
        @location(1) worldPos: vec4f,
      }

      @vertex fn vertexFn(@location(0) position: vec4f, @location(1) normal: vec4f) -> vertexFn_Output {
        return vertexFn_Output(camera.projection * (camera.view * position), normal, position);
      }"
    `);
  });
});
