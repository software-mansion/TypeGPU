/**
 * @vitest-environment jsdom
 */

import { describe, expect } from 'vitest';
import { it } from 'typegpu-testing-utility';
import { runExampleTest, setupCommonMocks } from './utils/baseTest.ts';

describe('vaporrave example', () => {
  setupCommonMocks();

  it('should produce valid code', async ({ device }) => {
    const shaderCodes = await runExampleTest(
      {
        category: 'simple',
        name: 'vaporrave',
        expectedCalls: 3,
      },
      device,
    );

    expect(shaderCodes).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> sizeUniform: vec3u;

      @group(0) @binding(1) var<storage, read_write> memoryBuffer: array<vec3f, 512>;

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

      fn wrappedCallback(x: u32, y: u32, z: u32) {
        let idx = ((x + (y * 8u)) + ((z * 8u) * 8u));
        memoryBuffer[idx] = computeJunctionGradient(vec3i(i32(x), i32(y), i32(z)));
      }

      @compute @workgroup_size(8, 8, 4) fn mainCompute(@builtin(global_invocation_id) id: vec3u) {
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

      @group(0) @binding(0) var<uniform> resolutionUniform: vec2f;

      struct Ray {
        color: vec3f,
        dist: f32,
      }

      fn sdSphere(point: vec3f, radius: f32) -> f32 {
        return (length(point) - radius);
      }

      @group(0) @binding(1) var<storage, read> memoryBuffer: array<vec3f, 512>;

      fn getJunctionGradient(pos: vec3i) -> vec3f {
        let size_i = vec3i(8);
        let x = (((pos.x % size_i.x) + size_i.x) % size_i.x);
        let y = (((pos.y % size_i.y) + size_i.y) % size_i.y);
        let z = (((pos.z % size_i.z) + size_i.z) % size_i.z);
        return memoryBuffer[((x + (y * size_i.x)) + ((z * size_i.x) * size_i.y))];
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

      struct SphereParams {
        rotation: mat3x3f,
        radius: f32,
        angle: f32,
      }

      fn getSphere(p: vec3f, sphereCenter: vec3f, params: SphereParams) -> f32 {
        let localP = (p - sphereCenter);
        let rawDist = sdSphere(localP, params.radius);
        var noise = 0f;
        if ((rawDist < 1f)) {
          let rotatedP = (localP * params.rotation);
          noise += sample((rotatedP + params.angle));
        }
        return (rawDist + noise);
      }

      @group(0) @binding(2) var<uniform> sphereParamsUniform: SphereParams;

      @group(0) @binding(3) var<uniform> sphereColorUniform: vec4f;

      @group(0) @binding(4) var<uniform> floorRotationUniform: mat2x2f;

      fn circles(uv: vec2f) -> vec3f {
        let uvRotated = (floorRotationUniform * vec2f(uv.x, (uv.y - 12f)));
        let uvNormalized = fract((vec2f(uvRotated.x, uvRotated.y) / 1.2f));
        let distO = length((vec2f(0.5) - uvNormalized));
        return mix(vec3f(), vec3f(0.9200000166893005, 0.20999999344348907, 0.9599999785423279), exp((-5f * distO)));
      }

      fn floorLight(p: vec3f) -> vec3f {
        let distToSurface = (length((vec3f(0, 6, 12) - p)) - sphereParamsUniform.radius);
        let light = (10f * exp((-0.5f * distToSurface)));
        return (sphereColorUniform.rgb * light);
      }

      struct LightRay {
        ray: Ray,
        glow: vec3f,
      }

      fn rayMarch(ro: vec3f, rd: vec3f) -> LightRay {
        var result = Ray(vec3f(), 19f);
        let floorAnalyticRaw = (-((ro.y + 1f)) / rd.y);
        let floorVisible = ((rd.y < 0f) && (floorAnalyticRaw < 19f));
        let floorAnalytic = select(19f, floorAnalyticRaw, floorVisible);
        var glow = vec3f();
        var sphereHit = false;
        var distOrigin = 0f;
        for (var i = 0; (i < 512i); i++) {
          let p = ((rd * distOrigin) + ro);
          let sphereDist = getSphere(p, vec3f(0, 6, 12), sphereParamsUniform);
          glow += (sphereColorUniform.rgb * exp(-(sphereDist)));
          if ((sphereDist < 1e-3f)) {
            sphereHit = true;
            result.dist = distOrigin;
            result.color = sphereColorUniform.rgb;
            break;
          }
          distOrigin += sphereDist;
          if ((distOrigin > floorAnalytic)) {
            break;
          }
        }
        if ((!(sphereHit) && floorVisible)) {
          result.dist = floorAnalytic;
          let p = ((rd * floorAnalytic) + ro);
          result.color = (circles(p.xz) + floorLight(p));
        }
        return LightRay(result, glow);
      }

      @group(0) @binding(5) var<uniform> glowIntensityUniform: f32;

      struct fragmentMain_Input {
        @location(0) uv: vec2f,
      }

      @fragment fn fragmentMain(_arg_0: fragmentMain_Input) -> @location(0) vec4f {
        var uv = ((_arg_0.uv * 2f) - 1f);
        uv.y = -(uv.y);
        uv.x *= (resolutionUniform.x / resolutionUniform.y);
        let ro = vec3f(0, 2, -1);
        let rd = normalize(vec3f(uv.x, uv.y, 1f));
        let march = rayMarch(ro, rd);
        let y = (((rd.y * march.ray.dist) + ro.y) - 2f);
        let sky = mix(vec4f(0.10000000149011612, 0, 0.20000000298023224, 1), vec4f(0.2800000011920929, 0, 0.5400000214576721, 1), (y / 19f));
        let fog = min((march.ray.dist / 19f), 1f);
        return mix(mix(vec4f(march.ray.color, 1f), sky, fog), vec4f(march.glow, 1f), glowIntensityUniform);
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

      @group(1) @binding(0) var sceneTexture: texture_2d<f32>;

      @group(0) @binding(0) var linearSampler: sampler;

      struct FragmentIn {
        @location(0) uv: vec2f,
      }

      @fragment fn fragment(_arg_0: FragmentIn) -> @location(0) vec4f {
        return textureSample(sceneTexture, linearSampler, _arg_0.uv);
      }"
    `);
  });
});
