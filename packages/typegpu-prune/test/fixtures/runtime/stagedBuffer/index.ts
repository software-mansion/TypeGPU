// Buffers whose length only runtime knows, though their type of elements is known all along
import { d, tgpu, type StorageFlag, type TgpuBuffer } from 'typegpu';
import { init, precompile, runtime } from '@typegpu/prune';

const app = precompile((root) => {
  type NumberBuffer = TgpuBuffer<d.WgslArray<d.U32>> & StorageFlag;
  const doubled = (buffer: NumberBuffer) => {
    // Pipelines are made for the type, so it has to be known at build time
    const layout = tgpu.bindGroupLayout({
      data: { storage: d.arrayOf(buffer.dataType.elementType), access: 'mutable' },
    });
    // Neither has a 'use gpu' directive, as they are given to a shell right away
    const double = tgpu.fn([d.u32], d.u32)((value) => value * 2);
    const compute = tgpu.computeFn({
      workgroupSize: [1],
      in: { gid: d.builtin.globalInvocationId },
    })(({ gid }) => {
      const idx = gid.x;
      layout.$.data[idx] = double(layout.$.data[idx] as number);
    });
    const pipeline = root
      .createComputePipeline({ compute })
      .with(root.createBindGroup(layout, { data: buffer }));
    return {
      buffer,
      run: () => pipeline.dispatchWorkgroups(buffer.dataType.elementCount),
    };
  };
  return {
    ofLength: runtime.staged((length: number) =>
      doubled(root.createBuffer(d.arrayOf(d.u32, length)).$usage('storage')),
    ),
    of: runtime.staged((buffer: NumberBuffer) => doubled(buffer), [d.arrayOf(d.u32)]),
    Numbers: d.arrayOf(d.u32),
  };
});

const root = await init({ unstable_minify: true });
const { ofLength, of, Numbers } = app(root);
const input = (length: number) => Array.from({ length }, (_, i) => i);

const buffers: Record<string, unknown> = {};
for (const length of [3, 100]) {
  const made = ofLength(length);
  made.buffer.write(input(length));
  made.run();
  buffers[`made/${length}`] = made.buffer;

  const given = of(root.createBuffer(Numbers(length), input(length)).$usage('storage'));
  given.run();
  given.run();
  buffers[`given/${length}`] = given.buffer;
}

(globalThis as { buffers?: unknown }).buffers = buffers;
(globalThis as { result?: unknown }).result = Object.keys(buffers);
