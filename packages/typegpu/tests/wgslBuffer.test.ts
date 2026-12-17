import { describe, expect, expectTypeOf, vi } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';

describe('d.buffer', () => {
  it('resolves to the WGSL buffer type', ({ root }) => {
    const packet = root.createMutable(d.buffer(256));
    const page = root.createUniform(d.buffer(64));
    const scratch = tgpu.workgroupVar(d.buffer(1024));
    const layout = tgpu.bindGroupLayout({ mesh: { storage: d.buffer() } });

    const fill = tgpu.fn([d.ptrStorage(d.buffer(), 'read-write')])(() => {});

    const main = tgpu.computeFn({ workgroupSize: [1] })(() => {
      const mesh = layout.$.mesh;
      const local = scratch.$;
      fill(d.ref(packet.$));

      if (false) {
        expectTypeOf(mesh).toEqualTypeOf<d.buffer>();
        expectTypeOf(page.$).toEqualTypeOf<d.buffer>();
      }
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "@group(1) @binding(0) var<storage, read> mesh_1: buffer;

      var<workgroup> scratch: buffer<1024>;

      fn fill(_arg_0: ptr<storage, buffer, read_write>) {}

      @group(0) @binding(0) var<storage, read_write> packet: buffer<256>;

      @compute @workgroup_size(1) fn main() {
        let mesh = (&mesh_1);
        let local = (&scratch);
        fill((&packet));
      }"
    `);
  });

  it('allows buffers only in storage, uniform and workgroup variables', () => {
    const local = tgpu.privateVar(d.buffer(16));
    const layout = tgpu.bindGroupLayout({ page: { uniform: d.buffer() } });
    const readLocal = tgpu.fn([])(() => {
      const bytes = local.$;
    });
    const readPage = tgpu.fn([])(() => {
      const bytes = layout.$.page;
    });

    expect(() => tgpu.resolve([readLocal])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:readLocal
      - var:local: d.buffer(16) cannot be used in the 'private' address space, only in storage, uniform and workgroup variables.]
    `);
    expect(() => tgpu.resolve([readPage])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:readPage
      - uniform:page: d.buffer needs a size in the 'uniform' address space, only storage allows runtime-sized buffers. Give it a size, e.g. d.buffer(256).]
    `);
  });

  it('requires a size for workgroup buffers', () => {
    const scratch = tgpu.workgroupVar(d.buffer());
    expect(() => tgpu.resolve([scratch])).toThrow(
      "d.buffer needs a size in the 'workgroup' address space",
    );
  });

  it('rejects buffers nested in other schemas', () => {
    expect(() => d.struct({ data: d.buffer(16) })).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot use d.buffer(16) as struct property 'data', buffers can only be whole variables.]`,
    );
    expect(() => d.struct({ data: d.align(16, d.buffer(16)) })).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot use d.buffer(16) as struct property 'data', buffers can only be whole variables.]`,
    );
    expect(() => d.arrayOf(d.buffer(16), 4)).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot create an array of d.buffer(16), buffers can only be whole variables.]`,
    );
  });

  it('needs f16 for sizes that are not a multiple of 4', () => {
    const scratch = tgpu.workgroupVar(d.buffer(6));
    const main = tgpu.fn([])(() => {
      const bytes = scratch.$;
    });

    expect(() => d.buffer(3)).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot create a buffer schema of 3 bytes, the size has to be a multiple of 2.]`,
    );
    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - var:scratch: d.buffer(6) needs the 'f16' extension, without it buffer sizes have to be a multiple of 4.]
    `);
    expect(tgpu.resolve([main], { enableExtensions: ['f16'] })).toMatchInlineSnapshot(`
      "enable f16;

      var<workgroup> scratch: buffer<6>;

      fn main() {
        let bytes = (&scratch);
      }"
    `);
  });

  it('needs a size outside storage bind group layouts', ({ root }) => {
    const layout = tgpu.bindGroupLayout({ mesh: { storage: d.buffer() } });
    root.createBindGroup(layout, { mesh: root.createBuffer(d.buffer(512)).$usage('storage') });

    if (false) {
      // @ts-expect-error
      root.createBuffer(d.buffer());
      // @ts-expect-error
      root.createUniform(d.buffer());
    }
  });

  it('takes buffers of any schema in bind group layouts', ({ root }) => {
    const layout = tgpu.bindGroupLayout({
      mesh: { storage: d.buffer() },
      counts: { storage: d.buffer(), access: 'mutable' },
      params: { uniform: d.buffer(16) },
    });

    root.createBindGroup(layout, {
      mesh: root.createBuffer(d.arrayOf(d.vec2f, 64)).$usage('storage'),
      counts: root.createMutable(d.arrayOf(d.u32, 4)),
      params: root.createUniform(d.vec4f),
    });
  });

  it('writes and reads raw bytes', async ({ root, device }) => {
    const packet = root.createBuffer(d.buffer(16), new Uint32Array([1, 2, 3]));
    const initial = vi.mocked(root.unwrap(packet).getMappedRange).mock.results[0]?.value;
    expect([...new Uint32Array(initial)]).toStrictEqual([1, 2, 3, 0]);

    const page = root.createBuffer(d.buffer(16));
    page.write(new Uint16Array([7, 8]), { startOffset: 4 });
    const [, gpuOffset, data, dataOffset, size] = vi.mocked(device.queue.writeBuffer).mock
      .calls[0]!;
    expect([gpuOffset, dataOffset, size]).toStrictEqual([4, 4, 4]);
    expect([...new Uint16Array(data as ArrayBuffer, 4, 2)]).toStrictEqual([7, 8]);

    page.patch(new Uint32Array([5]));
    const [, patchOffset, patch] = vi.mocked(device.queue.writeBuffer).mock.calls[1]!;
    expect([patchOffset, (patch as ArrayBufferView).byteLength]).toStrictEqual([0, 4]);

    const read = await page.read();
    expectTypeOf(read).toEqualTypeOf<ArrayBuffer>();
    expect(read.byteLength).toBe(16);
  });

  it('does not shadow the buffer view built-ins', ({ root }) => {
    const buffer = root.createMutable(d.buffer(64));
    const main = tgpu.computeFn({ workgroupSize: [1] })(() => {
      const bufferView = std.bufferView(d.u32, buffer.$, 0);
      bufferView.$ = std.bufferLength(buffer.$);
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<storage, read_write> buffer_1: buffer<64>;

      @compute @workgroup_size(1) fn main() {
        let bufferView_1 = bufferView<u32>(&buffer_1, 0u);
        (*bufferView_1) = bufferLength(&buffer_1);
      }"
    `);
  });

  it('measures and compares as raw bytes', () => {
    expect(d.sizeOf(d.buffer(64))).toBe(64);
    expect(d.sizeOf(d.buffer())).toBeNaN();
    expect(d.alignmentOf(d.buffer(64))).toBe(1);
    expect(d.schemasEqualStructurally(d.buffer(64), d.buffer(64))).toBe(true);
    expect(d.schemasEqualStructurally(d.buffer(64), d.buffer(32))).toBe(false);
  });
});
