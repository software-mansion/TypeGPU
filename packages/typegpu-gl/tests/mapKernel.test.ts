import { describe, expect, vi } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { initWithGL } from '@typegpu/gl';
import { resolveGlslMapKernel } from './utils/glslCompiler.ts';
import { it } from './utils/extendedTest.ts';

const gidIn = { gid: d.builtin.globalInvocationId };
type GidIn = { gid: d.v3u };

/** The problem a kernel is rejected for, the part of the message in parentheses */
function problemOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    const match = /as a map' \((.*)\)\. Use WebGPU/s.exec((error as Error).message);
    return match?.[1] ?? (error as Error).message;
  }
  throw new Error('Expected the kernel to be rejected.');
}

describe('map kernel analysis', () => {
  it('accepts writes at global_invocation_id.x, directly or through lets, calls and pointers', ({
    gl,
  }) => {
    const root = initWithGL({ gl });
    const out = root.createMutable(d.arrayOf(d.vec3f, 64));
    const input = root.createReadonly(d.arrayOf(d.f32, 64));

    const scaleOwn = tgpu.fn([d.u32, d.f32])((index, by) => {
      'use gpu';
      // A pointer to the invocation's own element, read and written
      const own = out.$[index] as d.v3f;
      own.x = own.x * by;
    });
    const main = tgpu.computeFn({ in: gidIn, workgroupSize: [32] })(({ gid }) => {
      'use gpu';
      const i = gid.x;
      const j = d.u32(i);
      out.$[i] = d.vec3f(input.$[j] as number, d.f32(gid[0]), 1);
      (out.$[j] as d.v3f).y += 2;
      scaleOwn(j, 3);
    });

    const { kernel, fragment } = resolveGlslMapKernel([main]);
    expect(kernel.output[2]).toBe('out');
    expect(kernel.elementType).toEqual([292 - 3, 258]);
    expect(kernel.stride).toBe(16);
    expect(kernel.workgroupSize).toEqual([32, 1, 1]);
    // Writes and reads of the own element go to a private variable
    expect(fragment).toContain('outElement = vec3(inputLoad(j), float(gid.x), 1.0);');
    expect(fragment).toContain('outElement.y += 2.0;');
    expect(fragment).toContain('outElement.x = (outElement.x * by);');
  });

  it('accepts the callback of a guarded pipeline, and packs 4, 2 or 1 elements into a texel', ({
    gl,
  }) => {
    const root = initWithGL({ gl });
    const strides = ([d.u32, d.vec2i, d.vec4f] as const).map((schema) => {
      const out = root.createMutable(d.arrayOf(schema as d.AnyWgslData, 64));
      const main = tgpu.computeFn({ in: gidIn, workgroupSize: [64] })(({ gid }) => {
        'use gpu';
        out.$[gid.x] = (schema as unknown as (x: number) => never)(gid.x);
      });
      const { kernel, fragment } = resolveGlslMapKernel([main]);
      return [kernel.stride, fragment.match(/uint invocation = /g)?.length];
    });
    expect(strides).toEqual([
      [4, 4],
      [8, 2],
      [16, 1],
    ]);
  });

  it('rejects writes and reads of other elements, with the offending expression', ({ gl }) => {
    const root = initWithGL({ gl });
    const out = root.createMutable(d.arrayOf(d.f32, 64));
    const single = root.createMutable(d.f32);
    const kernel = (body: (input: GidIn) => undefined) =>
      tgpu.computeFn({ in: gidIn, workgroupSize: [64] })(body);

    expect(
      problemOf(() =>
        resolveGlslMapKernel([
          kernel(({ gid }) => {
            'use gpu';
            out.$[gid.x + 1] = 1;
          }),
        ]),
      ),
    ).toBe(
      "the write `out[(gid.x + 1u)] = 1f` isn't indexed by global_invocation_id.x. Each invocation may only write the element at its own index",
    );
    expect(
      problemOf(() =>
        resolveGlslMapKernel([
          kernel(({ gid }) => {
            'use gpu';
            out.$[gid.y] = 1;
          }),
        ]),
      ),
    ).toBe(
      "the write `out[gid.y] = 1f` isn't indexed by global_invocation_id.x. Each invocation may only write the element at its own index",
    );
    expect(
      problemOf(() =>
        resolveGlslMapKernel([
          kernel(({ gid }) => {
            'use gpu';
            out.$[gid.x] = out.$[0] as number;
          }),
        ]),
      ),
    ).toBe(
      "the read `out[0i]` isn't indexed by global_invocation_id.x, and 'out' is written by the kernel. Each invocation may only read the element at its own index of the buffer it writes",
    );
    expect(
      problemOf(() =>
        resolveGlslMapKernel([
          kernel(({ gid }) => {
            'use gpu';
            single.$ = d.f32(gid.x);
          }),
        ]),
      ),
    ).toBe(
      "the write `single = f32(gid.x)` isn't indexed by global_invocation_id.x. Each invocation may only write the element at its own index",
    );
  });

  it('rejects atomics, barriers, workgroup memory, and more than one written buffer', ({ gl }) => {
    const root = initWithGL({ gl });
    const out = root.createMutable(d.arrayOf(d.f32, 64));
    const other = root.createMutable(d.arrayOf(d.f32, 64));
    const counters = root.createMutable(d.arrayOf(d.atomic(d.u32), 4));
    const S = d.struct({ a: d.f32 });
    const structs = root.createMutable(d.arrayOf(S, 64));
    const shared = tgpu.workgroupVar(d.arrayOf(d.f32, 64));
    const problem = (body: (input: GidIn) => undefined) =>
      problemOf(() =>
        resolveGlslMapKernel([tgpu.computeFn({ in: gidIn, workgroupSize: [64] })(body)]),
      );

    expect(
      problem(({ gid }) => {
        'use gpu';
        std.atomicAdd(counters.$[0] as d.atomicU32, 1);
        out.$[gid.x] = 1;
      }),
    ).toBe("it uses atomics ('atomicAdd')");
    expect(
      problem(({ gid }) => {
        'use gpu';
        std.workgroupBarrier();
        out.$[gid.x] = 1;
      }),
    ).toBe("it uses barriers ('workgroupBarrier')");
    expect(
      problem(({ gid }) => {
        'use gpu';
        shared.$[0] = 1;
        out.$[gid.x] = shared.$[0];
      }),
    ).toBe("it uses workgroup memory ('shared')");
    expect(
      problem(({ gid }) => {
        'use gpu';
        out.$[gid.x] = 1;
        other.$[gid.x] = 2;
      }),
    ).toBe("it writes to 2 storage buffers ('out', 'other'), only one is supported");
    expect(
      problem(({ gid }) => {
        'use gpu';
        structs.$[gid.x] = S({ a: 1 });
      }),
    ).toBe(
      "the elements of 'structs' are struct S, only f32, i32, u32 and vectors of them are supported",
    );
    expect(
      problem(({ gid }) => {
        'use gpu';
        const unused = gid.x;
      }),
    ).toBe('it writes to no storage buffer, so it has no visible effect');
  });
});

