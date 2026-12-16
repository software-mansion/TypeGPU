import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';

/**
 * Validates WGSL with Naga when it's on the PATH (`naga file.wgsl` validates and prints nothing
 * else on success). Returns whether it ran.
 */
function validateWgsl(code: string): boolean {
  let dir: string | undefined;
  try {
    execFileSync('naga', ['--version'], { stdio: 'ignore' });
  } catch {
    return false;
  }
  try {
    dir = mkdtempSync(join(tmpdir(), 'tgpu-link-'));
    const file = join(dir, 'shader.wgsl');
    writeFileSync(file, code);
    execFileSync('naga', [file], { stdio: 'pipe' });
    return true;
  } catch (error) {
    const stderr = (error as { stderr?: Buffer }).stderr?.toString() ?? String(error);
    throw new Error(`Naga rejected:\n${code}\n\n${stderr}`);
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}

const hasNaga = (() => {
  try {
    execFileSync('naga', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

it.runIf(hasNaga)('validates outputs with Naga, which rejects invalid WGSL', () => {
  expect(validateWgsl('fn f() -> u32 { return 1u; }')).toBe(true);
  expect(() => validateWgsl('fn f() -> u32 { return 1.0; }')).toThrow(/Naga rejected/);
  // A module that binds two variables to one slot is what joined resolves used to produce
  expect(() =>
    validateWgsl(
      '@group(0) @binding(0) var<uniform> a: u32;\n@group(0) @binding(0) var<uniform> b: u32;\n@compute @workgroup_size(1) fn main() { let x = a + b; }',
    ),
  ).toThrow(/Naga rejected/);
});

describe('tgpu.link: projections', () => {
  const time = tgpu.accessor(d.f32);
  const resolution = tgpu.accessor(d.vec2f);

  const aspect = tgpu.fn(
    [d.vec2f],
    d.vec2f,
  )((uv) => {
    'use gpu';
    return d.vec2f(uv.x * (resolution.$.x / resolution.$.y), uv.y);
  });

  const mainVertex = tgpu.vertexFn({
    in: { vertexIndex: d.builtin.vertexIndex },
    out: { outPos: d.builtin.position, uv: d.vec2f },
  })(({ vertexIndex }) => {
    const pos = [d.vec2f(-1, 1), d.vec2f(-1, -1), d.vec2f(1, -1)];
    return { outPos: d.vec4f(pos[vertexIndex], 0, 1), uv: pos[vertexIndex] };
  });

  const fragA = tgpu.fragmentFn({ in: { uv: d.vec2f }, out: d.vec4f })(({ uv }) => {
    return d.vec4f(aspect(uv), 0, 1);
  });
  const fragB = tgpu.fragmentFn({ in: { uv: d.vec2f }, out: d.vec4f })(({ uv }) => {
    return d.vec4f(aspect(uv), time.$, 1);
  });
  const fragC = tgpu.fragmentFn({ in: { uv: d.vec2f }, out: d.vec4f })(({ uv }) => {
    return d.vec4f(uv, time.$, 1);
  });

  function setup(root: Parameters<Parameters<typeof it>[1]>[0]['root']) {
    const timeUniform = root.createUniform(d.f32);
    const resolutionUniform = root.createUniform(d.vec2f);
    const pipelines = [fragA, fragB, fragC].map((fragment) =>
      root
        .with(time, timeUniform)
        .with(resolution, resolutionUniform)
        .createRenderPipeline({ vertex: mainVertex, fragment }),
    );
    return { pipelines, timeUniform, resolutionUniform };
  }

  it('produces one complete module per pipeline, agreeing on names and bindings', ({ root }) => {
    const { pipelines } = setup(root);
    const linked = tgpu['~unstable'].link(pipelines);
    const outputs = pipelines.map((p) => linked.output([p]));

    // B's projection: the shared vertex function, both uniforms, its own fragment function
    expect(outputs[1]?.code).toMatchInlineSnapshot(`
      "struct mainVertex_Output {
        @builtin(position) outPos: vec4f,
        @location(0) uv: vec2f,
      }

      @vertex fn mainVertex(@builtin(vertex_index) vertexIndex: u32) -> mainVertex_Output {
        let pos = array<vec2f, 3>(vec2f(-1, 1), vec2f(-1), vec2f(1, -1));
        return mainVertex_Output(vec4f(pos[vertexIndex], 0f, 1f), pos[vertexIndex]);
      }

      @group(0) @binding(0) var<uniform> resolutionUniform: vec2f;

      fn aspect(uv: vec2f) -> vec2f {
        return vec2f((uv.x * (resolutionUniform.x / resolutionUniform.y)), uv.y);
      }

      @group(0) @binding(1) var<uniform> timeUniform: f32;

      struct fragB_Input {
        @location(0) uv: vec2f,
      }

      @fragment fn fragB(_arg_0: fragB_Input) -> @location(0) vec4f {
        return vec4f(aspect(_arg_0.uv), timeUniform, 1f);
      }"
    `);
    // C doesn't use the resolution uniform, and keeps the link's number for time
    expect(outputs[2]?.code).toContain('@group(0) @binding(1) var<uniform> timeUniform: f32;');
    expect(outputs[2]?.code).not.toContain('resolutionUniform');
    expect(outputs[2]?.code).not.toContain('fragB');

    // Every record appears with the same text in every output that has it
    for (const out of outputs) {
      for (const record of out.declarations) {
        expect(linked.records).toContain(record);
        expect(out.code).toContain(record.code);
      }
      validateWgsl(out.code);
    }
    validateWgsl(linked.code);

    // One catch-all group for the whole link, the same object in every output that uses it
    expect(outputs[0]?.catchall).toBe(linked.catchall);
    expect(outputs[2]?.catchall).toBe(linked.catchall);
    expect(Object.keys(linked.catchall?.[1].layout.entries ?? {})).toEqual(['0', '1']);
  });

  it('matches a separate resolve when the numbering happens to coincide', ({ root }) => {
    const { pipelines } = setup(root);
    const linked = tgpu['~unstable'].link(pipelines);
    // B uses everything the link uses, so a resolve of B alone numbers the same way
    expect(linked.output([pipelines[1] as never]).code).toBe(
      tgpu.resolve([pipelines[1] as never]),
    );
  });

  it('exposes records with identity and direct dependencies', ({ root }) => {
    const { pipelines } = setup(root);
    const linked = tgpu['~unstable'].link(pipelines);

    const [vertex, fragment] = linked.rootsOf(pipelines[1] as never);
    expect(vertex?.name).toBe('mainVertex');
    expect(fragment?.name).toBe('fragB');
    expect(fragment?.deps.map((r) => r.name)).toEqual(['aspect', 'timeUniform', 'fragB_Input']);
    const aspectRecord = fragment?.deps[0];
    expect(aspectRecord?.deps.map((r) => r.name)).toEqual(['resolutionUniform']);
    // The same record whether reached as a dependency or looked up by its node
    expect(linked.recordOf(aspectRecord?.id as object)).toBe(aspectRecord);
    // `aspect` is shared by A and B, and has one record
    expect(linked.records.filter((r) => r.name === 'aspect')).toHaveLength(1);
    expect(linked.records.map((r) => r.name)).toMatchInlineSnapshot(`
      [
        "mainVertex_Output",
        "mainVertex",
        "resolutionUniform",
        "aspect",
        "fragA_Input",
        "fragA",
        "timeUniform",
        "fragB_Input",
        "fragB",
        "fragC_Input",
        "fragC",
      ]
    `);
  });

  it('numbers groups once for the whole link, with holes in outputs that skip a group', () => {
    const layoutA = tgpu.bindGroupLayout({ a: { uniform: d.f32 } });
    const layoutB = tgpu.bindGroupLayout({ b: { uniform: d.f32 } });
    const pinned = tgpu.bindGroupLayout({ p: { uniform: d.f32 } }).$idx(0);
    const useA = tgpu.computeFn({ workgroupSize: [1] })(() => {
      const x = layoutA.$.a;
    });
    const useB = tgpu.computeFn({ workgroupSize: [1] })(() => {
      const x = layoutB.$.b + pinned.$.p;
    });

    const linked = tgpu['~unstable'].link([useA, useB]);
    const a = linked.output([useA]);
    const b = linked.output([useB]);

    // The pin takes group 0 in every output, A and B are numbered after it in first-use order
    expect(a.code).toContain('@group(1) @binding(0) var<uniform> a: f32;');
    expect(b.code).toContain('@group(2) @binding(0) var<uniform> b: f32;');
    expect(b.code).toContain('@group(0) @binding(0) var<uniform> p: f32;');
    expect(a.usedBindGroupLayouts).toEqual([undefined, layoutA]);
    expect(b.usedBindGroupLayouts).toEqual([pinned, undefined, layoutB]);
    expect(linked.usedBindGroupLayouts).toEqual([pinned, layoutA, layoutB]);
    validateWgsl(a.code);
    validateWgsl(b.code);
  });

  it('rejects conflicting pins even when no single output would use both', () => {
    const one = tgpu.bindGroupLayout({ one: { uniform: d.f32 } }).$idx(0);
    const two = tgpu.bindGroupLayout({ two: { uniform: d.f32 } }).$idx(0);
    const useOne = tgpu.computeFn({ workgroupSize: [1] })(() => {
      const x = one.$.one;
    });
    const useTwo = tgpu.computeFn({ workgroupSize: [1] })(() => {
      const x = two.$.two;
    });

    expect(() => tgpu['~unstable'].link([useOne, useTwo])).toThrowErrorMatchingInlineSnapshot(
      `[Error: Bind group layouts 'one' and 'two' are both used by the shader, and both have the group index 0 (set with '.$idx()').]`,
    );
  });

  it('projects a render pipeline into one module per stage', ({ root }) => {
    const { pipelines } = setup(root);
    const linked = tgpu['~unstable'].link([pipelines[1] as never]);
    const stages = Object.fromEntries(
      linked.entryPoints.map(({ stage, record }) => [stage, linked.output([record])]),
    );

    expect(stages.vertex?.code).toMatchInlineSnapshot(`
      "struct mainVertex_Output {
        @builtin(position) outPos: vec4f,
        @location(0) uv: vec2f,
      }

      @vertex fn mainVertex(@builtin(vertex_index) vertexIndex: u32) -> mainVertex_Output {
        let pos = array<vec2f, 3>(vec2f(-1, 1), vec2f(-1), vec2f(1, -1));
        return mainVertex_Output(vec4f(pos[vertexIndex], 0f, 1f), pos[vertexIndex]);
      }"
    `);
    expect(stages.vertex?.catchall).toBeUndefined();
    expect(stages.fragment?.code).not.toContain('mainVertex');
    expect(stages.fragment?.code).toContain('@group(0) @binding(1) var<uniform> timeUniform');
    // Read off the declarations: the fragment stage binds the catch-all group
    expect(stages.fragment?.catchall).toBe(linked.catchall);
    validateWgsl(stages.vertex?.code as string);
    validateWgsl(stages.fragment?.code as string);
  });

  it('prints the enables of the link in every output, never inside a record', () => {
    const half = tgpu.fn([], d.f16)(() => d.f16(1));
    const full = tgpu.fn([], d.f32)(() => 1);
    const linked = tgpu['~unstable'].link([half, full], { enableExtensions: ['f16'] });

    expect(linked.header).toBe('enable f16;\n');
    expect(linked.output([full]).code).toMatchInlineSnapshot(`
      "enable f16;

      fn full() -> f32 {
        return 1f;
      }"
    `);
    for (const record of linked.records) expect(record.code).not.toContain('enable');
  });
});

describe('tgpu.linker: incremental linking', () => {
  const layoutA = tgpu.bindGroupLayout({ x: { uniform: d.u32 } });
  const layoutB = tgpu.bindGroupLayout({ z: { uniform: d.u32 } });
  const readA = () => {
    'use gpu';
    return layoutA.$.x;
  };
  const readB = () => {
    'use gpu';
    return layoutB.$.z + readA();
  };

  it('keeps group numbers given earlier (V23)', () => {
    const linker = tgpu['~unstable'].linker();
    const first = linker.describe([readA]);
    const second = linker.describe([readB]);

    expect(first.fresh.map((r) => r.code).join('\n\n')).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> x: u32;

      fn readA() -> u32 {
        return x;
      }"
    `);
    // readA and x are already committed: only B's declarations are new, at the next group
    expect(second.fresh.map((r) => r.code).join('\n\n')).toMatchInlineSnapshot(`
      "@group(1) @binding(0) var<uniform> z: u32;

      fn readB() -> u32 {
        return (z + readA());
      }"
    `);
    expect(second.roots[0]?.deps.map((r) => r.name)).toEqual(['readA', 'z']);
    expect(second.usedBindGroupLayouts).toEqual([layoutA, layoutB]);
    expect(linker.usedBindGroupLayouts).toEqual([layoutA, layoutB]);
    validateWgsl(linker.records.map((r) => r.code).join('\n\n'));
  });

  it('keeps group numbers when a later entry reaches a new layout first (V24)', () => {
    const readBFirst = () => {
      'use gpu';
      const v = layoutB.$.z;
      return v + readA();
    };
    const linker = tgpu['~unstable'].linker();
    linker.describe([readA]);
    const second = linker.describe([readBFirst]);

    // A resolve with a shared namespace would number B 0 here, colliding with A
    expect(second.fresh.map((r) => r.code).join('\n\n')).toContain(
      '@group(1) @binding(0) var<uniform> z: u32;',
    );
    expect(linker.usedBindGroupLayouts).toEqual([layoutA, layoutB]);
    validateWgsl(linker.records.map((r) => r.code).join('\n\n'));

    // Baseline: the same two requests through a shared namespace collide when joined
    const names = tgpu['~unstable'].namespace();
    const joined = [readA, readBFirst].map((fn) => tgpu.resolve([fn], { names })).join('\n\n');
    expect(joined).toContain('@group(0) @binding(0) var<uniform> x: u32;');
    expect(joined).toContain('@group(0) @binding(0) var<uniform> z: u32;');
    if (hasNaga) {
      const entry = '\n@compute @workgroup_size(1) fn main() { let r = readBFirst(); }';
      expect(() => validateWgsl(joined + entry)).toThrow(/Naga rejected/);
      validateWgsl(linker.records.map((r) => r.code).join('\n\n') + entry);
    }
  });

  it('grows the catch-all group, keeping the binding numbers given earlier', ({ root }) => {
    const first = root.createUniform(d.u32);
    const second = root.createUniform(d.f32);
    const readFirst = () => {
      'use gpu';
      return first.$;
    };
    const readBoth = () => {
      'use gpu';
      return second.$ + d.f32(readFirst());
    };
    const linker = tgpu['~unstable'].linker();
    const a = linker.describe([readFirst]);
    const b = linker.describe([readBoth]);

    expect(a.fresh[0]?.code).toBe('@group(0) @binding(0) var<uniform> first: u32;');
    expect(b.fresh[0]?.code).toBe('@group(0) @binding(1) var<uniform> second: f32;');
    expect(a.catchall?.[1].layout.entries).toStrictEqual({ 0: { uniform: d.u32 } });
    // The catch-all of the whole program has both, the group index never moved
    expect(linker.catchall?.[0]).toBe(0);
    expect(linker.catchall?.[1].layout.entries).toStrictEqual({
      0: { uniform: d.u32 },
      1: { uniform: d.f32 },
    });
  });

  it('rejects a late conflicting pin before committing anything', () => {
    const late = tgpu.bindGroupLayout({ w: { uniform: d.u32 } }).$idx(0);
    const readLate = () => {
      'use gpu';
      return late.$.w + readA();
    };
    const linker = tgpu['~unstable'].linker();
    linker.describe([readA]);
    const before = [...linker.records];

    expect(() => linker.describe([readLate])).toThrowErrorMatchingInlineSnapshot(
      `[Error: Bind group layout 'late' has the group index 0 (set with '.$idx()'), which was already given to 'layoutA' by earlier code of this link.]`,
    );
    expect(linker.records).toEqual(before);
    expect(linker.usedBindGroupLayouts).toEqual([layoutA]);
    // Names weren't taken by the failed request either
    const after = linker.describe([readB]);
    expect(after.fresh.map((r) => r.name)).toEqual(['z', 'readB']);
  });

  it('is idempotent: describing again returns the same records and commits nothing', () => {
    const linker = tgpu['~unstable'].linker();
    linker.describe([readB]);
    const again = linker.describe([readB]);
    const helper = linker.describe([readA]);

    expect(again.fresh).toEqual([]);
    expect(again.roots[0]).toBe(linker.records.at(-1));
    // First reached as a dependency, then asked for directly
    expect(helper.fresh).toEqual([]);
    expect(helper.roots[0]?.name).toBe('readA');
    expect(helper.roots[0]?.code).toContain('fn readA() -> u32');
  });

  it('owns enables: never inside a record, reported once in the header (V26)', () => {
    const half = tgpu.fn([], d.f16)(() => d.f16(1));
    const half2 = tgpu.fn([], d.f16)(() => d.f16(2));
    const linker = tgpu['~unstable'].linker({ enableExtensions: ['f16'] });
    linker.describe([half]);
    linker.describe([half2]);

    expect(linker.header).toBe('enable f16;\n');
    const joined = `${linker.header}\n${linker.records.map((r) => r.code).join('\n\n')}`;
    expect(joined).toMatchInlineSnapshot(`
      "enable f16;

      fn half() -> f16 {
        return 1h;
      }

      fn half2() -> f16 {
        return 2h;
      }"
    `);
    validateWgsl(joined);
  });

  it('reserves identifiers a template declares literally (V28)', () => {
    const helper = tgpu.fn([], d.f32)(() => 1).$name('helper');
    const linker = tgpu['~unstable'].linker();
    const host = linker.describe([], {
      template: 'fn helper() -> f32 { return 2.0; }\nfn useIt() -> f32 { return gen(); }',
      externals: { gen: helper },
    });

    // The generated function gets another name, the template keeps its own
    expect(host.fresh.map((r) => r.name)).toEqual(['helper_1']);
    expect(host.tail).toBe(
      'fn helper() -> f32 { return 2.0; }\nfn useIt() -> f32 { return helper_1(); }',
    );

    // A template declaring a name the linker already gave out is an error, with no commit
    expect(() =>
      linker.describe([], { template: 'fn helper_1() {}', externals: {} }),
    ).toThrowErrorMatchingInlineSnapshot(
      `[Error: The template declares 'helper_1', which this linker already gave to another declaration.]`,
    );
    validateWgsl(`${linker.records.map((r) => r.code).join('\n\n')}\n${host.tail}`);
  });

  it('keeps the extensions it was created with, whatever generated code reads (V27)', () => {
    const pick = tgpu.fn(
      [],
      d.f32,
    )(() => {
      'use gpu';
      if (std.extensionEnabled('f16')) {
        return 1;
      }
      return 2;
    });
    // A linker is bound to its options, and its generation cache is its own: no other
    // resolve with other extensions can warm it
    const plain = tgpu['~unstable'].linker();
    tgpu['~unstable'].resolveToIR([pick], { enableExtensions: ['f16'] });
    expect(plain.describe([pick]).roots[0]?.code).not.toContain('return 1f');
  });
});
