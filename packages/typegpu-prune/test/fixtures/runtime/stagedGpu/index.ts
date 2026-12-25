// oxlint-disable no-constant-binary-expression, no-unsafe-finally, no-unused-expressions, no-unused-vars, unicorn/consistent-function-scoping, unicorn/no-array-sort, unicorn/no-unnecessary-await -- on purpose, that's what is tested
// @ts-nocheck -- small programs, whose types are beside the point
// Resources of staged functions belong to a call, while pipelines are made once
import { d, std, tgpu } from 'typegpu';
import { init, precompile, runtime } from '@typegpu/prune';

const app = precompile((root) => {
  const out = {};
  out.gpuPerCall = runtime.staged((x) => {
    const u = root.createUniform(d.f32, 4);
    const o = root.createMutable(d.f32);
    const p = root.createComputePipeline({
      compute: tgpu.computeFn({ workgroupSize: [1] })(() => {
        'use gpu';
        o.$ = u.$;
      }),
    });
    return { run: () => p.dispatchWorkgroups(1), set: (v) => u.write(v), x };
  });

  out.gpuCond = runtime.staged((x) => {
    if (x) {
      const u = root.createUniform(d.f32, x > 1 ? 7 : 4);
      const p = root.createComputePipeline({
        compute: tgpu.computeFn({ workgroupSize: [1] })(() => {
          'use gpu';
          const q = 1;
        }),
      });
      u.write(x);
      p.dispatchWorkgroups(x);
    }
    return 0;
  });

  out.gpuLoop = runtime.staged((n) => {
    const l = tgpu.bindGroupLayout({ v: { uniform: d.f32 } });
    const p = root.createComputePipeline({
      compute: tgpu.computeFn({ workgroupSize: [1] })(() => {
        'use gpu';
        const q = l.$.v;
      }),
    });
    const list = [];
    for (let i = 0; i < n; i++) {
      const b = root.createBuffer(d.f32, i + 1).$usage('uniform');
      list.push(root.createBindGroup(l, { v: b }));
    }
    for (const g of list) p.with(g).dispatchWorkgroups(1);
    return list.length;
  });

  out.gpuPipePick = runtime.staged((k) => {
    const mk = (n) =>
      root.createComputePipeline({
        compute: tgpu.computeFn({ workgroupSize: [1] })(() => {
          'use gpu';
          const q = n;
        }),
      });
    const all = [mk(1), mk(2), mk(3)];
    const byName = { a: mk(4), b: mk(5) };
    all[k].dispatchWorkgroups(1);
    byName[k ? 'a' : 'b'].dispatchWorkgroups(2);
    (k > 1 ? all[0] : byName.a).dispatchWorkgroups(3);
    return k;
  });

  out.gpuPipeInLoop = runtime.staged((n) => {
    for (let i = 0; i < n; i++) {
      const p = root.createComputePipeline({
        compute: tgpu.computeFn({ workgroupSize: [1] })(() => {
          'use gpu';
          const q = 8;
        }),
      });
      p.dispatchWorkgroups(i + 1);
    }
    return n;
  });

  out.gpuInitDynLayout = runtime.staged((x) => {
    const l = tgpu.bindGroupLayout({ v: { uniform: d.vec2f } });
    const b = root.createBuffer(d.vec2f, d.vec2f(x, 1)).$usage('uniform');
    const g = root.createBindGroup(l, { v: b });
    root
      .createComputePipeline({
        compute: tgpu.computeFn({ workgroupSize: [1] })(() => {
          'use gpu';
          const q = l.$.v.x;
        }),
      })
      .with(g)
      .dispatchWorkgroups(x);
  });

  out.sameArgsTwice = runtime.staged((x) => {
    const mk = (n) => {
      const b = root.createUniform(d.f32, n);
      return { b, set: (v) => b.write(v) };
    };
    const a = mk(1),
      b = mk(2);
    a.set(x);
    b.set(x + 1);
    return a.b === b.b;
  });

  out.condBuffer = runtime.staged((x) => {
    let b;
    if (x) {
      b = root.createBuffer(d.f32, 5).$usage('uniform');
    } else {
      b = root.createBuffer(d.f32, 6).$usage('storage');
    }
    b.write(x);
    return b === undefined;
  });

  out.condBuffer2 = runtime.staged((x) => {
    const b = x ? root.createBuffer(d.f32, 5) : null;
    const c = x || root.createBuffer(d.f32, 9);
    b?.write(1);
    if (c !== x) c.write(2);
    return b === null;
  });

  out.tryBuffer = runtime.staged((cb) => {
    let b;
    try {
      b = root.createBuffer(d.f32, 5);
      cb();
      b.write(1);
    } catch {
      b.write(2);
      b.destroy();
    } finally {
      return b.destroyed;
    }
  });

  out.texLoop = runtime.staged((n) => {
    const ts = [];
    for (let i = 0; i < n; i++)
      ts.push(
        root
          .createTexture({ size: [4 >> i, 4], format: 'rgba8unorm' })
          .$usage('sampled', 'storage'),
      );
    const st = Array.from({ length: 2 }, (_, i) =>
      root.createTexture({ size: [8, 8 + i], format: 'rgba8unorm' }).$usage('sampled'),
    );
    [...ts, ...st].forEach((t) => root.unwrap(t));
    ts.forEach((t) => t.destroy());
    return [ts, st].map((l) => l.map((t) => t.props.size));
  });

  out.viewReuse = runtime.staged((x) => {
    const t = root.createTexture({ size: [4, 4], format: 'rgba8unorm' }).$usage('sampled');
    const a = t.createView(d.texture2d(d.f32));
    const l = tgpu.bindGroupLayout({ t: { texture: d.texture2d(d.f32) } });
    const g = root.createBindGroup(l, { t: a });
    const p = root
      .createComputePipeline({
        compute: tgpu.computeFn({ workgroupSize: [1] })(() => {
          'use gpu';
          const q = std.textureLoad(l.$.t, d.vec2u(), 0);
        }),
      })
      .with(g);
    p.dispatchWorkgroups(x);
    return a.size?.length;
  });

  {
    const slot = tgpu.slot(1);
    out.slotPipelines = runtime.staged((k) => {
      const p = root.with(slot, 5).createComputePipeline({
        compute: tgpu.computeFn({ workgroupSize: [1] })(() => {
          'use gpu';
          const q = slot.$;
        }),
      });
      const r = root.with(slot, 6).createComputePipeline({
        compute: tgpu.computeFn({ workgroupSize: [1] })(() => {
          'use gpu';
          const q = slot.$;
        }),
      });
      (k ? p : r).dispatchWorkgroups(1);
    });
  }

  out.guarded = runtime.staged((k) => {
    const u = root.createMutable(d.f32);
    const g = root.createGuardedComputePipeline((x) => {
      'use gpu';
      u.$ += d.f32(x);
    });
    g.dispatchThreads(k);
    g.dispatchThreads(4);
    return k;
  });

  out.render = runtime.staged((k) => {
    const vl = tgpu.vertexLayout(d.arrayOf(d.vec2f));
    const vb = root
      .createBuffer(d.arrayOf(d.vec2f, 3), [d.vec2f(0), d.vec2f(1, 0), d.vec2f(0, 1)])
      .$usage('vertex');
    const ib = root.createBuffer(d.arrayOf(d.u16, 3), [0, 1, 2]).$usage('index');
    const u = root.createUniform(d.f32, 1);
    const t = root.createTexture({ size: [4, 4], format: 'rgba8unorm' }).$usage('render');
    const p = root
      .createRenderPipeline({
        attribs: { pos: vl.attrib },
        vertex: ({ pos }) => {
          'use gpu';
          return { $position: d.vec4f(pos, 0, 1) };
        },
        fragment: () => {
          'use gpu';
          return d.vec4f(u.$);
        },
        targets: { format: 'rgba8unorm' },
      })
      .with(vl, vb);
    u.write(k);
    p.withColorAttachment({ view: t, loadOp: 'clear', storeOp: 'store' }).draw(3, k);
    // All arguments, as only TypeGPU leaves out the ones not given
    p.withIndexBuffer(ib)
      .withColorAttachment({ view: t, loadOp: 'clear', storeOp: 'store' })
      .drawIndexed(3, k, 0, 0, 0);
    vb.write([d.vec2f(k), d.vec2f(), d.vec2f()]);
    return k;
  });

  out.encoder = runtime.staged((k) => {
    const u = root.createMutable(d.f32);
    const p = root.createComputePipeline({
      compute: tgpu.computeFn({ workgroupSize: [1] })(() => {
        'use gpu';
        u.$ += 1;
      }),
    });
    const enc = root.createCommandEncoder();
    p.with(enc).dispatchWorkgroups(k);
    p.with(enc).dispatchWorkgroups(k + 1);
    const c = enc.finish();
    root.device.queue.submit([c]);
    return k;
  });

  out.structSchema = runtime.staged((k) => {
    const S = d.struct({ a: d.f32, b: d.vec3f });
    const u = root.createUniform(S, { a: 1, b: d.vec3f(2) });
    const v = { a: k, b: d.vec3f(k) };
    u.write(v);
    const w = S({ a: k, b: v.b });
    w.a = 9;
    u.write(w);
    return [v.a, w.a, d.sizeOf(S)];
  });

  out.arrOfDyn = runtime.staged((n) => {
    const T = d.arrayOf(d.u32, n);
    const b = root.createBuffer(T).$usage('storage');
    const l = tgpu.bindGroupLayout({ v: { storage: d.arrayOf(d.u32), access: 'mutable' } });
    const g = root.createBindGroup(l, { v: b });
    root
      .createComputePipeline({
        compute: tgpu.computeFn({ workgroupSize: [1] })(() => {
          'use gpu';
          l.$.v[0] = 1;
        }),
      })
      .with(g)
      .dispatchWorkgroups(n);
    b.write(Array.from({ length: n }, (_, i) => i));
    return n;
  });

  out.asyncStaged = runtime.staged(async (p) => {
    const n = await p;
    const u = root.createMutable(d.f32, 2);
    const q = root.createComputePipeline({
      compute: tgpu.computeFn({ workgroupSize: [1] })(() => {
        'use gpu';
        u.$ += 1;
      }),
    });
    q.dispatchWorkgroups(n);
    await null;
    u.write(n);
    return n;
  });

  {
    const u0 = root.createMutable(d.f32);
    const lay = tgpu.bindGroupLayout({ v: { uniform: d.f32 } });
    const p0 = root.createComputePipeline({
      compute: tgpu.computeFn({ workgroupSize: [1] })(() => {
        'use gpu';
        u0.$ += lay.$.v;
      }),
    });
    out.sharedOuterPipeline = runtime.staged((k) => {
      const b = root.createBuffer(d.f32, 3).$usage('uniform');
      const q = p0.with(root.createBindGroup(lay, { v: b }));
      return {
        run() {
          q.dispatchWorkgroups(k);
        },
        set: (v) => b.write(v),
      };
    });
  }
  return out;
});