describe('map-style compute pipelines', () => {
  it('render into a texture laid out like the data texture, which then takes its place', ({
    gl,
  }) => {
    const root = initWithGL({ gl });
    // 1500 f32s, 375 texels in one row
    const out = root.createMutable(d.arrayOf(d.f32, 1500));
    const pipeline = root.createComputePipeline({
      compute: tgpu.computeFn({ in: gidIn, workgroupSize: [64] })(({ gid }) => {
        'use gpu';
        out.$[gid.x] = d.f32(gid.x) * 2;
      }),
    });

    vi.mocked(gl.drawArrays).mockClear();
    pipeline.dispatchWorkgroups(3);
    const buffer = out.buffer as unknown as { dataTexture: WebGLTexture };
    const target = () => vi.mocked(gl.framebufferTexture2D).mock.lastCall?.[3];
    const first = target();
    expect(gl.framebufferTexture2D).toHaveBeenLastCalledWith(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      first,
      0,
    );
    expect(buffer.dataTexture).toBe(first);
    expect(gl.viewport).toHaveBeenLastCalledWith(0, 0, 375, 1);
    expect(gl.drawArrays).toHaveBeenCalledExactlyOnceWith(gl.TRIANGLES, 0, 3);
    expect(gl.uniform1ui).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'invocationCount' }),
      192,
    );
    // The previous contents were uploaded, once
    expect(gl.texImage2D).toHaveBeenCalledWith(
      gl.TEXTURE_2D,
      0,
      gl.RGBA32UI,
      375,
      1,
      0,
      gl.RGBA_INTEGER,
      gl.UNSIGNED_INT,
      expect.any(Uint32Array),
    );

    // Ping-pong: the next dispatch renders into the texture that was the data texture before
    vi.mocked(gl.texImage2D).mockClear();
    pipeline.dispatchWorkgroups(1);
    const second = target();
    expect(second).not.toBe(first);
    expect(buffer.dataTexture).toBe(second);
    pipeline.dispatchWorkgroups(1);
    expect(target()).toBe(first);
    expect(buffer.dataTexture).toBe(first);
    // Nothing is uploaded, the data stays on the GPU
    expect(gl.texImage2D).not.toHaveBeenCalled();
  });

  it('reads the data back when the CPU needs it, once', async ({ gl }) => {
    const root = initWithGL({ gl });
    const out = root.createMutable(d.arrayOf(d.u32, 6), [1, 2, 3, 4, 5, 6]);
    root
      .createGuardedComputePipeline((x) => {
        'use gpu';
        out.$[x] = x * 10;
      })
      .dispatchThreads(4);
    vi.mocked(gl.readPixels).mockImplementation((...args: unknown[]) => {
      // What the GPU would have computed, in two texels
      (args[6] as Uint32Array).set([0, 10, 20, 30, 5, 6, 0, 0]);
    });

    expect(await out.read()).toEqual([0, 10, 20, 30, 5, 6]);
    expect(gl.readPixels).toHaveBeenCalledExactlyOnceWith(
      0,
      0,
      2,
      1,
      gl.RGBA_INTEGER,
      gl.UNSIGNED_INT,
      expect.any(Uint32Array),
    );
    // A partial write keeps what the GPU wrote around it
    out.patch({ 1: 7 });
    expect(await out.read()).toEqual([0, 7, 20, 30, 5, 6]);
    expect(gl.readPixels).toHaveBeenCalledOnce();
  });

  it('deletes the spare texture and its framebuffer with the buffer', ({ gl }) => {
    const root = initWithGL({ gl });
    const out = root.createMutable(d.arrayOf(d.f32, 4));
    root
      .createComputePipeline({
        compute: tgpu.computeFn({ in: gidIn, workgroupSize: [4] })(({ gid }) => {
          'use gpu';
          out.$[gid.x] = 1;
        }),
      })
      .dispatchWorkgroups(1);
    vi.mocked(gl.deleteTexture).mockClear();
    root.destroy();
    expect(gl.deleteTexture).toHaveBeenCalledTimes(2);
    expect(gl.deleteFramebuffer).toHaveBeenCalled();
  });

  it('rejects dispatches and workgroups in more than one dimension', ({ gl }) => {
    const root = initWithGL({ gl });
    const out = root.createMutable(d.arrayOf(d.f32, 64));
    const pipeline = root.createComputePipeline({
      compute: tgpu.computeFn({ in: gidIn, workgroupSize: [64] })(({ gid }) => {
        'use gpu';
        out.$[gid.x] = 1;
      }),
    });
    expect(() => pipeline.dispatchWorkgroups(1, 2)).toThrowErrorMatchingInlineSnapshot(
      `[WebGLFallbackUnsupportedError: WebGL fallback does not support 'dispatching workgroups in more than one dimension' (a map-style compute pipeline runs one invocation per element of a buffer). Use WebGPU for full TypeGPU functionality.]`,
    );
    expect(() =>
      root.createComputePipeline({
        compute: tgpu.computeFn({ in: gidIn, workgroupSize: [8, 8] })(({ gid }) => {
          'use gpu';
          out.$[gid.x] = 1;
        }),
      }),
    ).toThrowErrorMatchingInlineSnapshot(
      `[WebGLFallbackUnsupportedError: WebGL fallback does not support 'running compute entry 'compute' as a map' (its workgroup size is (8, 8, 1), only one-dimensional workgroups can be run as a fragment pass). Use WebGPU for full TypeGPU functionality.]`,
    );
    expect(() =>
      root.createGuardedComputePipeline(((x: number, y: number) => {
        'use gpu';
        out.$[x + y] = 1;
      }) as (x: number) => void),
    ).toThrowErrorMatchingInlineSnapshot(
      `[WebGLFallbackUnsupportedError: WebGL fallback does not support 'guarded compute pipelines with more than one dimension' (a map-style compute pipeline runs one invocation per element of a buffer). Use WebGPU for full TypeGPU functionality.]`,
    );
  });
});
