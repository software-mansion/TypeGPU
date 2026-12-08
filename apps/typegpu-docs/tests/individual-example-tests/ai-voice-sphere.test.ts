/**
 * @vitest-environment jsdom
 */

import { describe, expect, vi } from 'vitest';
import { it } from 'typegpu-testing-utility';
import { runExampleTest, setupCommonMocks } from './utils/baseTest.ts';

function mockVoiceSphereDependencies() {
  // The text to speech model is only loaded on demand, and is never touched by the shaders.
  vi.doMock('runntime/zoo', () => ({
    createOpfsCache: vi.fn(async () => undefined),
    createTextToSpeech: vi.fn(),
    initRunntime: vi.fn(),
    models: { textToSpeech: { REVERB: { INT4: {} } } },
  }));

  const node = () => ({ connect: vi.fn(), disconnect: vi.fn() });
  vi.stubGlobal(
    'AudioContext',
    vi.fn(function () {
      return {
        sampleRate: 48000,
        currentTime: 0,
        state: 'running',
        destination: {},
        createGain: vi.fn(node),
        createAnalyser: vi.fn(() => ({
          ...node(),
          fftSize: 1024,
          frequencyBinCount: 512,
          smoothingTimeConstant: 0,
          getFloatTimeDomainData: vi.fn(),
          getFloatFrequencyData: vi.fn(),
        })),
        resume: vi.fn(async () => {}),
        close: vi.fn(async () => {}),
      };
    }),
  );
}