const gpu = app(await init());
const result = {};
{
  const f = gpu.gpuPerCall;
  result.gpuPerCall = (() => {
    const a = f(1),
      b = f(2);
    a.set(1);
    b.set(2);
    a.run();
    b.run();
    a.run();
    return 1;
  })();
}
{
  const f = gpu.gpuCond;
  result.gpuCond = [f(0), f(1), f(2)];
}
{
  const f = gpu.gpuLoop;
  result.gpuLoop = [f(0), f(3)];
}
{
  const f = gpu.gpuPipePick;
  result.gpuPipePick = [f(0), f(2)];
}
{
  const f = gpu.gpuPipeInLoop;
  result.gpuPipeInLoop = [f(0), f(3)];
}
{
  const f = gpu.gpuInitDynLayout;
  result.gpuInitDynLayout = [f(1), f(2)];
}
{
  const f = gpu.sameArgsTwice;
  result.sameArgsTwice = [f(1), f(5)];
}
{
  const f = gpu.condBuffer;
  result.condBuffer = [f(0), f(1), f(0)];
}
{
  const f = gpu.condBuffer2;
  result.condBuffer2 = [f(0), f(1)];
}
{
  const f = gpu.tryBuffer;
  result.tryBuffer = [
    f(() => {}),
    f(() => {
      throw 1;
    }),
  ];
}
{
  const f = gpu.texLoop;
  result.texLoop = [f(0), f(2)];
}
{
  const f = gpu.viewReuse;
  result.viewReuse = [f(1), f(2)];
}
{
  const f = gpu.slotPipelines;
  result.slotPipelines = [f(0), f(1)];
}
{
  const f = gpu.guarded;
  result.guarded = [f(3), f(100)];
}
{
  const f = gpu.render;
  result.render = [f(1), f(2)];
}
{
  const f = gpu.encoder;
  result.encoder = [f(1), f(2)];
}
{
  const f = gpu.structSchema;
  result.structSchema = [f(1), f(2)];
}
{
  const f = gpu.arrOfDyn;
  result.arrOfDyn = [f(1), f(4)];
}
{
  const f = gpu.asyncStaged;
  result.asyncStaged = [await f(1), await Promise.all([f(Promise.resolve(2)), f(3)])];
}
{
  const f = gpu.sharedOuterPipeline;
  result.sharedOuterPipeline = (() => {
    const a = f(1),
      b = f(2);
    a.set(8);
    a.run();
    b.run();
    b.set(3);
    a.run();
    return 1;
  })();
}

globalThis.result = result;
