/**
 * @vitest-environment jsdom
 */

import { describe, expect } from 'vitest';
import { it } from 'typegpu-testing-utility';
import { runExampleTest, setupCommonMocks } from './utils/baseTest.ts';

describe('slime mold 3d example', () => {
  setupCommonMocks();

  it('should produce valid code', async ({ device }) => {
    const shaderCodes = await runExampleTest(
      {
        category: 'simulation',
        name: 'slime-mold-3d',
        expectedCalls: 4,
      },
      device,
    );

    expect(shaderCodes).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> sizeUniform: vec3u;

      fn hash(value: u32) -> u32 {
        {
          var x = value ^ (value >> 17u);
          x *= 3982152891u;
          x ^= x >> 11u;
          x *= 2890668881u;
          x ^= x >> 15u;
          x *= 830770091u;
          x ^= x >> 14u;
          return x;
        }
      }

      fn scrambleSeed(value: f32) -> u32 {
        return hash(bitcast<u32>(value) ^ 1253408251u);
      }

      fn rotl(x: u32, k: u32) -> u32 {
        return (x << k) | (x >> (32u - k));
      }

      var<private> gpuSeed: vec2u;

      fn seed(value: f32) {
        let scrambled = scrambleSeed(value);
        let newSeed = vec2u(hash(scrambled), hash(rotl(scrambled, 16u)));
        gpuSeed = newSeed;
      }

      fn randSeed(seed_1: f32) {
        seed(seed_1);
      }

      fn next() -> u32 {
        {
          let s0 = gpuSeed.x;
          var s1 = gpuSeed.y;
          s1 ^= s0;
          gpuSeed.x = rotl(s0, 26u) ^ s1 ^ (s1 << 9u);
          gpuSeed.y = rotl(s1, 13u);
          return rotl(gpuSeed.x * 2654435771u, 5u) * 5u;
        }
      }

      fn u32To01F32(value: u32) -> f32 {
        let mantissa = value & 8388607u;
        let bits = 1065353216u | mantissa;
        let f = bitcast<f32>(bits);
        return f - 1f;
      }

      fn sample() -> f32 {
        let r = next();
        return u32To01F32(r);
      }

      fn randUniformExclusive() -> f32 {
        return sample() * 0.9999998f + 1e-7f;
      }

      fn randNormal(mu: f32, sigma: f32) -> f32 {
        let theta = 6.283185307179586f * randUniformExclusive();
        let R = sqrt(-2f * log(randUniformExclusive()));
        return R * sin(theta) * sigma + mu;
      }

      fn randInUnitSphere() -> vec3f {
        let u = sample();
        let v = vec3f(randNormal(0f, 1f), randNormal(0f, 1f), randNormal(0f, 1f));
        let vNorm = normalize(v);
        return vNorm * pow(u, 0.33f);
      }

      struct Agent {
        position: vec3f,
        direction: vec3f,
      }

      @group(0) @binding(1) var<storage, read_write> item: array<Agent, 800000>;

      @group(0) @binding(2) var<storage, read_write> item_1: array<Agent, 800000>;

      fn wrappedCallback(x: u32, _arg_1: u32, _arg_2: u32) {
        randSeed(f32(x) / 8e+5f);
        let pos = randInUnitSphere() * 64f + vec3f(128);
        let center = vec3f(128);
        let dir = normalize(center - pos);
        item[x] = Agent(pos, dir);
        item_1[x] = Agent(pos, dir);
      }

      @compute @workgroup_size(256) fn mainCompute(@builtin(global_invocation_id) id: vec3u) {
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

      fn hash(value: u32) -> u32 {
        {
          var x = value ^ (value >> 17u);
          x *= 3982152891u;
          x ^= x >> 11u;
          x *= 2890668881u;
          x ^= x >> 15u;
          x *= 830770091u;
          x ^= x >> 14u;
          return x;
        }
      }

      fn scrambleSeed2(value: vec2f) -> vec2u {
        let u32Value = bitcast<vec2u>(value);
        return vec2u(hash(u32Value.x ^ 1253408251u), hash(u32Value.y ^ 2900286023u));
      }

      fn rotl(x: u32, k: u32) -> u32 {
        return (x << k) | (x >> (32u - k));
      }

      var<private> gpuSeed: vec2u;

      fn seed2(value: vec2f) {
        let scrambled = scrambleSeed2(value);
        let newSeed = vec2u(hash(scrambled.x ^ scrambled.y), hash(rotl(scrambled.x, 16u) ^ scrambled.y));
        gpuSeed = newSeed;
      }

      fn randSeed2(seed: vec2f) {
        seed2(seed);
      }

      struct Camera {
        viewProj: mat4x4f,
        invViewProj: mat4x4f,
        position: vec3f,
      }

      @group(0) @binding(0) var<uniform> cameraData: Camera;

      struct RayBoxResult {
        tNear: f32,
        tFar: f32,
        hit: bool,
      }

      fn rayBoxIntersection(rayOrigin: vec3f, rayDir: vec3f, boxMin: vec3f, boxMax: vec3f) -> RayBoxResult {
        let invDir = 1f / rayDir;
        let t0 = (boxMin - rayOrigin) * invDir;
        let t1 = (boxMax - rayOrigin) * invDir;
        let tmin = min(t0, t1);
        let tmax = max(t0, t1);
        let tNear = max(max(tmin.x, tmin.y), tmin.z);
        let tFar = min(min(tmax.x, tmax.y), tmax.z);
        let hit = tFar >= tNear && tFar >= 0f;
        return RayBoxResult(tNear, tFar, hit);
      }

      fn next() -> u32 {
        {
          let s0 = gpuSeed.x;
          var s1 = gpuSeed.y;
          s1 ^= s0;
          gpuSeed.x = rotl(s0, 26u) ^ s1 ^ (s1 << 9u);
          gpuSeed.y = rotl(s1, 13u);
          return rotl(gpuSeed.x * 2654435771u, 5u) * 5u;
        }
      }

      fn u32To01F32(value: u32) -> f32 {
        let mantissa = value & 8388607u;
        let bits = 1065353216u | mantissa;
        let f = bitcast<f32>(bits);
        return f - 1f;
      }

      fn sample() -> f32 {
        let r = next();
        return u32To01F32(r);
      }

      fn randFloat01() -> f32 {
        return sample();
      }

      @group(1) @binding(0) var state: texture_3d<f32>;

      @group(0) @binding(1) var sampler_1: sampler;

      struct fragmentShader_Input {
        @location(0) uv: vec2f,
      }

      @fragment fn fragmentShader(_arg_0: fragmentShader_Input) -> @location(0) vec4f {
        randSeed2(_arg_0.uv);
        let ndc = vec2f(_arg_0.uv.x * 2f - 1f, 1f - _arg_0.uv.y * 2f);
        let ndcNear = vec4f(ndc, -1f, 1f);
        let ndcFar = vec4f(ndc, 1f, 1f);
        let worldNear = cameraData.invViewProj * ndcNear;
        let worldFar = cameraData.invViewProj * ndcFar;
        let rayOrigin = worldNear.xyz / worldNear.w;
        let rayEnd = worldFar.xyz / worldFar.w;
        let rayDir = normalize(rayEnd - rayOrigin);
        let boxMin = vec3f();
        let boxMax = vec3f(256);
        let isect = rayBoxIntersection(rayOrigin, rayDir, boxMin, boxMax);
        if (!isect.hit) {
          return vec4f();
        }
        let jitter = randFloat01() * 20f;
        let tStart = max(isect.tNear + jitter, jitter);
        let tEnd = isect.tFar;
        let intersectionLength = tEnd - tStart;
        const baseStepsPerUnit = 0.30000001192092896f;
        const minSteps = 8i;
        const maxSteps = 48i;
        let adaptiveSteps = clamp(i32(intersectionLength * baseStepsPerUnit), minSteps, maxSteps);
        let numSteps = adaptiveSteps;
        let stepSize = intersectionLength / f32(numSteps);
        const thresholdLo = 0.05999999865889549f;
        const thresholdHi = 0.25f;
        const gamma = 1.399999976158142f;
        const sigmaT = 0.10000000149011612f;
        let albedo = vec3f(0.5699999928474426, 0.4399999976158142, 0.9599999785423279);
        var transmittance = 1f;
        var accum = vec3f();
        const TMin = 0.0010000000474974513f;
        var i = 0i;
        while (i < numSteps && transmittance > TMin) {
          let t = tStart + (f32(i) + 0.5f) * stepSize;
          let pos = rayOrigin + rayDir * t;
          let texCoord = pos / vec3f(256);
          let sampleValue = textureSampleLevel(state, sampler_1, texCoord, 0).x;
          let d0 = smoothstep(thresholdLo, thresholdHi, sampleValue);
          let density = pow(d0, gamma);
          let alphaSrc = 1f - exp(-sigmaT * density * stepSize);
          let contrib = albedo * alphaSrc;
          accum += contrib * transmittance;
          transmittance = transmittance * (1f - alphaSrc);
          i += 1i;
        }
        let alpha = 1f - transmittance;
        return vec4f(accum, alpha);
      }

      @group(1) @binding(0) var oldState: texture_3d<f32>;

      @group(1) @binding(2) var sampler_1: sampler;

      fn getSummand(uv: vec3f, offset: vec3f) -> f32 {
        return textureSampleLevel(oldState, sampler_1, uv + offset, 0).x;
      }

      struct Params {
        deltaTime: f32,
        moveSpeed: f32,
        sensorAngle: f32,
        sensorDistance: f32,
        turnSpeed: f32,
        evaporationRate: f32,
      }

      @group(0) @binding(0) var<uniform> params: Params;

      @group(1) @binding(1) var newState: texture_storage_3d<r32float, write>;

      @compute @workgroup_size(4, 4, 4) fn blur(@builtin(global_invocation_id) gid: vec3u) {
        let dims = textureDimensions(oldState);
        if (gid.x >= dims.x || gid.y >= dims.y || gid.z >= dims.z) {
          return;
        }
        let uv = (vec3f(gid) + 0.5f) / vec3f(dims);
        var sum = 0f;
        sum += getSummand(uv, vec3f(-1, 0, 0) / vec3f(dims));
        sum += getSummand(uv, vec3f(1, 0, 0) / vec3f(dims));
        sum += getSummand(uv, vec3f(0, -1, 0) / vec3f(dims));
        sum += getSummand(uv, vec3f(0, 1, 0) / vec3f(dims));
        sum += getSummand(uv, vec3f(0, 0, -1) / vec3f(dims));
        sum += getSummand(uv, vec3f(0, 0, 1) / vec3f(dims));
        let blurred = sum / 6f;
        let newValue = saturate(blurred - params.evaporationRate);
        textureStore(newState, gid.xyz, vec4f(newValue, 0f, 0f, 1f));
      }

      fn hash(value: u32) -> u32 {
        {
          var x = value ^ (value >> 17u);
          x *= 3982152891u;
          x ^= x >> 11u;
          x *= 2890668881u;
          x ^= x >> 15u;
          x *= 830770091u;
          x ^= x >> 14u;
          return x;
        }
      }

      fn scrambleSeed(value: f32) -> u32 {
        return hash(bitcast<u32>(value) ^ 1253408251u);
      }

      fn rotl(x: u32, k: u32) -> u32 {
        return (x << k) | (x >> (32u - k));
      }

      var<private> gpuSeed: vec2u;

      fn seed(value: f32) {
        let scrambled = scrambleSeed(value);
        let newSeed = vec2u(hash(scrambled), hash(rotl(scrambled, 16u)));
        gpuSeed = newSeed;
      }

      fn randSeed(seed_1: f32) {
        seed(seed_1);
      }

      @group(1) @binding(1) var oldState: texture_storage_3d<r32float, read>;

      struct Agent {
        position: vec3f,
        direction: vec3f,
      }

      @group(1) @binding(0) var<storage, read> oldAgents: array<Agent>;

      struct SenseResult {
        weightedDir: vec3f,
        totalWeight: f32,
      }

      fn getPerpendicular(dir: vec3f) -> vec3f {
        var axis = vec3f(1, 0, 0);
        let absX = abs(dir.x);
        let absY = abs(dir.y);
        let absZ = abs(dir.z);
        if (absY <= absX && absY <= absZ) {
          axis = vec3f(0, 1, 0);
        } else {
          if (absZ <= absX && absZ <= absY) {
            axis = vec3f(0, 0, 1);
          }
        }
        return normalize(cross(dir, axis));
      }

      struct Params {
        deltaTime: f32,
        moveSpeed: f32,
        sensorAngle: f32,
        sensorDistance: f32,
        turnSpeed: f32,
        evaporationRate: f32,
      }

      @group(0) @binding(0) var<uniform> params: Params;

      fn sense3D(pos: vec3f, direction: vec3f) -> SenseResult {
        let dims = textureDimensions(oldState);
        let dimsf = vec3f(dims);
        var weightedDir = vec3f();
        var totalWeight = 0f;
        let perp1 = getPerpendicular(direction);
        let perp2 = cross(direction, perp1);
        {
          const theta = 0.0;
          let coneOffset = perp1 * cos(theta) + perp2 * sin(theta);
          let sensorDir = normalize(direction + coneOffset * sin(params.sensorAngle));
          let sensorPos = pos + sensorDir * params.sensorDistance;
          let sensorPosInt = vec3u(clamp(sensorPos, vec3f(), dimsf - 1f));
          let weight = textureLoad(oldState, sensorPosInt).x;
          weightedDir = weightedDir + sensorDir * weight;
          totalWeight = totalWeight + weight;
        }
        {
          const theta_1 = 0.7853981633974483;
          let coneOffset_1 = perp1 * cos(theta_1) + perp2 * sin(theta_1);
          let sensorDir_1 = normalize(direction + coneOffset_1 * sin(params.sensorAngle));
          let sensorPos_1 = pos + sensorDir_1 * params.sensorDistance;
          let sensorPosInt_1 = vec3u(clamp(sensorPos_1, vec3f(), dimsf - 1f));
          let weight_1 = textureLoad(oldState, sensorPosInt_1).x;
          weightedDir = weightedDir + sensorDir_1 * weight_1;
          totalWeight = totalWeight + weight_1;
        }
        {
          const theta_2 = 1.5707963267948966;
          let coneOffset_2 = perp1 * cos(theta_2) + perp2 * sin(theta_2);
          let sensorDir_2 = normalize(direction + coneOffset_2 * sin(params.sensorAngle));
          let sensorPos_2 = pos + sensorDir_2 * params.sensorDistance;
          let sensorPosInt_2 = vec3u(clamp(sensorPos_2, vec3f(), dimsf - 1f));
          let weight_2 = textureLoad(oldState, sensorPosInt_2).x;
          weightedDir = weightedDir + sensorDir_2 * weight_2;
          totalWeight = totalWeight + weight_2;
        }
        {
          const theta_3 = 2.356194490192345;
          let coneOffset_3 = perp1 * cos(theta_3) + perp2 * sin(theta_3);
          let sensorDir_3 = normalize(direction + coneOffset_3 * sin(params.sensorAngle));
          let sensorPos_3 = pos + sensorDir_3 * params.sensorDistance;
          let sensorPosInt_3 = vec3u(clamp(sensorPos_3, vec3f(), dimsf - 1f));
          let weight_3 = textureLoad(oldState, sensorPosInt_3).x;
          weightedDir = weightedDir + sensorDir_3 * weight_3;
          totalWeight = totalWeight + weight_3;
        }
        {
          const theta_4 = 3.141592653589793;
          let coneOffset_4 = perp1 * cos(theta_4) + perp2 * sin(theta_4);
          let sensorDir_4 = normalize(direction + coneOffset_4 * sin(params.sensorAngle));
          let sensorPos_4 = pos + sensorDir_4 * params.sensorDistance;
          let sensorPosInt_4 = vec3u(clamp(sensorPos_4, vec3f(), dimsf - 1f));
          let weight_4 = textureLoad(oldState, sensorPosInt_4).x;
          weightedDir = weightedDir + sensorDir_4 * weight_4;
          totalWeight = totalWeight + weight_4;
        }
        {
          const theta_5 = 3.9269908169872414;
          let coneOffset_5 = perp1 * cos(theta_5) + perp2 * sin(theta_5);
          let sensorDir_5 = normalize(direction + coneOffset_5 * sin(params.sensorAngle));
          let sensorPos_5 = pos + sensorDir_5 * params.sensorDistance;
          let sensorPosInt_5 = vec3u(clamp(sensorPos_5, vec3f(), dimsf - 1f));
          let weight_5 = textureLoad(oldState, sensorPosInt_5).x;
          weightedDir = weightedDir + sensorDir_5 * weight_5;
          totalWeight = totalWeight + weight_5;
        }
        {
          const theta_6 = 4.71238898038469;
          let coneOffset_6 = perp1 * cos(theta_6) + perp2 * sin(theta_6);
          let sensorDir_6 = normalize(direction + coneOffset_6 * sin(params.sensorAngle));
          let sensorPos_6 = pos + sensorDir_6 * params.sensorDistance;
          let sensorPosInt_6 = vec3u(clamp(sensorPos_6, vec3f(), dimsf - 1f));
          let weight_6 = textureLoad(oldState, sensorPosInt_6).x;
          weightedDir = weightedDir + sensorDir_6 * weight_6;
          totalWeight = totalWeight + weight_6;
        }
        {
          const theta_7 = 5.497787143782138;
          let coneOffset_7 = perp1 * cos(theta_7) + perp2 * sin(theta_7);
          let sensorDir_7 = normalize(direction + coneOffset_7 * sin(params.sensorAngle));
          let sensorPos_7 = pos + sensorDir_7 * params.sensorDistance;
          let sensorPosInt_7 = vec3u(clamp(sensorPos_7, vec3f(), dimsf - 1f));
          let weight_7 = textureLoad(oldState, sensorPosInt_7).x;
          weightedDir = weightedDir + sensorDir_7 * weight_7;
          totalWeight = totalWeight + weight_7;
        }
        return SenseResult(weightedDir, totalWeight);
      }

      fn next() -> u32 {
        {
          let s0 = gpuSeed.x;
          var s1 = gpuSeed.y;
          s1 ^= s0;
          gpuSeed.x = rotl(s0, 26u) ^ s1 ^ (s1 << 9u);
          gpuSeed.y = rotl(s1, 13u);
          return rotl(gpuSeed.x * 2654435771u, 5u) * 5u;
        }
      }

      fn u32To01F32(value: u32) -> f32 {
        let mantissa = value & 8388607u;
        let bits = 1065353216u | mantissa;
        let f = bitcast<f32>(bits);
        return f - 1f;
      }

      fn sample() -> f32 {
        let r = next();
        return u32To01F32(r);
      }

      fn randOnUnitSphere() -> vec3f {
        let z = 2f * sample() - 1f;
        let oneMinusZSq = sqrt(1f - z * z);
        let theta = 6.283185307179586f * sample();
        let x = cos(theta) * oneMinusZSq;
        let y = sin(theta) * oneMinusZSq;
        return vec3f(x, y, z);
      }

      fn randOnUnitHemisphere(normal: vec3f) -> vec3f {
        let value = randOnUnitSphere();
        let alignment = dot(normal, value);
        return sign(alignment) * value;
      }

      fn randUniformExclusive() -> f32 {
        return sample() * 0.9999998f + 1e-7f;
      }

      fn randNormal(mu: f32, sigma: f32) -> f32 {
        let theta = 6.283185307179586f * randUniformExclusive();
        let R = sqrt(-2f * log(randUniformExclusive()));
        return R * sin(theta) * sigma + mu;
      }

      fn randInUnitSphere() -> vec3f {
        let u = sample();
        let v = vec3f(randNormal(0f, 1f), randNormal(0f, 1f), randNormal(0f, 1f));
        let vNorm = normalize(v);
        return vNorm * pow(u, 0.33f);
      }

      fn randInUnitHemisphere(normal: vec3f) -> vec3f {
        let value = randInUnitSphere();
        let alignment = dot(normal, value);
        return sign(alignment) * value;
      }

      @group(1) @binding(2) var<storage, read_write> newAgents: array<Agent>;

      @group(1) @binding(3) var newState: texture_storage_3d<r32float, write>;

      @compute @workgroup_size(64) fn updateAgents(@builtin(global_invocation_id) gid: vec3u) {
        if (gid.x >= 800000u) {
          return;
        }
        randSeed(f32(gid.x) / 8e+5f + 0.1f);
        let dims = textureDimensions(oldState);
        let dimsf = vec3f(dims);
        let agent = &oldAgents[gid.x];
        var direction = normalize((*agent).direction);
        let senseResult = sense3D((*agent).position, direction);
        let targetDirection = select(randOnUnitHemisphere(direction), normalize(senseResult.weightedDir), senseResult.totalWeight > 0.01f);
        direction = normalize(direction + targetDirection * params.turnSpeed * params.deltaTime);
        var newPos = (*agent).position + direction * params.moveSpeed * params.deltaTime;
        let center = dimsf / 2f;
        if (newPos.x < 0f || newPos.x >= dimsf.x) {
          newPos.x = clamp(newPos.x, 0f, dimsf.x - 1f);
          var normal = vec3f(1, 0, 0);
          if (newPos.x > 1f) {
            normal = vec3f(-1, 0, 0);
          }
          let randomDir = randInUnitHemisphere(normal);
          let toCenter = normalize(center - newPos);
          direction = normalize(randomDir * 0.3f + toCenter * 0.7f);
        }
        if (newPos.y < 0f || newPos.y >= dimsf.y) {
          newPos.y = clamp(newPos.y, 0f, dimsf.y - 1f);
          var normal_1 = vec3f(0, 1, 0);
          if (newPos.y > 1f) {
            normal_1 = vec3f(0, -1, 0);
          }
          let randomDir_1 = randInUnitHemisphere(normal_1);
          let toCenter_1 = normalize(center - newPos);
          direction = normalize(randomDir_1 * 0.3f + toCenter_1 * 0.7f);
        }
        if (newPos.z < 0f || newPos.z >= dimsf.z) {
          newPos.z = clamp(newPos.z, 0f, dimsf.z - 1f);
          var normal_2 = vec3f(0, 0, 1);
          if (newPos.z > 1f) {
            normal_2 = vec3f(0, 0, -1);
          }
          let randomDir_2 = randInUnitHemisphere(normal_2);
          let toCenter_2 = normalize(center - newPos);
          direction = normalize(randomDir_2 * 0.3f + toCenter_2 * 0.7f);
        }
        newAgents[gid.x] = Agent(newPos, direction);
        let oldState_1 = textureLoad(oldState, vec3u(newPos)).x;
        let newState_1 = oldState_1 + 1f;
        textureStore(newState, vec3u(newPos), vec4f(newState_1, 0f, 0f, 1f));
      }"
    `);
  });
});
