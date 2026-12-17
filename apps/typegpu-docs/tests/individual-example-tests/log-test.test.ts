/**
 * @vitest-environment jsdom
 */

import { describe, expect } from 'vitest';
import { it } from 'typegpu-testing-utility';
import { runExampleTest, setupCommonMocks } from './utils/baseTest.ts';

describe('console log example', () => {
  setupCommonMocks();

  it('should produce valid code', async ({ device }) => {
    const shaderCodes = await runExampleTest(
      {
        category: 'tests',
        name: 'log-test',
        controlTriggers: [
          'One argument',
          'Multiple arguments',
          'String literals',
          'Different types',
          'Compound types',
          'Two logs',
          'Two threads',
          '100 dispatches',
          'Varying size logs',
          'String interpolation',
          'Different log functionalities',
          'Render pipeline',
          'Draw indexed',
          'Too many logs',
        ],
        expectedCalls: 14,
      },
      device,
    );

    // the resolution variant for when 'shader-f16' is not enabled
    expect(shaderCodes).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> sizeUniform: vec3u;

      var<private> dataBlockIndex: u32;

      @group(0) @binding(1) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 32>,
      }

      @group(0) @binding(2) var<storage, read_write> dataBuffer: array<SerializedLogData, 40>;

      var<private> dataByteIndex: u32;

      fn nextByteIndex() -> u32 {
        let i = dataByteIndex;
        dataByteIndex = dataByteIndex + 1u;
        return i;
      }

      fn serialize(arg: u32) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg;
      }

      fn logSerializer(arg: u32) {
        serialize(arg);
      }

      fn log_1(arg: u32) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;
        logSerializer(arg);
      }

      fn wrappedCallback(_arg_0: u32, _arg_1: u32, _arg_2: u32) {
        log_1(321u);
      }

      @compute @workgroup_size(1) fn mainCompute(@builtin(global_invocation_id) id: vec3u) {
        if (any(id >= sizeUniform)) {
          return;
        }
        wrappedCallback(id.x, id.y, id.z);
      }

      @group(0) @binding(0) var<uniform> sizeUniform: vec3u;

      var<private> dataBlockIndex: u32;

      @group(0) @binding(1) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 32>,
      }

      @group(0) @binding(2) var<storage, read_write> dataBuffer: array<SerializedLogData, 40>;

      var<private> dataByteIndex: u32;

      fn nextByteIndex() -> u32 {
        let i = dataByteIndex;
        dataByteIndex = dataByteIndex + 1u;
        return i;
      }

      fn serialize(arg: i32) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg);
      }

      fn serialize_1(arg: vec3u) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg.x;
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg.y;
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg.z;
      }

      fn logSerializer(arg: i32, arg_1: vec3u, arg_2: i32, arg_3: i32) {
        serialize(arg);
        serialize_1(arg_1);
        serialize(arg_2);
        serialize(arg_3);
      }

      fn log_1(arg: i32, arg_1: vec3u, arg_2: i32, arg_3: i32) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;
        logSerializer(arg, arg_1, arg_2, arg_3);
      }

      fn wrappedCallback(_arg_0: u32, _arg_1: u32, _arg_2: u32) {
        log_1(1i, vec3u(2, 3, 4), 5i, 6i);
      }

      @compute @workgroup_size(1) fn mainCompute(@builtin(global_invocation_id) id: vec3u) {
        if (any(id >= sizeUniform)) {
          return;
        }
        wrappedCallback(id.x, id.y, id.z);
      }

      @group(0) @binding(0) var<uniform> sizeUniform: vec3u;

      var<private> dataBlockIndex: u32;

      @group(0) @binding(1) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 32>,
      }

      @group(0) @binding(2) var<storage, read_write> dataBuffer: array<SerializedLogData, 40>;

      var<private> dataByteIndex: u32;

      fn nextByteIndex() -> u32 {
        let i = dataByteIndex;
        dataByteIndex = dataByteIndex + 1u;
        return i;
      }

      fn serialize(arg: i32) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg);
      }

      fn logSerializer(arg: i32, arg_1: i32, arg_2: i32) {
        serialize(arg);
        serialize(arg_1);
        serialize(arg_2);
      }

      fn log_1(arg: i32, arg_1: i32, arg_2: i32) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;
        logSerializer(arg, arg_1, arg_2);
      }

      fn wrappedCallback(_arg_0: u32, _arg_1: u32, _arg_2: u32) {
        log_1(2i, 3i, 5i);
      }

      @compute @workgroup_size(1) fn mainCompute(@builtin(global_invocation_id) id: vec3u) {
        if (any(id >= sizeUniform)) {
          return;
        }
        wrappedCallback(id.x, id.y, id.z);
      }

      @group(0) @binding(0) var<uniform> sizeUniform: vec3u;

      var<private> dataBlockIndex: u32;

      @group(0) @binding(1) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 32>,
      }

      @group(0) @binding(2) var<storage, read_write> dataBuffer: array<SerializedLogData, 40>;

      var<private> dataByteIndex: u32;

      fn logSerializer() {}

      fn log_1() {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;
        logSerializer();
      }

      fn nextByteIndex() -> u32 {
        let i = dataByteIndex;
        dataByteIndex = dataByteIndex + 1u;
        return i;
      }

      fn serialize(arg: f32) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg);
      }

      fn logSerializer_1(arg: f32) {
        serialize(arg);
      }

      fn log_2(arg: f32) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 2;
        dataByteIndex = 0;
        logSerializer_1(arg);
      }

      fn serialize_1(arg: i32) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg);
      }

      fn logSerializer_2(arg: i32) {
        serialize_1(arg);
      }

      fn log_3(arg: i32) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 3;
        dataByteIndex = 0;
        logSerializer_2(arg);
      }

      fn serialize_2(arg: u32) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg;
      }

      fn logSerializer_3(arg: u32) {
        serialize_2(arg);
      }

      fn log_4(arg: u32) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 4;
        dataByteIndex = 0;
        logSerializer_3(arg);
      }

      fn serialize_3(arg: bool) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = u32(arg);
      }

      fn logSerializer_4(arg: bool) {
        serialize_3(arg);
      }

      fn log_5(arg: bool) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 5;
        dataByteIndex = 0;
        logSerializer_4(arg);
      }

      fn logSerializer_5() {}

      fn log_6() {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 6;
        dataByteIndex = 0;
        logSerializer_5();
      }

      fn logSerializer_6() {}

      fn log_7() {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 7;
        dataByteIndex = 0;
        logSerializer_6();
      }

      fn serialize_4(arg: vec2f) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.x);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.y);
      }

      fn logSerializer_7(arg: vec2f) {
        serialize_4(arg);
      }

      fn log_8(arg: vec2f) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 8;
        dataByteIndex = 0;
        logSerializer_7(arg);
      }

      fn serialize_5(arg: vec3f) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.x);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.y);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.z);
      }

      fn logSerializer_8(arg: vec3f) {
        serialize_5(arg);
      }

      fn log_9(arg: vec3f) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 9;
        dataByteIndex = 0;
        logSerializer_8(arg);
      }

      fn serialize_6(arg: vec4f) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.x);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.y);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.z);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.w);
      }

      fn logSerializer_9(arg: vec4f) {
        serialize_6(arg);
      }

      fn log_10(arg: vec4f) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 10;
        dataByteIndex = 0;
        logSerializer_9(arg);
      }

      fn logSerializer_10() {}

      fn log_11() {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 11;
        dataByteIndex = 0;
        logSerializer_10();
      }

      fn serialize_7(arg: vec2i) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.x);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.y);
      }

      fn logSerializer_11(arg: vec2i) {
        serialize_7(arg);
      }

      fn log_12(arg: vec2i) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 12;
        dataByteIndex = 0;
        logSerializer_11(arg);
      }

      fn serialize_8(arg: vec3i) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.x);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.y);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.z);
      }

      fn logSerializer_12(arg: vec3i) {
        serialize_8(arg);
      }

      fn log_13(arg: vec3i) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 13;
        dataByteIndex = 0;
        logSerializer_12(arg);
      }

      fn serialize_9(arg: vec4i) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.x);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.y);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.z);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.w);
      }

      fn logSerializer_13(arg: vec4i) {
        serialize_9(arg);
      }

      fn log_14(arg: vec4i) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 14;
        dataByteIndex = 0;
        logSerializer_13(arg);
      }

      fn logSerializer_14() {}

      fn log_15() {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 15;
        dataByteIndex = 0;
        logSerializer_14();
      }

      fn serialize_10(arg: vec2u) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg.x;
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg.y;
      }

      fn logSerializer_15(arg: vec2u) {
        serialize_10(arg);
      }

      fn log_16(arg: vec2u) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 16;
        dataByteIndex = 0;
        logSerializer_15(arg);
      }

      fn serialize_11(arg: vec3u) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg.x;
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg.y;
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg.z;
      }

      fn logSerializer_16(arg: vec3u) {
        serialize_11(arg);
      }

      fn log_17(arg: vec3u) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 17;
        dataByteIndex = 0;
        logSerializer_16(arg);
      }

      fn serialize_12(arg: vec4u) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg.x;
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg.y;
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg.z;
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg.w;
      }

      fn logSerializer_17(arg: vec4u) {
        serialize_12(arg);
      }

      fn log_18(arg: vec4u) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 18;
        dataByteIndex = 0;
        logSerializer_17(arg);
      }

      fn logSerializer_18() {}

      fn log_19() {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 19;
        dataByteIndex = 0;
        logSerializer_18();
      }

      fn serialize_13(arg: vec2<bool>) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = u32(arg.x);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = u32(arg.y);
      }

      fn logSerializer_19(arg: vec2<bool>) {
        serialize_13(arg);
      }

      fn log_20(arg: vec2<bool>) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 20;
        dataByteIndex = 0;
        logSerializer_19(arg);
      }

      fn serialize_14(arg: vec3<bool>) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = u32(arg.x);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = u32(arg.y);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = u32(arg.z);
      }

      fn logSerializer_20(arg: vec3<bool>) {
        serialize_14(arg);
      }

      fn log_21(arg: vec3<bool>) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 21;
        dataByteIndex = 0;
        logSerializer_20(arg);
      }

      fn serialize_15(arg: vec4<bool>) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = u32(arg.x);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = u32(arg.y);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = u32(arg.z);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = u32(arg.w);
      }

      fn logSerializer_21(arg: vec4<bool>) {
        serialize_15(arg);
      }

      fn log_22(arg: vec4<bool>) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 22;
        dataByteIndex = 0;
        logSerializer_21(arg);
      }

      fn logSerializer_22() {}

      fn log_23() {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 23;
        dataByteIndex = 0;
        logSerializer_22();
      }

      fn logSerializer_23() {}

      fn log_24() {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 24;
        dataByteIndex = 0;
        logSerializer_23();
      }

      fn serialize_16(arg: mat2x2f) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[0][0]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[0][1]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[1][0]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[1][1]);
      }

      fn logSerializer_24(arg: mat2x2f) {
        serialize_16(arg);
      }

      fn log_25(arg: mat2x2f) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 25;
        dataByteIndex = 0;
        logSerializer_24(arg);
      }

      fn serialize_17(arg: mat3x3f) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[0][0]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[0][1]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[0][2]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = 0u;
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[1][0]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[1][1]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[1][2]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = 0u;
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[2][0]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[2][1]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[2][2]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = 0u;
      }

      fn logSerializer_25(arg: mat3x3f) {
        serialize_17(arg);
      }

      fn log_26(arg: mat3x3f) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 26;
        dataByteIndex = 0;
        logSerializer_25(arg);
      }

      fn serialize_18(arg: mat4x4f) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[0][0]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[0][1]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[0][2]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[0][3]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[1][0]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[1][1]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[1][2]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[1][3]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[2][0]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[2][1]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[2][2]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[2][3]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[3][0]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[3][1]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[3][2]);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg[3][3]);
      }

      fn logSerializer_26(arg: mat4x4f) {
        serialize_18(arg);
      }

      fn log_27(arg: mat4x4f) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 27;
        dataByteIndex = 0;
        logSerializer_26(arg);
      }

      fn logSerializer_27() {}

      fn log_28() {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 28;
        dataByteIndex = 0;
        logSerializer_27();
      }

      fn logSerializer_28() {}

      fn log_29() {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 29;
        dataByteIndex = 0;
        logSerializer_28();
      }

      fn wrappedCallback(_arg_0: u32, _arg_1: u32, _arg_2: u32) {
        log_1();
        log_2(3.140000104904175f);
        log_3(-2000000000i);
        log_4(3000000000u);
        log_5(true);
        log_6();
        log_7();
        log_8(vec2f(1.100000023841858, -2.200000047683716));
        log_9(vec3f(10.100000381469727, -20.200000762939453, 30.299999237060547));
        log_10(vec4f(100.0999984741211, -200.1999969482422, 300.29998779296875, -400.3999938964844));
        log_11();
        log_12(vec2i(-1, -2));
        log_13(vec3i(-1, -2, -3));
        log_14(vec4i(-1, -2, -3, -4));
        log_15();
        log_16(vec2u(1, 2));
        log_17(vec3u(1, 2, 3));
        log_18(vec4u(1, 2, 3, 4));
        log_19();
        log_20(vec2<bool>(true, false));
        log_21(vec3<bool>(true, false, true));
        log_22(vec4<bool>(true, false, true, false));
        log_23();
        log_24();
        log_25(mat2x2f(0, 0.25, 0.5, 0.75));
        log_26(mat3x3f(0, 0.25, 0.5, 1, 1.25, 1.5, 2, 2.25, 2.5));
        log_27(mat4x4f(0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.25, 3.5, 3.75));
        log_28();
        log_29();
      }

      @compute @workgroup_size(1) fn mainCompute(@builtin(global_invocation_id) id: vec3u) {
        if (any(id >= sizeUniform)) {
          return;
        }
        wrappedCallback(id.x, id.y, id.z);
      }

      @group(0) @binding(0) var<uniform> sizeUniform: vec3u;

      struct SimpleStruct {
        vec: vec3u,
        num: u32,
      }

      var<private> dataBlockIndex: u32;

      @group(0) @binding(1) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 32>,
      }

      @group(0) @binding(2) var<storage, read_write> dataBuffer: array<SerializedLogData, 40>;

      var<private> dataByteIndex: u32;

      fn nextByteIndex() -> u32 {
        let i = dataByteIndex;
        dataByteIndex = dataByteIndex + 1u;
        return i;
      }

      fn serialize(arg: vec3u) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg.x;
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg.y;
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg.z;
      }

      fn serialize_1(arg: u32) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg;
      }

      fn compoundSerializer(arg: vec3u, arg_1: u32) {
        serialize(arg);
        serialize_1(arg_1);
      }

      fn structSerializer(arg: SimpleStruct) {
        compoundSerializer(arg.vec, arg.num);
      }

      fn logSerializer(arg: SimpleStruct) {
        structSerializer(arg);
      }

      fn log_1(arg: SimpleStruct) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;
        logSerializer(arg);
      }

      struct ComplexStruct {
        nested: SimpleStruct,
        bool: bool,
      }

      fn compoundSerializer_1(arg: vec3u, arg_1: u32) {
        serialize(arg);
        serialize_1(arg_1);
      }

      fn structSerializer_1(arg: SimpleStruct) {
        compoundSerializer_1(arg.vec, arg.num);
      }

      fn serialize_2(arg: bool) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = u32(arg);
      }

      fn compoundSerializer_2(arg: SimpleStruct, arg_1: bool) {
        structSerializer_1(arg);
        serialize_2(arg_1);
      }

      fn structSerializer_2(arg: ComplexStruct) {
        compoundSerializer_2(arg.nested, arg.bool);
      }

      fn logSerializer_1(arg: ComplexStruct) {
        structSerializer_2(arg);
      }

      fn log_2(arg: ComplexStruct) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 2;
        dataByteIndex = 0;
        logSerializer_1(arg);
      }

      fn arraySerializer(arg: array<u32, 2>) {
        serialize_1(arg[0]);
        serialize_1(arg[1]);
      }

      fn logSerializer_2(arg: array<u32, 2>) {
        arraySerializer(arg);
      }

      fn log_3(arg: array<u32, 2>) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 3;
        dataByteIndex = 0;
        logSerializer_2(arg);
      }

      fn arraySerializer_1(arg: array<u32, 2>) {
        serialize_1(arg[0]);
        serialize_1(arg[1]);
      }

      fn arraySerializer_2(arg: array<array<u32, 2>, 3>) {
        arraySerializer_1(arg[0]);
        arraySerializer_1(arg[1]);
        arraySerializer_1(arg[2]);
      }

      fn logSerializer_3(arg: array<array<u32, 2>, 3>) {
        arraySerializer_2(arg);
      }

      fn log_4(arg: array<array<u32, 2>, 3>) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 4;
        dataByteIndex = 0;
        logSerializer_3(arg);
      }

      fn wrappedCallback(_arg_0: u32, _arg_1: u32, _arg_2: u32) {
        let simpleStruct = SimpleStruct(vec3u(1, 2, 3), 4u);
        log_1(simpleStruct);
        let complexStruct = ComplexStruct(simpleStruct, true);
        log_2(complexStruct);
        let simpleArray = array<u32, 2>(1u, 2u);
        log_3(simpleArray);
        let complexArray = array<array<u32, 2>, 3>(array<u32, 2>(3u, 4u), array<u32, 2>(5u, 6u), array<u32, 2>(7u, 8u));
        log_4(complexArray);
      }

      @compute @workgroup_size(1) fn mainCompute(@builtin(global_invocation_id) id: vec3u) {
        if (any(id >= sizeUniform)) {
          return;
        }
        wrappedCallback(id.x, id.y, id.z);
      }

      @group(0) @binding(0) var<uniform> sizeUniform: vec3u;

      var<private> dataBlockIndex: u32;

      @group(0) @binding(1) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 32>,
      }

      @group(0) @binding(2) var<storage, read_write> dataBuffer: array<SerializedLogData, 40>;

      var<private> dataByteIndex: u32;

      fn logSerializer() {}

      fn log_1() {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;
        logSerializer();
      }

      fn logSerializer_1() {}

      fn log_2() {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 2;
        dataByteIndex = 0;
        logSerializer_1();
      }

      fn wrappedCallback(_arg_0: u32, _arg_1: u32, _arg_2: u32) {
        log_1();
        log_2();
      }

      @compute @workgroup_size(1) fn mainCompute(@builtin(global_invocation_id) id: vec3u) {
        if (any(id >= sizeUniform)) {
          return;
        }
        wrappedCallback(id.x, id.y, id.z);
      }

      @group(0) @binding(0) var<uniform> sizeUniform: vec3u;

      var<private> dataBlockIndex: u32;

      @group(0) @binding(1) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 32>,
      }

      @group(0) @binding(2) var<storage, read_write> dataBuffer: array<SerializedLogData, 40>;

      var<private> dataByteIndex: u32;

      fn nextByteIndex() -> u32 {
        let i = dataByteIndex;
        dataByteIndex = dataByteIndex + 1u;
        return i;
      }

      fn serialize(arg: u32) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg;
      }

      fn logSerializer(arg: u32) {
        serialize(arg);
      }

      fn log_1(arg: u32) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;
        logSerializer(arg);
      }

      fn wrappedCallback(x: u32, _arg_1: u32, _arg_2: u32) {
        log_1(x);
      }

      @compute @workgroup_size(256) fn mainCompute(@builtin(global_invocation_id) id: vec3u) {
        if (any(id >= sizeUniform)) {
          return;
        }
        wrappedCallback(id.x, id.y, id.z);
      }

      @group(0) @binding(0) var<uniform> sizeUniform: vec3u;

      var<private> dataBlockIndex: u32;

      @group(0) @binding(2) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 32>,
      }

      @group(0) @binding(3) var<storage, read_write> dataBuffer: array<SerializedLogData, 40>;

      var<private> dataByteIndex: u32;

      fn nextByteIndex() -> u32 {
        let i = dataByteIndex;
        dataByteIndex = dataByteIndex + 1u;
        return i;
      }

      fn serialize(arg: u32) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg;
      }

      fn logSerializer(arg: u32) {
        serialize(arg);
      }

      fn log_1(arg: u32) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;
        logSerializer(arg);
      }

      @group(0) @binding(1) var<uniform> indexUniform: u32;

      fn wrappedCallback(_arg_0: u32, _arg_1: u32, _arg_2: u32) {
        log_1(indexUniform);
      }

      @compute @workgroup_size(1) fn mainCompute(@builtin(global_invocation_id) id: vec3u) {
        if (any(id >= sizeUniform)) {
          return;
        }
        wrappedCallback(id.x, id.y, id.z);
      }

      @group(0) @binding(0) var<uniform> sizeUniform: vec3u;

      @group(0) @binding(1) var<uniform> logCountUniform: u32;

      var<private> dataBlockIndex: u32;

      @group(0) @binding(2) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 32>,
      }

      @group(0) @binding(3) var<storage, read_write> dataBuffer: array<SerializedLogData, 40>;

      var<private> dataByteIndex: u32;

      fn nextByteIndex() -> u32 {
        let i = dataByteIndex;
        dataByteIndex = dataByteIndex + 1u;
        return i;
      }

      fn serialize(arg: u32) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg;
      }

      fn logSerializer(arg: u32, arg_1: u32) {
        serialize(arg);
        serialize(arg_1);
      }

      fn log_1(arg: u32, arg_1: u32) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;
        logSerializer(arg, arg_1);
      }

      fn wrappedCallback(_arg_0: u32, _arg_1: u32, _arg_2: u32) {
        for (var i = 0u; i < logCountUniform; i++) {
          log_1(i + 1u, logCountUniform);
        }
      }

      @compute @workgroup_size(1) fn mainCompute(@builtin(global_invocation_id) id: vec3u) {
        if (any(id >= sizeUniform)) {
          return;
        }
        wrappedCallback(id.x, id.y, id.z);
      }

      @group(0) @binding(0) var<uniform> sizeUniform: vec3u;

      var<private> dataBlockIndex: u32;

      @group(0) @binding(1) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 32>,
      }

      @group(0) @binding(2) var<storage, read_write> dataBuffer: array<SerializedLogData, 40>;

      var<private> dataByteIndex: u32;

      fn nextByteIndex() -> u32 {
        let i = dataByteIndex;
        dataByteIndex = dataByteIndex + 1u;
        return i;
      }

      fn serialize(arg: i32) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg);
      }

      fn serialize_1(arg: f32) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg);
      }

      fn serialize_2(arg: vec4f) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.x);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.y);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.z);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.w);
      }

      fn logSerializer(arg: i32, arg_1: f32, arg_2: vec4f) {
        serialize(arg);
        serialize_1(arg_1);
        serialize_2(arg_2);
      }

      fn log_1(arg: i32, arg_1: f32, arg_2: vec4f) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;
        logSerializer(arg, arg_1, arg_2);
      }

      fn serialize_3(arg: vec3f) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.x);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.y);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.z);
      }

      fn logSerializer_1(arg: vec3f, arg_1: vec3f) {
        serialize_3(arg);
        serialize_3(arg_1);
      }

      fn log_2(arg: vec3f, arg_1: vec3f) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 2;
        dataByteIndex = 0;
        logSerializer_1(arg, arg_1);
      }

      fn wrappedCallback(_arg_0: u32, _arg_1: u32, _arg_2: u32) {
        log_1(987i, 1.26f, vec4f(1, 2, 3, 4));
        log_2(vec3f(1, 2, 3), vec3f(1, 2, 3));
      }

      @compute @workgroup_size(1) fn mainCompute(@builtin(global_invocation_id) id: vec3u) {
        if (any(id >= sizeUniform)) {
          return;
        }
        wrappedCallback(id.x, id.y, id.z);
      }

      @group(0) @binding(0) var<uniform> sizeUniform: vec3u;

      var<private> dataBlockIndex: u32;

      @group(0) @binding(1) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 32>,
      }

      @group(0) @binding(2) var<storage, read_write> dataBuffer: array<SerializedLogData, 40>;

      var<private> dataByteIndex: u32;

      fn logSerializer() {}

      fn log_1() {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;
        logSerializer();
      }

      fn logSerializer_1() {}

      fn log_2() {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 2;
        dataByteIndex = 0;
        logSerializer_1();
      }

      fn nextByteIndex() -> u32 {
        let i = dataByteIndex;
        dataByteIndex = dataByteIndex + 1u;
        return i;
      }

      fn serialize(arg: i32) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg);
      }

      fn logSerializer_2(arg: i32) {
        serialize(arg);
      }

      fn log_3(arg: i32) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 3;
        dataByteIndex = 0;
        logSerializer_2(arg);
      }

      fn logSerializer_3(arg: i32) {
        serialize(arg);
      }

      fn log_4(arg: i32) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 4;
        dataByteIndex = 0;
        logSerializer_3(arg);
      }

      fn logSerializer_4(arg: i32) {
        serialize(arg);
      }

      fn log_5(arg: i32) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 5;
        dataByteIndex = 0;
        logSerializer_4(arg);
      }

      fn logSerializer_5(arg: i32) {
        serialize(arg);
      }

      fn log_6(arg: i32) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 6;
        dataByteIndex = 0;
        logSerializer_5(arg);
      }

      fn logSerializer_6(arg: i32) {
        serialize(arg);
      }

      fn log_7(arg: i32) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 7;
        dataByteIndex = 0;
        logSerializer_6(arg);
      }

      fn wrappedCallback(_arg_0: u32, _arg_1: u32, _arg_2: u32) {
        log_1();
        log_2();
        log_3(1i);
        log_4(2i);
        log_5(3i);
        log_6(4i);
        log_7(5i);
      }

      @compute @workgroup_size(1) fn mainCompute(@builtin(global_invocation_id) id: vec3u) {
        if (any(id >= sizeUniform)) {
          return;
        }
        wrappedCallback(id.x, id.y, id.z);
      }

      var<private> dataBlockIndex: u32;

      @group(0) @binding(0) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 32>,
      }

      @group(0) @binding(1) var<storage, read_write> dataBuffer: array<SerializedLogData, 40>;

      var<private> dataByteIndex: u32;

      fn nextByteIndex() -> u32 {
        let i = dataByteIndex;
        dataByteIndex = dataByteIndex + 1u;
        return i;
      }

      fn serialize(arg: f32) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg);
      }

      fn logSerializer(arg: f32, arg_1: f32) {
        serialize(arg);
        serialize(arg_1);
      }

      fn log_1(arg: f32, arg_1: f32) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;
        logSerializer(arg, arg_1);
      }

      @fragment fn mainFragment(@builtin(position) pos: vec4f) -> @location(0) vec4f {
        log_1(pos.x, pos.y);
        return vec4f(0.7689999938011169, 0.3919999897480011, 1, 1);
      }

      struct mainVertex_Output {
        @builtin(position) pos: vec4f,
      }

      @vertex fn mainVertex(@builtin(vertex_index) vertexIndex: u32) -> mainVertex_Output {
        let positions = array<vec2f, 3>(vec2f(0, 0.5), vec2f(-0.5), vec2f(0.5, -0.5));
        return mainVertex_Output(vec4f(positions[vertexIndex], 0f, 1f));
      }

      var<private> dataBlockIndex: u32;

      @group(0) @binding(0) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 32>,
      }

      @group(0) @binding(1) var<storage, read_write> dataBuffer: array<SerializedLogData, 40>;

      var<private> dataByteIndex: u32;

      fn nextByteIndex() -> u32 {
        let i = dataByteIndex;
        dataByteIndex = dataByteIndex + 1u;
        return i;
      }

      fn serialize(arg: f32) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg);
      }

      fn logSerializer(arg: f32, arg_1: f32) {
        serialize(arg);
        serialize(arg_1);
      }

      fn log_1(arg: f32, arg_1: f32) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;
        logSerializer(arg, arg_1);
      }

      @fragment fn mainFragment(@builtin(position) pos: vec4f) -> @location(0) vec4f {
        log_1(pos.x, pos.y);
        return vec4f(0.7689999938011169, 0.3919999897480011, 1, 1);
      }

      struct mainVertex_Output {
        @builtin(position) pos: vec4f,
      }

      @vertex fn mainVertex(@builtin(vertex_index) vertexIndex: u32) -> mainVertex_Output {
        let positions = array<vec2f, 3>(vec2f(0, 0.5), vec2f(-0.5), vec2f(0.5, -0.5));
        return mainVertex_Output(vec4f(positions[vertexIndex], 0f, 1f));
      }

      @group(0) @binding(0) var<uniform> sizeUniform: vec3u;

      var<private> dataBlockIndex: u32;

      @group(0) @binding(1) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 32>,
      }

      @group(0) @binding(2) var<storage, read_write> dataBuffer: array<SerializedLogData, 40>;

      var<private> dataByteIndex: u32;

      fn nextByteIndex() -> u32 {
        let i = dataByteIndex;
        dataByteIndex = dataByteIndex + 1u;
        return i;
      }

      fn serialize(arg: u32) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg;
      }

      fn logSerializer(arg: u32) {
        serialize(arg);
      }

      fn log_1(arg: u32) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;
        logSerializer(arg);
      }

      fn logSerializer_1(arg: u32) {
        serialize(arg);
      }

      fn log_2(arg: u32) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 2;
        dataByteIndex = 0;
        logSerializer_1(arg);
      }

      fn logSerializer_2(arg: u32) {
        serialize(arg);
      }

      fn log_3(arg: u32) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 40) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 3;
        dataByteIndex = 0;
        logSerializer_2(arg);
      }

      fn wrappedCallback(x: u32, _arg_1: u32, _arg_2: u32) {
        log_1(x);
        log_2(x);
        log_3(x);
      }

      @compute @workgroup_size(256) fn mainCompute(@builtin(global_invocation_id) id: vec3u) {
        if (any(id >= sizeUniform)) {
          return;
        }
        wrappedCallback(id.x, id.y, id.z);
      }"
    `);
  });
});
