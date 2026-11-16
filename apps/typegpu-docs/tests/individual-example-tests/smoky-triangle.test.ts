/**
 * @vitest-environment jsdom
 */

import { describe, expect } from 'vitest';
import { it } from 'typegpu-testing-utility';
import { runExampleTest, setupCommonMocks } from './utils/baseTest.ts';

describe('smoky triangle', () => {
  setupCommonMocks();

  it('should produce valid code', async ({ device }) => {
    const shaderCodes = await runExampleTest(
      {
        category: 'rendering',
        name: 'smoky-triangle',
        expectedCalls: 2,
      },
      device,
    );

    expect(shaderCodes).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> sizeUniform: vec3u;

      @group(1) @binding(0) var<uniform> size_1: vec4u;

      @group(1) @binding(1) var<storage, read_write> memory: array<vec3f>;

      fn hash(value: u32) -> u32 {
        {
          var x = (value ^ (value >> 17u));
          x *= 3982152891u;
          x ^= (x >> 11u);
          x *= 2890668881u;
          x ^= (x >> 15u);
          x *= 830770091u;
          x ^= (x >> 14u);
          return x;
        }
      }

      fn scrambleSeed3(value: vec3f) -> vec3u {
        let u32Value = bitcast<vec3u>(value);
        return vec3u(hash((u32Value.x ^ 1253408251u)), hash((u32Value.y ^ 2900286023u)), hash((u32Value.z ^ 3164612939u)));
      }

      fn rotl(x: u32, k: u32) -> u32 {
        return ((x << k) | (x >> (32u - k)));
      }

      var<private> gpuSeed: vec2u;

      fn seed3(value: vec3f) {
        let scrambled = scrambleSeed3(value);
        let newSeed = vec2u(hash((scrambled.x ^ rotl(scrambled.z, 16u))), hash((rotl(scrambled.y, 16u) ^ scrambled.z)));
        gpuSeed = newSeed;
      }

      fn randSeed3(seed: vec3f) {
        seed3(seed);
      }

      fn next() -> u32 {
        {
          let s0 = gpuSeed.x;
          var s1 = gpuSeed.y;
          s1 ^= s0;
          gpuSeed.x = ((rotl(s0, 26u) ^ s1) ^ (s1 << 9u));
          gpuSeed.y = rotl(s1, 13u);
          return (rotl((gpuSeed.x * 2654435771u), 5u) * 5u);
        }
      }

      fn u32To01F32(value: u32) -> f32 {
        let mantissa = (value & 8388607u);
        let bits = (1065353216u | mantissa);
        let f = bitcast<f32>(bits);
        return (f - 1f);
      }

      fn sample() -> f32 {
        let r = next();
        return u32To01F32(r);
      }

      fn randOnUnitSphere() -> vec3f {
        let z = ((2f * sample()) - 1f);
        let oneMinusZSq = sqrt((1f - (z * z)));
        let theta = (6.283185307179586f * sample());
        let x = (cos(theta) * oneMinusZSq);
        let y = (sin(theta) * oneMinusZSq);
        return vec3f(x, y, z);
      }

      fn computeJunctionGradient(pos: vec3i) -> vec3f {
        randSeed3((1e-3f * vec3f(pos)));
        return randOnUnitSphere();
      }

      fn fill(x: u32, y: u32, z: u32) {
        let size = (&size_1);
        let idx = ((x + (y * (*size).x)) + ((z * (*size).x) * (*size).y));
        memory[idx] = computeJunctionGradient(vec3i(i32(x), i32(y), i32(z)));
      }

      @compute @workgroup_size(8, 8, 4) fn mainCompute(@builtin(global_invocation_id) id: vec3u) {
        if (any(id >= sizeUniform)) {
          return;
        }
        fill(id.x, id.y, id.z);
      }

      const positions: array<vec2f, 3> = array<vec2f, 3>(vec2f(0, 0.800000011920929), vec2f(-0.800000011920929), vec2f(0.800000011920929, -0.800000011920929));

      const uvs: array<vec2f, 3> = array<vec2f, 3>(vec2f(0.5, 1), vec2f(), vec2f(1, 0));

      struct VertexOut {
        @builtin(position) position: vec4f,
        @location(0) uv: vec2f,
      }

      struct VertexIn {
        @builtin(vertex_index) vertexIndex: u32,
      }

      @vertex fn vertex(_arg_0: VertexIn) -> VertexOut {
        return VertexOut(vec4f(positions[_arg_0.vertexIndex], 0f, 1f), uvs[_arg_0.vertexIndex]);
      }

      struct Params {
        fromColor: vec3f,
        toColor: vec3f,
        intensity: f32,
        polarCoords: u32,
        squashed: u32,
        sharpness: f32,
        distortion: f32,
        time: f32,
        grainSeed: f32,
      }

      @group(0) @binding(0) var<uniform> paramsUniform: Params;

      struct PackedUniform {
        perlin3dCacheSize: vec4u,
      }

      @group(0) @binding(1) var<uniform> packedUniform: PackedUniform;

      @group(0) @binding(2) var<storage, read> perlin3dCacheMemory: array<vec3f, 32768>;

      fn getJunctionGradient(pos: vec3i) -> vec3f {
        let size = vec3i(packedUniform.perlin3dCacheSize.xyz);
        let x = (((pos.x % size.x) + size.x) % size.x);
        let y = (((pos.y % size.y) + size.y) % size.y);
        let z = (((pos.z % size.z) + size.z) % size.z);
        return perlin3dCacheMemory[((x + (y * size.x)) + ((z * size.x) * size.y))];
      }

      fn dotProdGrid(pos: vec3f, junction: vec3f) -> f32 {
        let relative = (pos - junction);
        let gridVector = getJunctionGradient(vec3i(junction));
        return dot(relative, gridVector);
      }

      fn quinticInterpolation(t: vec3f) -> vec3f {
        return (((t * t) * t) * ((t * ((t * 6f) - 15f)) + 10f));
      }

      fn sample(pos: vec3f) -> f32 {
        let minJunction = floor(pos);
        let xyz = dotProdGrid(pos, minJunction);
        let xyZ = dotProdGrid(pos, (minJunction + vec3f(0, 0, 1)));
        let xYz = dotProdGrid(pos, (minJunction + vec3f(0, 1, 0)));
        let xYZ = dotProdGrid(pos, (minJunction + vec3f(0, 1, 1)));
        let Xyz = dotProdGrid(pos, (minJunction + vec3f(1, 0, 0)));
        let XyZ = dotProdGrid(pos, (minJunction + vec3f(1, 0, 1)));
        let XYz = dotProdGrid(pos, (minJunction + vec3f(1, 1, 0)));
        let XYZ = dotProdGrid(pos, (minJunction + vec3f(1)));
        let partial = (pos - minJunction);
        let smoothPartial = quinticInterpolation(partial);
        let xy = mix(xyz, xyZ, smoothPartial.z);
        let xY = mix(xYz, xYZ, smoothPartial.z);
        let Xy = mix(Xyz, XyZ, smoothPartial.z);
        let XY = mix(XYz, XYZ, smoothPartial.z);
        let x = mix(xy, xY, smoothPartial.y);
        let X = mix(Xy, XY, smoothPartial.y);
        return mix(x, X, smoothPartial.x);
      }

      fn tanhVec(v: vec2f) -> vec2f {
        let len = length(v);
        let tanh_1 = tanh(len);
        return ((v / len) * tanh_1);
      }

      fn getGradientColor(ratio: f32) -> vec3f {
        let p = (&paramsUniform);
        let fromColor = ((*p).fromColor * (*p).intensity);
        let toColor = ((*p).toColor * (*p).intensity);
        if (((*p).squashed == 1u)) {
          return mix(fromColor, toColor, smoothstep(0.1f, 0.9f, ratio));
        }
        return mix(fromColor, toColor, ratio);
      }

      fn grain(color: vec3f, uv: vec2f) -> vec3f {
        return (color + (sample(vec3f((uv * 200f), paramsUniform.grainSeed)) * 0.1f));
      }

      struct FragmentIn {
        @location(0) uv: vec2f,
      }

      @fragment fn fragment(_arg_0: FragmentIn) -> @location(0) vec4f {
        let params = (&paramsUniform);
        let t = ((*params).time * 0.1f);
        let ouv = ((_arg_0.uv * 5f) + vec2f(0f, -(t)));
        var off = (vec2f(sample(vec3f(ouv, t)), (sample(vec3f((ouv * 2f), (t + 10f))) * 0.5f)) + -0.1f);
        off = tanhVec((off * (*params).sharpness));
        let p = (_arg_0.uv + (off * (*params).distortion));
        var factor = 0f;
        if (((*params).polarCoords == 1u)) {
          factor = length(((p - vec2f(0.5, 0.30000001192092896)) * 2f));
        }
        else {
          factor = ((p.x + p.y) * 0.7f);
        }
        return vec4f(grain(getGradientColor(factor), _arg_0.uv), 1f);
      }"
    `);
  });
});
