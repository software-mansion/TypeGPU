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

      struct vertexMain_Output {
        @builtin(position) pos: vec4f,
        @location(0) uv: vec2f,
      }

      @vertex fn vertexMain(@builtin(vertex_index) idx: u32) -> vertexMain_Output {
        let pos = array<vec2f, 3>(vec2f(-1), vec2f(3, -1), vec2f(-1, 3));
        let uv = array<vec2f, 3>(vec2f(), vec2f(2, 0), vec2f(0, 2));
        return vertexMain_Output(vec4f(pos[idx], 0f, 1f), uv[idx]);
      }

      @group(0) @binding(0) var<uniform> resolutionUniform: vec2f;

      struct Ray {
        color: vec3f,
        dist: f32,
      }

      fn rotateXY(angle: f32) -> mat2x2f {
        return mat2x2f(vec2f(cos(angle), sin(angle)), vec2f(-(sin(angle)), cos(angle)));
      }

      fn circles(uv: vec2f, angle: f32) -> vec3f {
        let uvRotated = (rotateXY(angle) * vec2f(uv.x, (uv.y - 12f)));
        let uvNormalized = fract((vec2f(uvRotated.x, uvRotated.y) / 1.2f));
        let diff2 = pow((vec2f(0.5) - uvNormalized), vec2f(2));
        let distO = pow((diff2.x + diff2.y), 0.5f);
        return mix(vec3f(), vec3f(0.9200000166893005, 0.20999999344348907, 0.9599999785423279), exp((-5f * distO)));
      }

      @group(0) @binding(1) var<uniform> floorAngleUniform: f32;

      fn sdPlane(point: vec3f, normal: vec3f, height: f32) -> f32 {
        return (dot(point, normal) + height);
      }

      fn rotateAroundZ(angle: f32) -> mat3x3f {
        return mat3x3f(vec3f(cos(angle), sin(angle), 0f), vec3f(-(sin(angle)), cos(angle), 0f), vec3f(0, 0, 1));
      }

      fn rotateAroundX(angle: f32) -> mat3x3f {
        return mat3x3f(vec3f(1, 0, 0), vec3f(0f, cos(angle), sin(angle)), vec3f(0f, -(sin(angle)), cos(angle)));
      }

      fn sdSphere(point: vec3f, radius: f32) -> f32 {
        return (length(point) - radius);
      }

      struct PackedUniform {
        perlin3dCacheSize: vec4u,
      }

      @group(0) @binding(2) var<uniform> packedUniform: PackedUniform;

      struct PackedReadonly {
        perlin3dCacheMemory: array<vec3f, 343>,
      }

      @group(0) @binding(3) var<storage, read> packedReadonly: PackedReadonly;

      fn getJunctionGradient(pos: vec3i) -> vec3f {
        let size = vec3i(packedUniform.perlin3dCacheSize.xyz);
        let x = (((pos.x % size.x) + size.x) % size.x);
        let y = (((pos.y % size.y) + size.y) % size.y);
        let z = (((pos.z % size.z) + size.z) % size.z);
        return packedReadonly.perlin3dCacheMemory[((x + (y * size.x)) + ((z * size.x) * size.y))];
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

      fn getSphere(p: vec3f, sphereColor: vec3f, sphereCenter: vec3f, angle: f32) -> Ray {
        let localP = (p - sphereCenter);
        let rotMatZ = rotateAroundZ((-(angle) * 0.3f));
        let rotMatX = rotateAroundX((-(angle) * 0.7f));
        let rotatedP = ((localP * rotMatZ) * rotMatX);
        let radius = (3f + sin(angle));
        let rawDist = sdSphere(rotatedP, radius);
        var noise = 0f;
        if ((rawDist < 1f)) {
          noise += sample((rotatedP + angle));
        }
        return Ray(sphereColor, (rawDist + noise));
      }

      @group(0) @binding(4) var<uniform> sphereColorUniform: vec4f;

      @group(0) @binding(5) var<uniform> sphereAngleUniform: f32;

      fn rayUnion(a: Ray, b: Ray) -> Ray {
        return Ray(select(a.color, b.color, (a.dist > b.dist)), min(a.dist, b.dist));
      }

      fn getSceneRay(p: vec3f) -> Ray {
        let floor_1 = Ray(circles(p.xz, floorAngleUniform), sdPlane(p, vec3f(0, 1, 0), 1f));
        let sphere = getSphere(p, sphereColorUniform.rgb, vec3f(0, 6, 12), sphereAngleUniform);
        return rayUnion(floor_1, sphere);
      }

      struct LightRay {
        ray: Ray,
        glow: vec3f,
      }

      fn rayMarch(ro: vec3f, rd: vec3f) -> LightRay {
        var distOrigin = 0f;
        var result = Ray(vec3f(), 19f);
        var glow = vec3f();
        for (var i = 0; (i < 1000i); i++) {
          let p = ((rd * distOrigin) + ro);
          let scene = getSceneRay(p);
          let sphereDist = getSphere(p, sphereColorUniform.rgb, vec3f(0, 6, 12), sphereAngleUniform);
          glow += (sphereColorUniform.rgb * exp(-(sphereDist.dist)));
          distOrigin += scene.dist;
          if ((distOrigin > 19f)) {
            result.dist = 19f;
            break;
          }
          if ((scene.dist < 1e-3f)) {
            result.dist = distOrigin;
            result.color = scene.color;
            break;
          }
        }
        return LightRay(result, glow);
      }

      @group(0) @binding(6) var<uniform> glowIntensityUniform: f32;

      struct fragmentMain_Input {
        @location(0) uv: vec2f,
      }

      @fragment fn fragmentMain(_arg_0: fragmentMain_Input) -> @location(0) vec4f {
        var uv = ((_arg_0.uv * 2f) - 1f);
        uv.x *= (resolutionUniform.x / resolutionUniform.y);
        let ro = vec3f(0, 2, -1);
        let rd = normalize(vec3f(uv.x, uv.y, 1f));
        let march = rayMarch(ro, rd);
        let y = (((rd.y * march.ray.dist) + ro.y) - 2f);
        let sky = mix(vec4f(0.10000000149011612, 0, 0.20000000298023224, 1), vec4f(0.2800000011920929, 0, 0.5400000214576721, 1), (y / 19f));
        let fog = min((march.ray.dist / 19f), 1f);
        return mix(mix(vec4f(march.ray.color, 1f), sky, fog), vec4f(march.glow, 1f), glowIntensityUniform);
      }"
    `);
  });
});
