import { describe, expect, vi } from 'vitest';
import { it } from 'typegpu-testing-utility';
import { tgpu, d, unstable_linker } from 'typegpu';

describe('WgslGenerator with console.log', () => {
  it('Parses console.log in a stray function to a comment and warns', () => {
    using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const fn = tgpu.fn([])(() => {
      console.log(987);
    });

    expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`"fn fn_1() {}"`);

    expect(consoleWarnSpy.mock.calls[0]).toMatchInlineSnapshot(`
      [
        "⚠️ [fallback] ",
        "'console.log' is only supported when resolving pipelines.",
      ]
    `);
    expect(consoleWarnSpy).toHaveBeenCalledTimes(1);
  });

  it('Ignores console.logs in vertex shaders', () => {
    const myLog = (n: number) => {
      'use gpu';
      console.log(n);
    };

    const vs = tgpu.vertexFn({ out: { pos: d.builtin.position } })(() => {
      myLog(5);
      console.log(6);
      return { pos: d.vec4f() };
    });
    expect(tgpu.resolve([vs])).toMatchInlineSnapshot(`
      "fn myLog(n: i32) {}

      struct vs_Output {
        @builtin(position) pos: vec4f,
      }

      @vertex fn vs() -> vs_Output {
        myLog(5i);
        return vs_Output(vec4f());
      }"
    `);
  });

  it('Ignores console.log in a fragment shader resolved without a pipeline', () => {
    const fs = tgpu.fragmentFn({ out: d.vec4f })(() => {
      console.log(d.u32(321));
      return d.vec4f();
    });

    expect(tgpu.resolve([fs])).toMatchInlineSnapshot(`
      "@fragment fn fs() -> @location(0) vec4f {
        return vec4f();
      }"
    `);
  });

  it('Parses a single console.log in a render pipeline', ({ root }) => {
    const vs = tgpu.vertexFn({ out: { pos: d.builtin.position } })(() => {
      return { pos: d.vec4f() };
    });
    const fs = tgpu.fragmentFn({ out: d.vec4f })(() => {
      console.log(d.u32(321));
      return d.vec4f();
    });

    const pipeline = root.createRenderPipeline({
      vertex: vs,
      fragment: fs,
      targets: { format: 'rg8unorm' },
    });

    expect(tgpu.resolve([pipeline])).toMatchInlineSnapshot(`
      "var<private> dataBlockIndex: u32;

      @group(0) @binding(0) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 63>,
      }

      @group(0) @binding(1) var<storage, read_write> dataBuffer: array<SerializedLogData, 64>;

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
        if (dataBlockIndex >= 64) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;
        logSerializer(arg);
      }

      @fragment fn fs() -> @location(0) vec4f {
        log_1(321u);
        return vec4f();
      }

      struct vs_Output {
        @builtin(position) pos: vec4f,
      }

      @vertex fn vs() -> vs_Output {
        return vs_Output(vec4f());
      }"
    `);
  });

  it('Generates an overload for a function used on both stages', ({ root }) => {
    using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const myLog = (n: number) => {
      'use gpu';
      console.log(n);
    };

    const vs = tgpu.vertexFn({ out: { pos: d.builtin.position } })(() => {
      myLog(6);
      return { pos: d.vec4f() };
    });
    const fs = tgpu.fragmentFn({ out: d.vec4f })(() => {
      myLog(7);
      return d.vec4f();
    });

    const pipeline = root.createRenderPipeline({
      vertex: vs,
      fragment: fs,
      targets: { format: 'rg8unorm' },
    });

    expect(tgpu.resolve([pipeline])).toMatchInlineSnapshot(`
      "var<private> dataBlockIndex: u32;

      @group(0) @binding(0) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 63>,
      }

      @group(0) @binding(1) var<storage, read_write> dataBuffer: array<SerializedLogData, 64>;

      var<private> dataByteIndex: u32;

      fn nextByteIndex() -> u32 {
        let i = dataByteIndex;
        dataByteIndex = dataByteIndex + 1u;
        return i;
      }

      fn serialize(arg: i32) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg);
      }

      fn logSerializer(arg: i32) {
        serialize(arg);
      }

      fn log_1(arg: i32) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 64) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;
        logSerializer(arg);
      }

      fn myLog(n: i32) {
        log_1(n);
      }

      @fragment fn fs() -> @location(0) vec4f {
        myLog(7i);
        return vec4f();
      }

      fn myLog_1(n: i32) {}

      struct vs_Output {
        @builtin(position) pos: vec4f,
      }

      @vertex fn vs() -> vs_Output {
        myLog_1(6i);
        return vs_Output(vec4f());
      }"
    `);

    expect(consoleWarnSpy.mock.calls[0]).toMatchInlineSnapshot(`
      [
        "⚠️ [suspicious] ",
        "'console' operations are not supported in vertex shaders.",
      ]
    `);
    expect(consoleWarnSpy).toHaveBeenCalledTimes(1);
  });

  it('Works for shellless entry functions', ({ root }) => {
    const myLog = (n: number) => {
      'use gpu';
      console.log(n);
    };

    const vs = () => {
      'use gpu';
      myLog(6);
      // A vertex shader has to output a position (the old snapshot had none and was invalid WGSL)
      return { $position: d.vec4f() };
    };
    const fs = () => {
      'use gpu';
      myLog(7);
      return d.vec4f();
    };

    const pipeline = root.createRenderPipeline({
      vertex: vs,
      fragment: fs,
      targets: { format: 'rg8unorm' },
    });

    expect(tgpu.resolve([pipeline])).toMatchInlineSnapshot(`
      "var<private> dataBlockIndex: u32;

      @group(0) @binding(0) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 63>,
      }

      @group(0) @binding(1) var<storage, read_write> dataBuffer: array<SerializedLogData, 64>;

      var<private> dataByteIndex: u32;

      fn nextByteIndex() -> u32 {
        let i = dataByteIndex;
        dataByteIndex = dataByteIndex + 1u;
        return i;
      }

      fn serialize(arg: i32) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg);
      }

      fn logSerializer(arg: i32) {
        serialize(arg);
      }

      fn log_1(arg: i32) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 64) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;
        logSerializer(arg);
      }

      fn myLog(n: i32) {
        log_1(n);
      }

      @fragment fn fs() -> @location(0) vec4f {
        myLog(7i);
        return vec4f();
      }

      fn myLog_1(n: i32) {}

      struct VertexOut {
        @builtin(position) position: vec4f,
      }

      @vertex fn vs() -> VertexOut {
        myLog_1(6i);
        return VertexOut(vec4f());
      }"
    `);
  });

  it('Creates no log buffers when resolving a pipeline without console.log', ({ root }) => {
    using createMutableSpy = vi.spyOn(root, 'createMutable');
    const fn = tgpu.computeFn({ workgroupSize: [1] })(() => {});

    const pipeline = root.createComputePipeline({ compute: fn });
    tgpu.resolve([pipeline]);

    expect(createMutableSpy).not.toHaveBeenCalled();
  });

  it('generates logs for a pipeline after describing its helper without a root', ({ root }) => {
    using _ = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const helper = () => {
      'use gpu';
      console.log('a', 1);
    };
    const compute = tgpu.computeFn({ workgroupSize: [1] })(() => {
      'use gpu';
      helper();
    });
    const pipeline = root.createComputePipeline({ compute });
    const linker = unstable_linker();

    linker.describe([helper]);
    const rootless = linker.output([helper]);
    expect(rootless.logResources).toBeUndefined();
    expect(rootless.declarations).toHaveLength(1);
    expect(rootless.code).not.toContain('atomicAdd(');
    linker.describe([pipeline]);
    const result = linker.output([pipeline]);

    expect(result.logResources?.logIdToMeta.size).toBe(1);
    expect(result.code).toContain('atomicAdd(');
    expect(result.declarations).not.toContain(rootless.declarations[0]);
  });

  it('Parses a single console.log in a compute pipeline', ({ root }) => {
    const fn = tgpu.computeFn({
      workgroupSize: [1],
      in: { gid: d.builtin.globalInvocationId },
    })(() => {
      console.log(d.u32(10));
    });

    const pipeline = root.createComputePipeline({ compute: fn });

    expect(tgpu.resolve([pipeline])).toMatchInlineSnapshot(`
      "var<private> dataBlockIndex: u32;

      @group(0) @binding(0) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 63>,
      }

      @group(0) @binding(1) var<storage, read_write> dataBuffer: array<SerializedLogData, 64>;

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
        if (dataBlockIndex >= 64) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;
        logSerializer(arg);
      }

      @compute @workgroup_size(1) fn fn_1() {
        log_1(10u);
      }"
    `);
  });

  it('Parses two console.logs in a compute pipeline', ({ root }) => {
    const fn = tgpu.computeFn({
      workgroupSize: [1],
      in: { gid: d.builtin.globalInvocationId },
    })(() => {
      console.log(d.u32(10));
      console.log(d.u32(20));
    });

    const pipeline = root.createComputePipeline({
      compute: fn,
    });

    expect(tgpu.resolve([pipeline])).toMatchInlineSnapshot(`
      "var<private> dataBlockIndex: u32;

      @group(0) @binding(0) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 63>,
      }

      @group(0) @binding(1) var<storage, read_write> dataBuffer: array<SerializedLogData, 64>;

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
        if (dataBlockIndex >= 64) {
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
        if (dataBlockIndex >= 64) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 2;
        dataByteIndex = 0;
        logSerializer_1(arg);
      }

      @compute @workgroup_size(1) fn fn_1() {
        log_1(10u);
        log_2(20u);
      }"
    `);
  });

  it('Parses console.logs with more arguments in a compute pipeline', ({ root }) => {
    const fn = tgpu.computeFn({
      workgroupSize: [1],
      in: { gid: d.builtin.globalInvocationId },
    })(() => {
      console.log(
        'string arguments should be omitted in wgsl',
        d.u32(10),
        d.vec3u(2, 3, 4),
        d.u32(50),
      );
    });

    const pipeline = root.createComputePipeline({
      compute: fn,
    });

    expect(tgpu.resolve([pipeline])).toMatchInlineSnapshot(`
      "var<private> dataBlockIndex: u32;

      @group(0) @binding(0) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 63>,
      }

      @group(0) @binding(1) var<storage, read_write> dataBuffer: array<SerializedLogData, 64>;

      var<private> dataByteIndex: u32;

      fn nextByteIndex() -> u32 {
        let i = dataByteIndex;
        dataByteIndex = dataByteIndex + 1u;
        return i;
      }

      fn serialize(arg: u32) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg;
      }

      fn serialize_1(arg: vec3u) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg.x;
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg.y;
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg.z;
      }

      fn logSerializer(arg: u32, arg_1: vec3u, arg_2: u32) {
        serialize(arg);
        serialize_1(arg_1);
        serialize(arg_2);
      }

      fn log_1(arg: u32, arg_1: vec3u, arg_2: u32) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 64) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;
        logSerializer(arg, arg_1, arg_2);
      }

      @compute @workgroup_size(1) fn fn_1() {
        log_1(10u, vec3u(2, 3, 4), 50u);
      }"
    `);
  });

  it('Parses console.logs with nested arrays/structs pipeline', ({ root }) => {
    const SimpleArray = d.arrayOf(d.u32, 4);
    const SimpleStruct = d.struct({ id: d.u32, data: SimpleArray });
    const ComplexArray = d.arrayOf(SimpleStruct, 3);
    const ComplexStruct = d.struct({ pos: d.vec3f, data: ComplexArray });

    const fn = tgpu.computeFn({
      workgroupSize: [1],
      in: { gid: d.builtin.globalInvocationId },
    })(() => {
      const complexStruct = ComplexStruct({
        data: ComplexArray([
          SimpleStruct({ id: 0, data: SimpleArray([9, 8, 7, 6]) }),
          SimpleStruct({ id: 1, data: SimpleArray([8, 7, 6, 5]) }),
          SimpleStruct({ id: 2, data: SimpleArray([7, 6, 5, 4]) }),
        ]),
        pos: d.vec3f(1, 2, 3),
      });
      console.log(complexStruct);
    });

    const pipeline = root.createComputePipeline({ compute: fn });

    expect(tgpu.resolve([pipeline])).toMatchInlineSnapshot(`
      "struct SimpleStruct {
        id: u32,
        data: array<u32, 4>,
      }

      struct ComplexStruct {
        pos: vec3f,
        data: array<SimpleStruct, 3>,
      }

      var<private> dataBlockIndex: u32;

      @group(0) @binding(0) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 63>,
      }

      @group(0) @binding(1) var<storage, read_write> dataBuffer: array<SerializedLogData, 64>;

      var<private> dataByteIndex: u32;

      fn nextByteIndex() -> u32 {
        let i = dataByteIndex;
        dataByteIndex = dataByteIndex + 1u;
        return i;
      }

      fn serialize(arg: vec3f) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.x);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.y);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.z);
      }

      fn serialize_1(arg: u32) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = arg;
      }

      fn arraySerializer(arg: array<u32, 4>) {
        serialize_1(arg[0]);
        serialize_1(arg[1]);
        serialize_1(arg[2]);
        serialize_1(arg[3]);
      }

      fn compoundSerializer(arg: u32, arg_1: array<u32, 4>) {
        serialize_1(arg);
        arraySerializer(arg_1);
      }

      fn structSerializer(arg: SimpleStruct) {
        compoundSerializer(arg.id, arg.data);
      }

      fn arraySerializer_1(arg: array<SimpleStruct, 3>) {
        structSerializer(arg[0]);
        structSerializer(arg[1]);
        structSerializer(arg[2]);
      }

      fn compoundSerializer_1(arg: vec3f, arg_1: array<SimpleStruct, 3>) {
        serialize(arg);
        arraySerializer_1(arg_1);
      }

      fn structSerializer_1(arg: ComplexStruct) {
        compoundSerializer_1(arg.pos, arg.data);
      }

      fn logSerializer(arg: ComplexStruct) {
        structSerializer_1(arg);
      }

      fn log_1(arg: ComplexStruct) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 64) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;
        logSerializer(arg);
      }

      @compute @workgroup_size(1) fn fn_1() {
        let complexStruct = ComplexStruct(vec3f(1, 2, 3), array<SimpleStruct, 3>(SimpleStruct(0u, array<u32, 4>(9u, 8u, 7u, 6u)), SimpleStruct(1u, array<u32, 4>(8u, 7u, 6u, 5u)), SimpleStruct(2u, array<u32, 4>(7u, 6u, 5u, 4u))));
        log_1(complexStruct);
      }"
    `);
  });

  it('Throws when not enough space to serialize console.log', ({ root }) => {
    const fn = tgpu.computeFn({
      workgroupSize: [1],
      in: { gid: d.builtin.globalInvocationId },
    })(() => {
      // default limit is 252 bytes
      console.log(
        d.vec4u(912, 913, 914, 915),
        d.vec4u(922, 923, 924, 925),
        d.vec4u(932, 933, 934, 935),
        d.vec4u(942, 943, 944, 945),
        d.vec4u(812, 813, 814, 815),
        d.vec4u(822, 823, 824, 825),
        d.vec4u(832, 833, 834, 835),
        d.vec4u(842, 843, 844, 845),
        d.vec4u(712, 713, 714, 715),
        d.vec4u(722, 723, 724, 725),
        d.vec4u(732, 733, 734, 735),
        d.vec4u(742, 743, 744, 745),
        d.vec4u(612, 613, 614, 615),
        d.vec4u(622, 623, 624, 625),
        d.vec4u(632, 633, 634, 635),
        d.vec4u(642, 643, 644, 645),
      );
    });

    const pipeline = root.createComputePipeline({ compute: fn });

    expect(() => tgpu.resolve([pipeline])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - computePipeline:pipeline
      - computePipelineCore
      - computeFn:fn: Logged data needs to fit in 252 bytes (one of the logs requires 256 bytes). Consider increasing the limit by passing appropriate options to tgpu.init().]
    `);
  });

  it('Throws when using an unsupported feature', ({ root }) => {
    const fn = tgpu.computeFn({
      workgroupSize: [1],
      in: { gid: d.builtin.globalInvocationId },
    })(() => {
      console.trace();
    });

    const pipeline = root.createComputePipeline({ compute: fn });

    expect(() => tgpu.resolve([pipeline])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - computePipeline:pipeline
      - computePipelineCore
      - computeFn:fn: Unsupported console functionality 'console.trace()'.]
    `);
  });

  it('works with implicit pointers', ({ root }) => {
    const myUniform = root.createUniform(d.vec2f);
    const myPipeline = root.createGuardedComputePipeline((x) => {
      'use gpu';
      const v = myUniform.$;
      console.log(v);
    });

    expect(tgpu.resolve([myPipeline.pipeline])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> sizeUniform: vec3u;

      @group(0) @binding(1) var<uniform> myUniform: vec2f;

      var<private> dataBlockIndex: u32;

      @group(0) @binding(2) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 63>,
      }

      @group(0) @binding(3) var<storage, read_write> dataBuffer: array<SerializedLogData, 64>;

      var<private> dataByteIndex: u32;

      fn nextByteIndex() -> u32 {
        let i = dataByteIndex;
        dataByteIndex = dataByteIndex + 1u;
        return i;
      }

      fn serialize(arg: vec2f) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.x);
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(arg.y);
      }

      fn logSerializer(arg: vec2f) {
        serialize(arg);
      }

      fn log_1(arg: vec2f) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 64) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;
        logSerializer(arg);
      }

      fn wrappedCallback(x: u32, _arg_1: u32, _arg_2: u32) {
        let v = &myUniform;
        log_1(*v);
      }

      @compute @workgroup_size(256) fn mainCompute(@builtin(global_invocation_id) id: vec3u) {
        if (any(id >= sizeUniform)) {
          return;
        }
        wrappedCallback(id.x, id.y, id.z);
      }"
    `);
  });

  it('works with detached methods', ({ root }) => {
    const log = console.log;
    const myPipeline = root.createGuardedComputePipeline((x) => {
      'use gpu';
      log();
    });

    expect(tgpu.resolve([myPipeline.pipeline])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> sizeUniform: vec3u;

      var<private> dataBlockIndex: u32;

      @group(0) @binding(1) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 63>,
      }

      @group(0) @binding(2) var<storage, read_write> dataBuffer: array<SerializedLogData, 64>;

      var<private> dataByteIndex: u32;

      fn logSerializer() {}

      fn log_1() {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 64) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;
        logSerializer();
      }

      fn wrappedCallback(x: u32, _arg_1: u32, _arg_2: u32) {
        log_1();
      }

      @compute @workgroup_size(256) fn mainCompute(@builtin(global_invocation_id) id: vec3u) {
        if (any(id >= sizeUniform)) {
          return;
        }
        wrappedCallback(id.x, id.y, id.z);
      }"
    `);
  });

  it('works with template literal', ({ root }) => {
    const myPipeline = root.createGuardedComputePipeline((x) => {
      'use gpu';
      console.log(`first ${4 + 4} last`);
    });

    expect(tgpu.resolve([myPipeline.pipeline])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> sizeUniform: vec3u;

      var<private> dataBlockIndex: u32;

      @group(0) @binding(1) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 63>,
      }

      @group(0) @binding(2) var<storage, read_write> dataBuffer: array<SerializedLogData, 64>;

      var<private> dataByteIndex: u32;

      fn nextByteIndex() -> u32 {
        let i = dataByteIndex;
        dataByteIndex = dataByteIndex + 1u;
        return i;
      }

      fn serializeI32(n: i32) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(n);
      }

      fn log1serializer(_arg_0: i32) {
        serializeI32(_arg_0);
      }

      fn log1(_arg_0: i32) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 64) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;

        log1serializer(_arg_0);
      }

      fn wrappedCallback(x: u32, _arg_1: u32, _arg_2: u32) {
        log1(8i);
      }

      @compute @workgroup_size(256, 1, 1) fn mainCompute(@builtin(global_invocation_id) id: vec3u) {
        if (any(id >= sizeUniform)) {
          return;
        }
        wrappedCallback(id.x, id.y, id.z);
      }"
    `);
  });

  it('works with template literal that contains a function call', ({ root }) => {
    const helper = () => {
      'use gpu';
      return 4;
    };

    const myPipeline = root.createGuardedComputePipeline((x) => {
      'use gpu';
      console.log(`first ${4 + helper()} last`);
    });

    expect(tgpu.resolve([myPipeline.pipeline])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> sizeUniform: vec3u;

      fn helper() -> i32 {
        return 4;
      }

      var<private> dataBlockIndex: u32;

      @group(0) @binding(1) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 63>,
      }

      @group(0) @binding(2) var<storage, read_write> dataBuffer: array<SerializedLogData, 64>;

      var<private> dataByteIndex: u32;

      fn nextByteIndex() -> u32 {
        let i = dataByteIndex;
        dataByteIndex = dataByteIndex + 1u;
        return i;
      }

      fn serializeI32(n: i32) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(n);
      }

      fn log1serializer(_arg_0: i32) {
        serializeI32(_arg_0);
      }

      fn log1(_arg_0: i32) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 64) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;

        log1serializer(_arg_0);
      }

      fn wrappedCallback(x: u32, _arg_1: u32, _arg_2: u32) {
        log1((4i + helper()));
      }

      @compute @workgroup_size(256, 1, 1) fn mainCompute(@builtin(global_invocation_id) id: vec3u) {
        if (any(id >= sizeUniform)) {
          return;
        }
        wrappedCallback(id.x, id.y, id.z);
      }"
    `);
  });

  it('works with template literal that contains complex quasis', ({ root }) => {
    const myPipeline = root.createGuardedComputePipeline((x) => {
      'use gpu';
      console.log(
        `Log with template literal: \`first\` \n new line \n another line with slash: \\`,
      );
    });

    expect(tgpu.resolve([myPipeline.pipeline])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> sizeUniform: vec3u;

      var<private> dataBlockIndex: u32;

      @group(0) @binding(1) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 63>,
      }

      @group(0) @binding(2) var<storage, read_write> dataBuffer: array<SerializedLogData, 64>;

      var<private> dataByteIndex: u32;

      fn log1serializer() {

      }

      fn log1() {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 64) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;

        log1serializer();
      }

      fn wrappedCallback(x: u32, _arg_1: u32, _arg_2: u32) {
        log1();
      }

      @compute @workgroup_size(256, 1, 1) fn mainCompute(@builtin(global_invocation_id) id: vec3u) {
        if (any(id >= sizeUniform)) {
          return;
        }
        wrappedCallback(id.x, id.y, id.z);
      }"
    `);
  });

  it('works with nested template literals', ({ root }) => {
    const myPipeline = root.createGuardedComputePipeline((x) => {
      'use gpu';
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-template-expression
      console.log(`The value is: ${`nested ${4 + 4}`}`);
    });

    expect(tgpu.resolve([myPipeline.pipeline])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> sizeUniform: vec3u;

      var<private> dataBlockIndex: u32;

      @group(0) @binding(1) var<storage, read_write> indexBuffer: atomic<u32>;

      struct SerializedLogData {
        id: u32,
        serializedData: array<u32, 63>,
      }

      @group(0) @binding(2) var<storage, read_write> dataBuffer: array<SerializedLogData, 64>;

      var<private> dataByteIndex: u32;

      fn nextByteIndex() -> u32 {
        let i = dataByteIndex;
        dataByteIndex = dataByteIndex + 1u;
        return i;
      }

      fn serializeI32(n: i32) {
        dataBuffer[dataBlockIndex].serializedData[nextByteIndex()] = bitcast<u32>(n);
      }

      fn log1serializer(_arg_0: i32) {
        serializeI32(_arg_0);
      }

      fn log1(_arg_0: i32) {
        dataBlockIndex = atomicAdd(&indexBuffer, 1);
        if (dataBlockIndex >= 64) {
          return;
        }
        dataBuffer[dataBlockIndex].id = 1;
        dataByteIndex = 0;

        log1serializer(_arg_0);
      }

      fn wrappedCallback(x: u32, _arg_1: u32, _arg_2: u32) {
        log1(8i);
      }

      @compute @workgroup_size(256, 1, 1) fn mainCompute(@builtin(global_invocation_id) id: vec3u) {
        if (any(id >= sizeUniform)) {
          return;
        }
        wrappedCallback(id.x, id.y, id.z);
      }"
    `);
  });
});
