import { describe, expect, vi } from 'vitest';
import { tgpu, d, type TgpuRoot } from 'typegpu';
import {
  getName,
  isNonTransferableResource,
  isTransferableResource,
  restoreResource,
  snapshotResource,
} from 'typegpu/~internal';
import { it } from 'typegpu-testing-utility';

function roundTrip<T>(value: T, root: TgpuRoot): T {
  const snapshot = snapshotResource(value);
  if (!snapshot) {
    throw new Error('Expected the value to be snapshotable.');
  }
  return restoreResource(snapshot, {
    getRoot: (device) => {
      expect(device).toBe(root.device);
      return root;
    },
  }) as T;
}

/** Stands in for the remote-function proxy a host serializer makes of a function */
function remoteStub(): () => never {
  return () => {
    throw new Error('Tried to call a remote function.');
  };
}

/**
 * Mimics what a host serializer does with a snapshot: every field that is
 * itself transferable is snapshotted too, so souls may hold live resources.
 * Functions are claimed before anything else, exactly as host serializers do
 */
function deepRoundTrip<T>(value: T, root: TgpuRoot): T {
  const ctx = { getRoot: () => root };

  function encodeField(field: unknown): unknown {
    if (typeof field === 'function') {
      return remoteStub();
    }
    const snapshot = snapshotResource(field);
    if (snapshot) {
      return { transferred: encodeSnapshot(snapshot) };
    }
    return Array.isArray(field) ? field.map(encodeField) : field;
  }

  function encodeSnapshot(snapshot: object): Record<string, unknown> {
    return Object.fromEntries(
      Object.entries(snapshot).map(([key, field]) => [key, encodeField(field)]),
    );
  }

  function decodeField(field: unknown): unknown {
    if (field && typeof field === 'object' && 'transferred' in field) {
      const snapshot = field.transferred as Record<string, unknown>;
      return restoreResource(decodeSnapshot(snapshot) as never, ctx);
    }
    return Array.isArray(field) ? field.map(decodeField) : field;
  }

  function decodeSnapshot(snapshot: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(
      Object.entries(snapshot).map(([key, field]) => [key, decodeField(field)]),
    );
  }

  return decodeField(encodeField(value)) as T;
}