describe('ai voice sphere example', () => {
  setupCommonMocks();

  it('should produce valid code', async ({ device }) => {
    const shaderCodes = await runExampleTest(
      {
        category: 'advanced',
        name: 'ai-voice-sphere',
        setupMocks: mockVoiceSphereDependencies,
        expectedCalls: 2,
      },
      device,
    );

    expect(shaderCodes).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> sizeUniform: vec3u;

      @group(0) @binding(1) var<storage, read_write> memoryBuffer: array<vec3f, 4096>;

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
        let idx = ((x + (y * 16u)) + ((z * 16u) * 16u));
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

      struct OrbParams {
        time: f32,
        flow: f32,
        viewScale: vec2f,
        pointer: vec2f,
        hover: f32,
        press: f32,
        offset: vec2f,
        pulse: f32,
        level: f32,
        bands: vec3f,
      }

      @group(0) @binding(0) var<uniform> params: OrbParams;

      fn toOrbSpace(uv: vec2f) -> vec2f {
        return (((uv * 2f) - 1f) * params.viewScale);
      }

      @group(0) @binding(1) var<uniform> ripples: array<vec4f, 4>;

      fn warp(p: vec2f) -> vec2f {
        let P = (&params);
        var q = (p - (*P).offset);
        let pointer = (toOrbSpace((*P).pointer) - (*P).offset);
        let pointerDist = length(pointer);
        let reach = (pointer * (min(pointerDist, 1.6f) / max(pointerDist, 1e-4f)));
        let falloff = exp((-(dot((q - pointer), (q - pointer))) * 1.6f));
        let pull = ((*P).hover * (0.32f - ((*P).press * 0.14f)));
        q -= ((reach * falloff) * pull);
        q += ((((q - pointer) * falloff) * (*P).press) * 0.35f);
        // unrolled iteration #0
        {
          let ripple = (&ripples[0i]);
          let age = ((*P).time - (*ripple).z);
          let rel = (q - (*ripple).xy);
          let r = length(rel);
          let front = ((r - (age * 1.4f)) * 5f);
          let wave = ((sin((front * 2.4f)) * exp((-(front) * front))) * exp((-(age) * 1.6f)));
          q += ((((rel / max(r, 1e-4f)) * wave) * (*ripple).w) * 0.06f);
        }
        // unrolled iteration #1
        {
          let ripple = (&ripples[1i]);
          let age = ((*P).time - (*ripple).z);
          let rel = (q - (*ripple).xy);
          let r = length(rel);
          let front = ((r - (age * 1.4f)) * 5f);
          let wave = ((sin((front * 2.4f)) * exp((-(front) * front))) * exp((-(age) * 1.6f)));
          q += ((((rel / max(r, 1e-4f)) * wave) * (*ripple).w) * 0.06f);
        }
        // unrolled iteration #2
        {
          let ripple = (&ripples[2i]);
          let age = ((*P).time - (*ripple).z);
          let rel = (q - (*ripple).xy);
          let r = length(rel);
          let front = ((r - (age * 1.4f)) * 5f);
          let wave = ((sin((front * 2.4f)) * exp((-(front) * front))) * exp((-(age) * 1.6f)));
          q += ((((rel / max(r, 1e-4f)) * wave) * (*ripple).w) * 0.06f);
        }
        // unrolled iteration #3
        {
          let ripple = (&ripples[3i]);
          let age = ((*P).time - (*ripple).z);
          let rel = (q - (*ripple).xy);
          let r = length(rel);
          let front = ((r - (age * 1.4f)) * 5f);
          let wave = ((sin((front * 2.4f)) * exp((-(front) * front))) * exp((-(age) * 1.6f)));
          q += ((((rel / max(r, 1e-4f)) * wave) * (*ripple).w) * 0.06f);
        }
        // ---
        let breath = (sin(((*P).time * 1.3f)) * 0.01f);
        let swell = ((((1f + breath) + (*P).pulse) + ((*P).level * 0.1f)) + ((*P).bands.x * 0.06f));
        return (q / swell);
      }

      @group(0) @binding(2) var<storage, read> memoryBuffer: array<vec3f, 4096>;

      fn getJunctionGradient(pos: vec3i) -> vec3f {
        let size_i = vec3i(16);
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

      fn hills(p: vec2f, t: f32, density: f32) -> f32 {
        let scroll = vec2f(0f, (t * 0.3f));
        let dispX = ((sample(vec3f((p * 2f), (t * 0.05f))) * 0.5f) + 0.5f);
        let waves = vec3f((((p * 0.5f) + scroll) + (dispX * 0.1f)), (t * 0.05f));
        let height = sample(waves);
        return sin((height * density));
      }

      fn ACESFilm(x: vec3f) -> vec3f {
        const a = 2.51;
        const b = 0.03;
        const c = 2.43;
        const dVal = 0.59;
        const e = 0.01;
        return saturate(((x * ((x * a) + b)) / ((x * ((x * c) + dVal)) + e)));
      }

      struct FragmentIn {
        @location(0) uv: vec2f,
      }

      @fragment fn fragment(_arg_0: FragmentIn) -> @location(0) vec4f {
        let P = (&params);
        let t = (*P).flow;
        let raw = toOrbSpace(_arg_0.uv);
        let p = warp(raw);
        let density = (50f + ((*P).bands.y * 30f));
        let hillHeight = (0.015f + ((*P).level * 0.05f));
        let silhouette = saturate((1f - (fwidth(hills(normalize(p), t, density)) * 10f)));
        let modelRadius = (1f - (silhouette * (0.04f + ((*P).level * 0.04f))));
        let onSphere = min((length(p) / modelRadius), 0.9999f);
        let normal = normalize(vec3f((p / modelRadius), sqrt((1f - (onSphere * onSphere)))));
        let worldPos = (normal + vec3f(0, 0, 2));
        let projectedRadius = (modelRadius / worldPos.z);
        let projected = (worldPos.xy / worldPos.z);
        let local = (projected / projectedRadius);
        let prongs = hills(projected, t, density);
        let edge = saturate((1f - (fwidth(prongs) * 10f)));
        let radial = max(length(local), (length(p) / modelRadius));
        let dist = (radial * (1f - (prongs * hillHeight)));
        let mask = smoothstep((fwidth(raw.x) * 1.5f), 0f, (dist - 1f));
        let fresnel = saturate(pow(abs(dist), 6f));
        let fresnelSoft = saturate((sign(dist) * pow(abs(dist), 3f)));
        let gradientT = (((sample(vec3f((projected * 2f), (t * 0.1f))) * 0.5f) + 0.5f) + ((*P).bands.z * 0.4f));
        let gradient = mix(vec3f(1, 0.06666667014360428, 0.3333333432674408), vec3f(0.08235294371843338, 0.06666667014360428, 1), saturate(gradientT));
        let att = max(0f, dot(normal, vec3f(-0.5, -1, 0.800000011920929)));
        let ambient = ((gradient * 0.8f) * saturate((0.7f + (prongs * 0.2f))));
        let diffuse = ((vec3f(1, 0.3333333432674408, 0.13333334028720856) * att) * 0.8f);
        let hillColor = vec3f((1f + ((*P).level * 0.6f)));
        let rim = (fresnel * (1f + ((*P).bands.z * 1.5f)));
        let orb = pow((mix((ambient + diffuse), hillColor, saturate(((edge * fresnelSoft) * (edge * fresnelSoft)))) + rim), vec3f(1.5));
        var background = pow(mix(vec3f(0.7870588302612305, 0.5400000214576721, 0.8999999761581421), vec3f(3.4666666984558105, 3.7333333492279053, 4), _arg_0.uv.y), vec3f(1.2000000476837158));
        background *= ((smoothstep(0.4f, 1.2f, length((raw - vec2f(0, 0.6000000238418579)))) * 0.7f) + 0.3f);
        let halo = (exp((-(max((length(p) - 1f), 0f)) * 4f)) * (0.15f + ((*P).level * 1.4f)));
        background += (mix(vec3f(1, 0.20000000298023224, 0.5333333611488342), vec3f(0.3333333432674408, 0.2666666805744171, 1), _arg_0.uv.x) * halo);
        return vec4f(ACESFilm(mix(background, orb, mask)), 1f);
      }"
    `);
  });
});