describe('resource snapshot protocol', () => {
  it('round-trips buffers, buffer regions and buffer bindings', ({ root }) => {
    const buffer = root.createBuffer(d.arrayOf(d.u32, 3)).$usage('storage', 'indirect');
    const rawBuffer = root.unwrap(buffer);

    const restored = roundTrip(buffer, root);
    expect(restored.usableAsUniform).toBe(false);
    expect(restored.usableAsStorage).toBe(true);
    expect(restored.usableAsVertex).toBe(false);
    expect(restored.usableAsIndex).toBe(false);
    expect(restored.usableAsIndirect).toBe(true);
    expect(root.unwrap(restored)).toBe(rawBuffer);

    const region = roundTrip(
      tgpu.bufferRegion(buffer, d.u32, (values) => values[1]),
      root,
    );
    expect([root.unwrap(region.buffer), region.offset, region.size]).toStrictEqual([
      rawBuffer,
      4,
      4,
    ]);

    const uniform = root.createUniform(d.vec2f, d.vec2f(1, 2));
    const restoredUniform = roundTrip(uniform, root);
    expect(restoredUniform.resourceType).toBe('uniform');
    expect(root.unwrap(restoredUniform.buffer)).toBe(root.unwrap(uniform.buffer));
  });

  it('round-trips bind group layouts, bind groups and textures', ({ root }) => {
    const layout = tgpu
      .bindGroupLayout({
        video: { externalTexture: d.textureExternal(), visibility: ['fragment'] },
        color: {
          texture: d.texture2d(d.f32),
          sampleType: 'unfilterable-float',
          visibility: ['fragment'],
        },
        target: {
          storageTexture: d.textureStorage3d('rgba8unorm', 'read-write'),
          visibility: ['compute'],
        },
        cells: { storage: d.arrayOf(d.vec4f), access: 'mutable', visibility: ['compute'] },
      })
      .$idx(2);

    const restoredLayout = roundTrip(layout, root);
    expect(restoredLayout.index).toBe(2);
    const { cells, ...staticEntries } = restoredLayout.entries;
    const { cells: _, ...originalStaticEntries } = layout.entries;
    expect(staticEntries).toEqual(originalStaticEntries);
    if (cells?.storage && 'type' in cells.storage && d.isWgslArray(cells.storage)) {
      expect(cells.storage.elementCount).toBe(0);
      expect(cells.storage.elementType).toBe(d.vec4f);
    } else {
      throw new Error('Expected a runtime-sized array storage layout entry.');
    }

    const groupLayout = tgpu.bindGroupLayout({
      values: { storage: d.arrayOf(d.u32, 4), access: 'mutable' },
    });
    const buffer = root.createBuffer(d.arrayOf(d.u32, 4)).$usage('storage');
    const bindGroup = root.createBindGroup(groupLayout, { values: buffer });
    const restoredGroup = roundTrip(bindGroup, root);
    expect(restoredGroup.resourceType).toBe('bind-group');
    expect(restoredGroup.unwrap(root)).toBe(root.unwrap(bindGroup));

    const texture = root
      .createTexture({ size: [2, 2], format: 'rgba8unorm' })
      .$usage('sampled', 'render');
    const rawTexture = root.unwrap(texture);
    const restoredTexture = roundTrip(texture, root);
    expect(restoredTexture.props).toEqual(texture.props);
    expect(restoredTexture.usableAsSampled).toBe(true);
    expect(restoredTexture.usableAsStorage).toBe(false);
    expect(restoredTexture.usableAsRender).toBe(true);
    expect(root.unwrap(restoredTexture)).toBe(rawTexture);

    const overridden = root
      .createTexture({ size: [2, 2], format: 'rgba8unorm' })
      .$overrideFlags(GPUTextureUsage.RENDER_ATTACHMENT);
    root.unwrap(overridden);
    const restoredOverridden = roundTrip(overridden, root);
    expect(restoredOverridden.usableAsRender).toBe(true);
    expect(root.unwrap(restoredOverridden)).toBe(root.unwrap(overridden));
  });

  it('round-trips compute, render and guarded compute pipelines', ({ root }) => {
    const querySet = root.createQuerySet('timestamp', 2);
    const callback = vi.fn();
    const computePipeline = root
      .createComputePipeline({
        compute: tgpu.computeFn({ workgroupSize: [1] })(() => {
          'use gpu';
        }),
      })
      .withTimestampWrites({
        querySet,
        beginningOfPassWriteIndex: 0,
        endOfPassWriteIndex: 1,
      })
      .withPerformanceCallback(callback);

    const computeSnapshot = snapshotResource(roundTrip(computePipeline, root));
    if (computeSnapshot?.type !== 'compute-pipeline') {
      throw new Error('Expected a compute pipeline snapshot');
    }
    expect(computeSnapshot.performanceCallback).toBe(callback);
    expect(computeSnapshot.timestampWrites?.beginningOfPassWriteIndex).toBe(0);
    expect(computeSnapshot.timestampWrites?.endOfPassWriteIndex).toBe(1);

    const vertexLayout = tgpu.vertexLayout(d.arrayOf(d.vec2f));
    const vertexBuffer = root.createBuffer(vertexLayout.schemaForCount(3)).$usage('vertex');
    const shelledFragment = tgpu.fragmentFn({ out: d.vec4f })(() => {
      'use gpu';
      return d.vec4f(1, 0, 0, 1);
    });
    const renderPipeline = root
      .createRenderPipeline({
        attribs: { position: vertexLayout.attrib },
        vertex: ({ position }) => {
          'use gpu';
          return { $position: d.vec4f(position, 0, 1) };
        },
        fragment: shelledFragment,
        targets: { format: 'rgba8unorm' },
      })
      .with(vertexLayout, vertexBuffer);

    const renderSnapshot = snapshotResource(roundTrip(renderPipeline, root));
    if (renderSnapshot?.type !== 'render-pipeline') {
      throw new Error('Expected a render pipeline snapshot');
    }
    expect(renderSnapshot.connectedTargets).toMatchInlineSnapshot(`
      [
        {
          "key": undefined,
          "target": {
            "format": "rgba8unorm",
          },
        },
      ]
    `);
    expect(renderSnapshot.usedVertexLayouts).toEqual([vertexLayout]);
    expect(renderSnapshot.vertexBuffers).toEqual([[vertexLayout, vertexBuffer]]);

    const groupLayout = tgpu.bindGroupLayout({
      values: { storage: d.arrayOf(d.u32, 4), access: 'mutable' },
    });
    const buffer = root.createBuffer(d.arrayOf(d.u32, 4)).$usage('storage');
    const bindGroup = root.createBindGroup(groupLayout, { values: buffer });
    const guarded = root
      .createGuardedComputePipeline((x: number, y: number) => {
        'use gpu';
        groupLayout.$.values[x + y] = x;
      })
      .with(bindGroup);

    const guardedSnapshot = snapshotResource(roundTrip(guarded, root));
    if (guardedSnapshot?.type !== 'guarded-compute-pipeline') {
      throw new Error('Expected a guarded compute pipeline snapshot');
    }
    expect(guardedSnapshot.workgroupSize).toEqual(d.vec3u(16, 16, 1));
    expect(guardedSnapshot.size.uniform.resourceType).toBe('uniform');
    const innerSnapshot = snapshotResource(guardedSnapshot.pipeline);
    if (innerSnapshot?.type !== 'compute-pipeline') {
      throw new Error('Expected a compute pipeline snapshot');
    }
    expect((innerSnapshot.bindGroups ?? []).some(([, group]) => group === bindGroup)).toBe(true);
  });

  it('round-trips slots, accessors, consts, samplers, query sets and vertex layouts', ({
    root,
  }) => {
    const slot = tgpu.slot(42);
    const restoredSlot = roundTrip(slot, root);
    expect(restoredSlot.resourceType).toBe('slot');
    expect(restoredSlot.defaultValue).toBe(42);

    const accessor = tgpu.accessor(d.vec3f, d.vec3f(1, 2, 3));
    const restoredAccessor = roundTrip(accessor, root);
    expect(restoredAccessor.resourceType).toBe('accessor');
    expect(restoredAccessor.schema).toBe(d.vec3f);
    expect(restoredAccessor.defaultValue).toEqual(d.vec3f(1, 2, 3));

    const constant = tgpu['~unstable'].const(d.arrayOf(d.f32, 3), [1, 2, 3]);
    const restoredConst = roundTrip(constant, root);
    expect(restoredConst.resourceType).toBe('const');
    expect(restoredConst.$).toEqual([1, 2, 3]);

    const sampler = root.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    expect(roundTrip(sampler, root).resourceType).toBe('sampler');
    const comparison = root.createComparisonSampler({ compare: 'less' });
    expect(roundTrip(comparison, root).resourceType).toBe('sampler-comparison');

    const querySet = root.createQuerySet('timestamp', 2);
    const restoredQuerySet = roundTrip(querySet, root);
    expect(restoredQuerySet.resourceType).toBe('query-set');
    expect(restoredQuerySet.type).toBe('timestamp');
    expect(restoredQuerySet.count).toBe(2);
    expect(restoredQuerySet.querySet).toBe(querySet.querySet);

    const vertexLayout = tgpu.vertexLayout(
      (count) => d.arrayOf(d.struct({ position: d.location(0, d.vec2f) }), count),
      'instance',
    );
    const restoredVertexLayout = roundTrip(vertexLayout, root);
    expect(restoredVertexLayout.resourceType).toBe('vertex-layout');
    expect(restoredVertexLayout.stepMode).toBe(vertexLayout.stepMode);
    expect(restoredVertexLayout.stride).toBe(vertexLayout.stride);
    expect(
      d.schemasEqualStructurally(
        restoredVertexLayout.schemaForCount(4),
        vertexLayout.schemaForCount(4),
      ),
    ).toBe(true);
  });

  it('round-trips immediate variables and pipeline-held immediate data', ({
    root,
    computePassEncoder,
  }) => {
    const Params = d.struct({ scale: d.f32, offset: d.vec3f });
    const params = tgpu['~unstable']
      .immediateVar(Params, { scale: 1, offset: d.vec3f(2, 3, 4) })
      .$name('params');

    const restoredParams = deepRoundTrip(params, root);
    expect(restoredParams.resourceType).toBe('immediate-var');
    expect(d.schemasEqualStructurally(restoredParams.dataType, Params)).toBe(true);
    expect(restoredParams.dataType).not.toBe(Params);
    expect(restoredParams.defaultValue).toEqual({ scale: 1, offset: d.vec3f(2, 3, 4) });
    expect(getName(restoredParams)).toBe('params');

    const entry = tgpu.computeFn({ workgroupSize: [1] })(() => {
      params.$;
    });
    const pipeline = root
      .createComputePipeline({ compute: entry })
      .with(params, { scale: 5, offset: d.vec3f(6, 7, 8) });
    const restoredPipeline = roundTrip(pipeline, root);

    restoredPipeline.dispatchWorkgroups(1);

    const [, bytes] = computePassEncoder.mock.setImmediates.mock.calls.at(-1) as [
      number,
      ArrayBuffer,
    ];
    expect([...new Float32Array(bytes)]).toEqual([5, 0, 0, 0, 6, 7, 8, 0]);
  });

  it('transfers souls that hold live schemas and live resources', ({ root }) => {
    const Particle = d.struct({ pos: d.vec2f, alive: d.u32 });
    const buffer = root.createBuffer(d.arrayOf(Particle, 2)).$usage('storage');
    const restoredBuffer = deepRoundTrip(buffer, root);
    expect(d.schemasEqualStructurally(restoredBuffer.dataType, buffer.dataType)).toBe(true);
    expect(restoredBuffer.dataType).not.toBe(buffer.dataType);
    expect(root.unwrap(restoredBuffer)).toBe(root.unwrap(buffer));

    const layout = tgpu
      .bindGroupLayout({
        color: { texture: d.texture2d(d.f32), visibility: ['fragment'] },
        target: { storageTexture: d.textureStorage2d('rgba8unorm', 'write-only') },
        params: { uniform: Particle },
      })
      .$idx(1);
    const restoredLayout = deepRoundTrip(layout, root);
    expect(restoredLayout.index).toBe(1);
    expect(
      d.schemasEqualStructurally(
        restoredLayout.entries.color.texture,
        layout.entries.color.texture,
      ),
    ).toBe(true);
    expect(
      d.schemasEqualStructurally(
        restoredLayout.entries.target.storageTexture,
        layout.entries.target.storageTexture,
      ),
    ).toBe(true);
    expect(d.schemasEqualStructurally(restoredLayout.entries.params.uniform, Particle)).toBe(true);

    const groupLayout = tgpu.bindGroupLayout({ values: { storage: d.arrayOf(d.u32, 4) } });
    const bindGroup = root.createBindGroup(groupLayout, {
      values: root.createBuffer(d.arrayOf(d.u32, 4)).$usage('storage'),
    });
    const restoredGroup = deepRoundTrip(bindGroup, root);
    expect(restoredGroup.unwrap(root)).toBe(root.unwrap(bindGroup));
    expect(restoredGroup.layout).not.toBe(groupLayout);
    expect(restoredGroup.layout.resourceType).toBe('bind-group-layout');
  });

  it.for([false, true])(
    'round-trips texture views (materialized: %s)',
    (materialized, { root }) => {
      const texture = root
        .createTexture({
          size: [8, 8],
          format: 'rgba8unorm',
          mipLevelCount: 3,
          viewFormats: ['rgba8unorm-srgb'],
        })
        .$usage('sampled', 'storage', 'render');
      const descriptor = {
        baseMipLevel: 1,
        mipLevelCount: 1,
        baseArrayLayer: 0,
        arrayLayerCount: 1,
        aspect: 'all',
      } as const;
      const views = [
        texture
          .createView(d.texture2d(d.f32), {
            ...descriptor,
            format: 'rgba8unorm-srgb',
            sampleType: 'unfilterable-float',
          })
          .$name('sampled'),
        texture
          .createView(d.textureStorage2d('rgba8unorm', 'read-write'), descriptor)
          .$name('storage'),
        texture.createView('render', { ...descriptor, format: 'rgba8unorm-srgb' }),
      ];
      const rawTexture = root.unwrap(texture);

      for (const view of views) {
        const rawView = materialized ? root.unwrap(view) : undefined;
        const viewCount = vi.mocked(rawTexture.createView).mock.calls.length;
        const originalSnapshot = snapshotResource(view);
        const restored = deepRoundTrip(view, root);
        const restoredSnapshot = snapshotResource(restored);
        if (
          originalSnapshot?.type !== 'texture-view' ||
          restoredSnapshot?.type !== 'texture-view'
        ) {
          throw new Error('Expected a texture view snapshot.');
        }

        expect(isTransferableResource(view)).toBe(true);
        expect(isNonTransferableResource(view)).toBe(false);
        expect(restoredSnapshot.texture).not.toBe(texture);
        expect(root.unwrap(restoredSnapshot.texture)).toBe(rawTexture);
        expect(restoredSnapshot.schema).toEqual(originalSnapshot.schema);
        expect(restoredSnapshot.descriptor).toEqual(originalSnapshot.descriptor);
        expect(getName(restored)).toBe(getName(view));
        expect(rawTexture.createView).toHaveBeenCalledTimes(viewCount);

        const restoredRawView = root.unwrap(restored);
        if (materialized) {
          expect(restoredRawView).toBe(rawView);
        } else {
          expect(rawTexture.createView).toHaveBeenCalledTimes(viewCount + 1);
          expect(rawTexture.createView).toHaveBeenLastCalledWith({
            ...originalSnapshot.descriptor,
            label: getName(view) ?? '<unnamed>',
            ...('schema' in view
              ? {
                  dimension: view.schema.dimension,
                  format: originalSnapshot.descriptor?.format ?? 'rgba8unorm',
                }
              : {}),
          });
        }

        if ('schema' in view && 'schema' in restored) {
          expect(restored.schema).toEqual(view.schema);
          expect(restored.size).toEqual(texture.props.size);
          expect(tgpu.resolve([restored])).toBe(tgpu.resolve([view]));
        }
        if ('descriptor' in view && 'descriptor' in restored) {
          expect(restored.descriptor).toEqual(view.descriptor);
        }
      }
    },
  );

  it('rejects runtime-bound pipeline attachments', ({ root }) => {
    const pipeline = root
      .createRenderPipeline({
        vertex: () => {
          'use gpu';
          return { $position: d.vec4f(0, 0, 0, 1) };
        },
        fragment: () => {
          'use gpu';
          return d.vec4f(1, 0, 0, 1);
        },
        targets: { format: 'rgba8unorm' },
      })
      .withColorAttachment({ view: {} as unknown as GPUTextureView });

    expect(() => snapshotResource(pipeline)).toThrowErrorMatchingInlineSnapshot(
      `[Error: TypeGPU 'render-pipeline' cannot be transferred: colorAttachment is bound to this runtime. Apply them after the resource crosses the boundary.]`,
    );
  });

  it('leaves plain functions to the host serializer', () => {
    const plain = () => {
      'use gpu';
      return 0;
    };

    expect(isNonTransferableResource(plain)).toBe(false);
    expect(isTransferableResource(plain)).toBe(false);
  });

  it('does not snapshot destroyed resources', ({ root }) => {
    const buffer = root.createBuffer(d.u32, 5);
    buffer.destroy();
    expect(() => snapshotResource(buffer)).toThrowErrorMatchingInlineSnapshot(
      `[Error: This buffer has been destroyed]`,
    );

    const texture = root.createTexture({ size: [2, 2], format: 'rgba8unorm' });
    texture.destroy();
    expect(() => snapshotResource(texture)).toThrowErrorMatchingInlineSnapshot(
      `[Error: This texture has been destroyed]`,
    );

    const querySet = root.createQuerySet('timestamp', 2);
    querySet.destroy();
    expect(() => snapshotResource(querySet)).toThrowErrorMatchingInlineSnapshot(
      `[Error: This QuerySet has been destroyed.]`,
    );
  });

  it('carries names across the boundary', ({ root }) => {
    const buffer = root.createBuffer(d.u32, 5).$name('myBuf');

    expect(getName(roundTrip(buffer, root))).toBe('myBuf');
  });
});
