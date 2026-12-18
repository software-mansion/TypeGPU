import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect } from 'vitest';
import {
  d,
  std,
  tgpu,
  type DeclarationRecord,
  type TgpuBindGroupLayout,
  type TgpuRoot,
  unstable_link,
  unstable_linker,
} from 'typegpu';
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
    throw new Error(`Naga rejected:\n${code}\n\n${stderr}`, { cause: error });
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
    const uv = d.vec2f(d.f32(vertexIndex), 1);
    return { outPos: d.vec4f(uv, 0, 1), uv };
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

  function setup(root: TgpuRoot) {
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
    const linked = unstable_link(pipelines);
    const outputs = pipelines.map((p) => linked.output([p]));

    // B's projection: the shared vertex function, both uniforms, its own fragment function
    expect(outputs[1]?.code).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> resolutionUniform: vec2f;

      fn aspect(uv: vec2f) -> vec2f {
        return vec2f(uv.x * (resolutionUniform.x / resolutionUniform.y), uv.y);
      }

      @group(0) @binding(1) var<uniform> timeUniform: f32;

      struct fragB_Input {
        @location(0) uv: vec2f,
      }

      @fragment fn fragB(_arg_0: fragB_Input) -> @location(0) vec4f {
        return vec4f(aspect(_arg_0.uv), timeUniform, 1f);
      }

      struct mainVertex_Output {
        @builtin(position) outPos: vec4f,
        @location(0) uv: vec2f,
      }

      @vertex fn mainVertex(@builtin(vertex_index) vertexIndex: u32) -> mainVertex_Output {
        let uv = vec2f(f32(vertexIndex), 1f);
        return mainVertex_Output(vec4f(uv, 0f, 1f), uv);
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

    // One catch-all group index and one set of binding numbers for the whole link. An output
    // gets the bindings it uses: the same object as any output with the same ones.
    // B uses both uniforms, A only the first
    expect(outputs[1]?.catchall).toBe(linked.catchall);
    expect(outputs[1]?.catchall).toBe(linked.output([pipelines[1] as never]).catchall);
    expect(Object.keys(outputs[0]?.catchall?.[1].layout.entries ?? {})).toEqual(['0']);
    expect(Object.keys(linked.catchall?.[1].layout.entries ?? {})).toEqual(['0', '1']);
    expect(outputs[2]?.catchall?.[0]).toBe(linked.catchall?.[0]);
    const ofC = Object.entries(outputs[2]?.catchall?.[1].layout.entries ?? {});
    expect(ofC.map(([key, entry]) => [key, entry === null])).toEqual([
      ['0', true],
      ['1', false],
    ]);
  });

  it('matches a separate resolve when the numbering happens to coincide', ({ root }) => {
    const { pipelines } = setup(root);
    const linked = unstable_link(pipelines);
    // B uses everything the link uses, so a resolve of B alone numbers the same way
    expect(linked.output([pipelines[1] as never]).code).toBe(tgpu.resolve([pipelines[1] as never]));
  });

  it('exposes records with identity and direct dependencies', ({ root }) => {
    const { pipelines } = setup(root);
    const linked = unstable_link(pipelines);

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
        "resolutionUniform",
        "aspect",
        "fragA_Input",
        "fragA",
        "timeUniform",
        "fragB_Input",
        "fragB",
        "fragC_Input",
        "fragC",
        "mainVertex_Output",
        "mainVertex",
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

    const linked = unstable_link([useA, useB]);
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

    expect(() => unstable_link([useOne, useTwo])).toThrowErrorMatchingInlineSnapshot(
      `[Error: Bind group layouts 'one' and 'two' are both used by the shader, and both have the group index 0 (set with '.$idx()').]`,
    );
  });

  it('projects a render pipeline into one module per stage', ({ root }) => {
    const { pipelines } = setup(root);
    const linked = unstable_link([pipelines[1] as never]);
    const stages = Object.fromEntries(
      linked.entryPoints.map(({ stage, record }) => [stage, linked.output([record])]),
    );

    expect(stages.vertex?.code).toMatchInlineSnapshot(`
      "struct mainVertex_Output {
        @builtin(position) outPos: vec4f,
        @location(0) uv: vec2f,
      }

      @vertex fn mainVertex(@builtin(vertex_index) vertexIndex: u32) -> mainVertex_Output {
        let uv = vec2f(f32(vertexIndex), 1f);
        return mainVertex_Output(vec4f(uv, 0f, 1f), uv);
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
    const linked = unstable_link([half, full], { enableExtensions: ['f16'] });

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
    const linker = unstable_linker();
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
        return z + readA();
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
    const linker = unstable_linker();
    linker.describe([readA]);
    const second = linker.describe([readBFirst]);

    // A resolve with a shared namespace would number B 0 here, colliding with A
    expect(second.fresh.map((r) => r.code).join('\n\n')).toContain(
      '@group(1) @binding(0) var<uniform> z: u32;',
    );
    expect(linker.usedBindGroupLayouts).toEqual([layoutA, layoutB]);
    validateWgsl(linker.records.map((r) => r.code).join('\n\n'));

    // Baseline: two separate resolves number both layouts 0
    expect(tgpu.resolve([readA])).toContain('@group(0) @binding(0) var<uniform> x: u32;');
    expect(tgpu.resolve([readBFirst])).toContain('@group(0) @binding(0) var<uniform> z: u32;');
    if (hasNaga) {
      const entry = '\n@compute @workgroup_size(1) fn main() { let r = readBFirst(); }';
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
    const linker = unstable_linker();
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
    const linker = unstable_linker();
    linker.describe([readA]);
    const before = [...linker.records];

    expect(() => linker.describe([readLate])).toThrowErrorMatchingInlineSnapshot(
      `[Error: Bind group layouts 'layoutA' and 'late' are both used by the shader, and both have the group index 0 (set with '.$idx()').]`,
    );
    expect(linker.records).toEqual(before);
    expect(linker.usedBindGroupLayouts).toEqual([layoutA]);
    // Names weren't taken by the failed request either
    const after = linker.describe([readB]);
    expect(after.fresh.map((r) => r.name)).toEqual(['z', 'readB']);
  });

  it('is idempotent: describing again returns the same records and commits nothing', () => {
    const linker = unstable_linker();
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
    const linker = unstable_linker({ enableExtensions: ['f16'] });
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
    const helper = tgpu
      .fn(
        [],
        d.f32,
      )(() => 1)
      .$name('helper');
    const linker = unstable_linker();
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

  it('reserves template declarations before naming items and puts only the body in the tail', () => {
    const value = tgpu.const(d.f16, 1).$name('item');
    const template =
      '/* /* inner */ const item_1=0; */ enable f16;\nconst item=2h;\nfn sum()->f16{return V+item;}';
    const externals = { V: value };
    const linker = unstable_linker();
    const host = linker.describe([value], { template, externals });
    expect(host.entry?.name).toBe('item_1');
    expect(linker.header).toBe('/* /* inner */ const item_1=0; */ enable f16;\n');
    expect(host.tail).toBe('\nconst item=2h;\nfn sum()->f16{return item_1+item;}');
    // A resolve separates the template from the declarations like any two declarations
    const code = linker.output(host.roots).code + '\n\n' + host.tail;
    expect(code).toBe(tgpu.resolve({ template, externals }));
    validateWgsl(code);
  });

  it('keeps a mixed declaration with its directives and direct dependencies', () => {
    const linker = unstable_linker();
    const value = tgpu.const(d.u32, 2).$name('fixed');
    const rule = tgpu['~unstable'].declare('diagnostic(off, derivative_uniformity);');
    const mixed = tgpu['~unstable']
      .declare('/* half */ enable f16; const fixed=f16(V); D')
      .$uses({ V: value, D: rule });
    const read = tgpu.fn([], d.f16)('M () {return fixed;}').$uses({ M: mixed });
    const { entry, fresh } = linker.describe([read]);
    const [constant, diagnostic, fragment] = fresh;
    expect(fresh).toHaveLength(4);
    expect(constant?.name).toBe('fixed_1');
    expect(diagnostic?.directives).toBe('diagnostic(off, derivative_uniformity);');
    expect(fragment?.directives).toBe('/* half */ enable f16;');
    expect(fragment?.code).toBe(' const fixed=f16(fixed_1); ');
    expect(fragment?.deps).toEqual([constant, diagnostic]);
    expect(entry?.deps).toEqual([fragment]);
    expect(linker.header).toBe('diagnostic(off, derivative_uniformity);\n/* half */ enable f16;\n');
    expect(linker.describe([mixed]).fresh).toEqual([]);
    const output = linker.output([read]);
    expect(output.declarations).toEqual([constant, fragment, entry]);
    validateWgsl(output.code);
  });

  it('reserves later raw declarations in a single resolve and a link', () => {
    const value = tgpu.const(d.u32, 2).$name('x');
    const fixed = tgpu['~unstable'].declare('const x=1u;');
    const code = tgpu.resolve([value, fixed]);
    expect(code).toBe('const x_1 = 2u;\n\nconst x=1u;');
    expect(unstable_link([value, fixed]).code).toBe(code);
    validateWgsl(code);
    const template = '\nfn f(x_1:u32)->u32{return V+x+x_1;} D';
    const request = { template, externals: { V: value, D: fixed } };
    const resolved = tgpu.resolve(request);
    expect(resolved).toContain('return x_2+x+x_1;');
    const linker = unstable_linker();
    const host = linker.describe([value], request);
    expect(linker.output(host.roots).code + '\n\n' + host.tail).toBe(resolved);
    validateWgsl(resolved);
  });

  it('reserves names from nested raw declarations before generating their callers', () => {
    const fixed = tgpu['~unstable'].declare('const x=1u;');
    const wrapper = tgpu['~unstable'].declare('ns.D').$uses({ ns: { D: fixed } });
    const fn = tgpu.fn([], d.u32)('W () {return x;}').$uses({ W: wrapper }).$name('x');
    const code = tgpu.resolve([fn]);
    expect(code).toContain('fn x_1() -> u32 {return x;}');
    validateWgsl(code);
    const value = tgpu.const(d.u32, 2).$name('x');
    const together = tgpu.resolve([value, wrapper]);
    expect(together).toContain('const x_1 = 2u;');
    validateWgsl(together);
  });

  it('commits template directives and literal names only on success', () => {
    const linker = unstable_linker();
    const template = 'enable f16; const k=V;';
    expect(() => linker.describe([], { template, externals: { V: 'invalid' } })).toThrow();
    expect(linker.header).toBe('');
    const { tail } = linker.describe([], { template, externals: { V: 1 } });
    expect(linker.header).toBe('enable f16;\n');
    validateWgsl(linker.header + tail);
  });

  it('keeps a raw function prefix on its named record', () => {
    const half = tgpu.fn([], d.f16)('enable f16; () {return 1h;}');
    const linker = unstable_linker();
    const { entry } = linker.describe([half]);
    expect(entry?.name).toBe('half');
    expect(entry?.directives).toBe('enable f16;');
    expect(entry?.code).toBe('fn half() -> f16 {return 1h;}');
    validateWgsl(linker.output([half]).code);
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
    const plain = unstable_linker();
    tgpu.resolve([pick], { enableExtensions: ['f16'] });
    expect(plain.describe([pick]).roots[0]?.code).not.toContain('return 1f');
  });
});

function closure(roots: readonly DeclarationRecord[]): DeclarationRecord[] {
  const out: DeclarationRecord[] = [];
  const visit = (r: DeclarationRecord) => {
    if (out.includes(r)) return;
    r.deps.forEach(visit);
    out.push(r);
  };
  roots.forEach(visit);
  return out;
}

const joinRecords = (roots: readonly DeclarationRecord[]) =>
  closure(roots)
    .map((r) => r.code)
    .join('\n\n');

function sharedHelper() {
  const S = d.struct({ v: d.f32 }).$name('S');
  const H = tgpu
    .fn(
      [],
      S,
    )(() => S({ v: 1 }))
    .$name('H');
  const A = tgpu
    .fn(
      [],
      d.f32,
    )(() => H().v + 1)
    .$name('A');
  const B = tgpu
    .fn(
      [],
      d.f32,
    )(() => H().v + 2)
    .$name('B');
  return { S, H, A, B };
}

describe('tgpu.linker: catalogue', () => {
  it('links each declaration once, with its direct dependencies', () => {
    const { H, A, B } = sharedHelper();
    const linker = unstable_linker();

    const a = linker.describe([A]);
    const b = linker.describe([B]);

    expect(a.entry?.name).toBe('A');
    expect(b.entry?.name).toBe('B');
    expect(a.entry?.deps.map((r) => r.name)).toEqual(['H']);
    expect(b.entry?.deps).toEqual(a.entry?.deps);
    expect(a.entry?.deps[0]?.deps.map((r) => r.name)).toEqual(['S']);
    expect(joinRecords(b.roots)).toMatchInlineSnapshot(`
      "struct S {
        v: f32,
      }

      fn H() -> S {
        return S(1f);
      }

      fn B() -> f32 {
        return H().v + 2f;
      }"
    `);

    // Non-consuming: asking again returns the same records
    expect(linker.describe([A]).entry).toBe(a.entry);
    // A declaration first linked as a dependency
    const h = linker.describe([H]);
    expect(h.entry).toBe(a.entry?.deps[0]);
    expect(h.roots).toEqual([h.entry]);
    expect(linker.recordOf((h.entry as DeclarationRecord).id)).toBe(h.entry);
  });

  it('commits nothing when a describe fails', () => {
    const { A } = sharedHelper();
    let fail = true;
    const maybeFail = tgpu.comptime(() => {
      if (fail) throw new Error('nope');
      return 1;
    });
    const C = tgpu
      .fn(
        [],
        d.f32,
      )(() => maybeFail() + A())
      .$name('A');
    const linker = unstable_linker();

    expect(() => linker.describe([C])).toThrow();
    fail = false;
    // Neither 'A' (the helper) nor 'A_1' (C, named after it) was taken by the failed attempt
    expect(linker.describe([C]).entry?.name).toBe('A_1');
    expect(linker.describe([A]).entry?.name).toBe('A');
  });

  it('commits a nested describe first, and the outer one finds its names', () => {
    const { H } = sharedHelper();
    const linker = unstable_linker();
    const inner = tgpu
      .fn(
        [],
        d.f32,
      )(() => H().v)
      .$name('inner');
    let innerName: string | undefined;
    const nested = tgpu.comptime(() => {
      innerName = linker.describe([inner]).entry?.name;
      return 0;
    });
    const outer = tgpu
      .fn(
        [],
        d.f32,
      )(() => H().v + inner() + nested())
      .$name('outer');

    const o = linker.describe([outer]);
    expect(innerName).toBe('inner');
    expect(o.entry?.deps.map((r) => r.name)).toEqual(['H', 'inner']);
    expect(joinRecords(o.roots)).toMatchInlineSnapshot(`
      "struct S {
        v: f32,
      }

      fn H() -> S {
        return S(1f);
      }

      fn inner() -> f32 {
        return H().v;
      }

      fn outer() -> f32 {
        return H().v + inner() + 0f;
      }"
    `);
  });
});

describe('tgpu.linker: the rules together', () => {
  const layoutA = tgpu.bindGroupLayout({ x: { uniform: d.u32 } });
  const layoutB = tgpu.bindGroupLayout({ z: { uniform: d.u32 } });

  it('describes an item that binds resources, with records for its variables', ({ root }) => {
    const count = root.createUniform(d.u32).$name('count');
    const total = tgpu
      .fn(
        [],
        d.u32,
      )(() => layoutA.$.x + count.$)
      .$name('total');
    const linker = unstable_linker();
    const described = linker.describe([total]);

    expect(described.entry?.name).toBe('total');
    expect(described.entry?.deps.map((r) => r.code)).toEqual([
      '@group(1) @binding(0) var<uniform> x: u32;',
      '@group(0) @binding(0) var<uniform> count: u32;',
    ]);
    // The catch-all group comes first, then the layouts in the order they were used
    expect(described.catchall?.[0]).toBe(0);
    expect(described.usedBindGroupLayouts[1]).toBe(layoutA);
    // Asking for the variable alone gives the record the function depends on
    expect(linker.describe([count]).entry).toBe(described.entry?.deps[1]);
    validateWgsl(linker.output([total]).code);
  });

  it('commits the numbers of a nested describe first', () => {
    const linker = unstable_linker();
    const inner = tgpu
      .fn(
        [],
        d.u32,
      )(() => layoutA.$.x)
      .$name('inner');
    const nested = tgpu.comptime(() => {
      linker.describe([inner]);
      return 0;
    });
    const outer = tgpu
      .fn(
        [],
        d.u32,
      )(() => layoutB.$.z + d.u32(nested()) + inner())
      .$name('outer');

    const described = linker.describe([outer]);
    // The outer function reached layoutB first, but the nested request committed layoutA
    // before the outer one was numbered
    expect(linker.usedBindGroupLayouts).toEqual([layoutA, layoutB]);
    expect(linker.records.map((r) => r.name)).toEqual(['x', 'inner', 'z', 'outer']);
    expect(described.fresh.map((r) => r.name)).toEqual(['z', 'outer']);
    expect(described.usedBindGroupLayouts).toEqual([layoutA, layoutB]);
    expect(linker.recordOf(described.fresh[0]?.id as object)?.code).toBe(
      '@group(1) @binding(0) var<uniform> z: u32;',
    );
    validateWgsl(linker.output([outer]).code);
  });

  it('keeps what a nested describe committed when the outer one fails', () => {
    const linker = unstable_linker();
    const inner = tgpu
      .fn(
        [],
        d.u32,
      )(() => layoutA.$.x)
      .$name('inner');
    let fail = true;
    const nested = tgpu.comptime(() => {
      linker.describe([inner]);
      if (fail) throw new Error('nope');
      return 0;
    });
    const outer = tgpu
      .fn(
        [],
        d.u32,
      )(() => layoutB.$.z + d.u32(nested()))
      .$name('outer');

    expect(() => linker.describe([outer])).toThrow();
    expect(linker.records.map((r) => r.name)).toEqual(['x', 'inner']);
    expect(linker.usedBindGroupLayouts).toEqual([layoutA]);
    fail = false;
    expect(linker.describe([outer]).fresh.map((r) => r.name)).toEqual(['z', 'outer']);
    expect(linker.usedBindGroupLayouts).toEqual([layoutA, layoutB]);
  });

  it('includes a declaration whose name was asked for during generation', () => {
    const linker = unstable_linker();
    const helper = tgpu
      .fn(
        [],
        d.f32,
      )(() => 1)
      .$name('helper');
    // What a host does to refer to a declaration from its own text: it asks for the name, and
    // spells it out. No reference in the IR tells that `caller` needs `helper`.
    const pasted = {
      get $() {
        const name = linker.describe([helper]).entry?.name;
        return tgpu['~unstable'].rawCodeSnippet(`${name}()`, d.f32, 'runtime').$;
      },
    };
    const caller = tgpu
      .fn(
        [],
        d.f32,
      )(() => pasted.$ + 1)
      .$name('caller');
    const user = tgpu
      .fn(
        [],
        d.f32,
      )(() => caller() * 2)
      .$name('user');

    const described = linker.describe([caller]);
    // The edge that no reference in its code tells of
    expect(described.entry?.deps.map((r) => r.name)).toEqual(['helper']);
    expect(linker.output([described.entry as DeclarationRecord]).code).toBe(
      linker.output([caller]).code,
    );
    expect(described.roots.map((r) => r.name)).toEqual(['caller', 'helper']);
    expect(linker.output([caller]).code).toMatchInlineSnapshot(`
      "fn helper() -> f32 {
        return 1f;
      }

      fn caller() -> f32 {
        return (helper()) + 1f;
      }"
    `);
    // `caller` is reused from the cache here, and still brings `helper` along
    expect(linker.describe([user]).roots.map((r) => r.name)).toEqual(['user', 'helper']);
    validateWgsl(linker.output([user]).code);
  });

  it('checks the single immediate for each output, not for the whole link', () => {
    const a = tgpu['~unstable'].immediateVar(d.f32).$name('a');
    const b = tgpu['~unstable'].immediateVar(d.f32).$name('b');
    const readA = tgpu
      .fn(
        [],
        d.f32,
      )(() => a.$)
      .$name('readA');
    const readB = tgpu
      .fn(
        [],
        d.f32,
      )(() => b.$)
      .$name('readB');

    const linked = unstable_link([readA, readB]);
    expect(linked.output([readA]).usedImmediate).toBe(a);
    expect(linked.output([readB]).usedImmediate).toBe(b);
    // Read off the declarations when the output is asked for by record
    expect(linked.output(linked.rootsOf(readB)).usedImmediate).toBe(b);
    expect(() => linked.code).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot use both immediate variables 'a' and 'b' in a single shader. At most one immediate variable is allowed per output.]`,
    );
  });

  it('gives complete outputs of a linker that grew over time', ({ root }) => {
    const first = root.createUniform(d.u32).$name('first');
    const second = root.createUniform(d.f32).$name('second');
    const readFirst = tgpu
      .fn(
        [],
        d.u32,
      )(() => first.$ + layoutA.$.x)
      .$name('readFirst');
    const readSecond = tgpu
      .fn(
        [],
        d.f32,
      )(() => second.$ + d.f32(readFirst()))
      .$name('readSecond');
    const linker = unstable_linker();
    linker.describe([readFirst]);
    const before = linker.output([readFirst]);
    linker.describe([readSecond]);
    const after = linker.output([readFirst]);

    // The same text, whatever was added to the linker in between
    expect(after.code).toBe(before.code);
    expect(after.declarations).toEqual(before.declarations);
    expect(linker.output([readSecond]).code).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> first: u32;

      @group(1) @binding(0) var<uniform> x: u32;

      fn readFirst() -> u32 {
        return first + x;
      }

      @group(0) @binding(1) var<uniform> second: f32;

      fn readSecond() -> f32 {
        return second + f32(readFirst());
      }"
    `);
    // The catch-all group of an output holds what the output binds, so it's the same object as
    // before. The linker's has everything committed so far.
    expect(after.catchall).toBe(before.catchall);
    expect(Object.keys(after.catchall?.[1].layout.entries ?? {})).toEqual(['0']);
    expect(Object.keys(linker.catchall?.[1].layout.entries ?? {})).toEqual(['0', '1']);
    validateWgsl(linker.output([readSecond]).code);
  });

  it('reports the log resources of an output that is asked for by record', ({ root }) => {
    const logging = tgpu.computeFn({ workgroupSize: [1] })(() => {
      'use gpu';
      console.log(d.u32(7));
    });
    const quiet = tgpu.computeFn({ workgroupSize: [1] })(() => {
      'use gpu';
      const x = d.u32(7);
    });
    const loud = root.createComputePipeline({ compute: logging });
    const silent = root.createComputePipeline({ compute: quiet });
    const linked = unstable_link([loud, silent]);

    const [a, b] = linked.entryPoints;
    expect(linked.output([loud]).logResources).toBeDefined();
    expect(linked.output([silent]).logResources).toBeUndefined();
    expect(linked.output([a?.record as DeclarationRecord]).logResources).toBeDefined();
    expect(linked.output([b?.record as DeclarationRecord]).logResources).toBeUndefined();
  });
});

/**
 * Found by running the linker on every pipeline of the docs examples. Each pipeline fits
 * WebGPU's default limits on its own, and its outputs of a link of all of them don't.
 */
describe('tgpu.link: outputs within the limits each pipeline fits alone', () => {
  /** Uniform buffers in the layouts of `out`, visible to the compute stage */
  function computeUniforms(out: { usedBindGroupLayouts: TgpuBindGroupLayout[] }) {
    let count = 0;
    for (const layout of out.usedBindGroupLayouts) {
      for (const entry of Object.values(layout?.entries ?? {})) {
        if (entry && 'uniform' in entry && (entry.visibility ?? ['compute']).includes('compute')) {
          count++;
        }
      }
    }
    return count;
  }

  // algorithms/sort, simulation/fire-text, simple/ripple-cube, ...: by default a link gives
  // every layout an index of its own, so a link of more than four layouts hands out @group(4)
  // and up, even to an output that uses one layout. Such a module compiles, and its pipeline
  // layout can't be created (maxBindGroups is 4). With `groupsPer: 'item'`, only the layouts
  // an item uses together get different indices.
  it('keeps each output within maxBindGroups when no item uses more than one layout', () => {
    const l0 = tgpu.bindGroupLayout({ v: { uniform: d.f32 } });
    const l1 = tgpu.bindGroupLayout({ v: { uniform: d.f32 } });
    const l2 = tgpu.bindGroupLayout({ v: { uniform: d.f32 } });
    const l3 = tgpu.bindGroupLayout({ v: { uniform: d.f32 } });
    const l4 = tgpu.bindGroupLayout({ v: { uniform: d.f32 } });
    const fns = [
      tgpu.computeFn({ workgroupSize: [1] })(() => {
        const x = l0.$.v;
      }),
      tgpu.computeFn({ workgroupSize: [1] })(() => {
        const x = l1.$.v;
      }),
      tgpu.computeFn({ workgroupSize: [1] })(() => {
        const x = l2.$.v;
      }),
      tgpu.computeFn({ workgroupSize: [1] })(() => {
        const x = l3.$.v;
      }),
      tgpu.computeFn({ workgroupSize: [1] })(() => {
        const x = l4.$.v;
      }),
    ];
    expect(unstable_link(fns).output([fns[4] as never]).usedBindGroupLayouts).toHaveLength(5);

    const linked = unstable_link(fns, { groupsPer: 'item' });
    const last = linked.output([fns[4] as never]);
    validateWgsl(last.code);
    // The same as alone
    expect(last.code).toContain('@group(0) @binding(0) var<uniform> v');
    expect(last.usedBindGroupLayouts).toEqual([l4]);
    // Two items in one module would put two layouts at the same index
    expect(() =>
      linked.output([fns[0] as never, fns[4] as never]),
    ).toThrowErrorMatchingInlineSnapshot(
      `[Error: Bind group layouts 'l0' and 'l4' both have the group index 0 in this link, and cannot be used by the same module. They were numbered for items that don't use both (see 'groupsPer').]`,
    );
    expect(() => linked.code).toThrow(/both have the group index 0/);
  });

  it('numbers the layouts an item uses together apart, and reuses indices across items', ({
    root,
  }) => {
    const shared = tgpu.bindGroupLayout({ s: { uniform: d.f32 } });
    const onlyA = tgpu.bindGroupLayout({ a: { uniform: d.f32 } });
    const onlyB = tgpu.bindGroupLayout({ b: { uniform: d.f32 } });
    const pinned = tgpu.bindGroupLayout({ p: { uniform: d.f32 } }).$idx(1);
    const auto = root.createUniform(d.f32);
    const a = tgpu.computeFn({ workgroupSize: [1] })(() => {
      const x = shared.$.s + onlyA.$.a + auto.$;
    });
    const b = tgpu.computeFn({ workgroupSize: [1] })(() => {
      const x = shared.$.s + onlyB.$.b + pinned.$.p;
    });
    const linked = unstable_link([a, b], { groupsPer: 'item' });

    const ofA = linked.output([a]);
    const ofB = linked.output([b]);
    // `shared` has one index for the whole link, next to the catch-all group of `a` and the pin
    // of `b`. `onlyA` and `onlyB` each take what's free in their own item.
    expect(ofA.catchall?.[0]).toBe(0);
    expect(ofA.usedBindGroupLayouts[1]).toBe(onlyA);
    expect(ofA.usedBindGroupLayouts[2]).toBe(shared);
    expect(ofB.usedBindGroupLayouts[0]).toBe(onlyB);
    expect(ofB.usedBindGroupLayouts[1]).toBe(pinned);
    expect(ofB.usedBindGroupLayouts[2]).toBe(shared);
    expect(ofB.usedBindGroupLayouts).toHaveLength(3);
    validateWgsl(ofA.code);
    validateWgsl(ofB.code);
  });

  it('rejects two layouts with one index that are used together later', () => {
    const l0 = tgpu.bindGroupLayout({ v: { uniform: d.f32 } }).$name('first');
    const l1 = tgpu.bindGroupLayout({ w: { uniform: d.f32 } }).$name('second');
    const useFirst = tgpu.fn([], d.f32)(() => l0.$.v);
    const useSecond = tgpu.fn([], d.f32)(() => l1.$.w);
    const useBoth = tgpu.fn([], d.f32)(() => useFirst() + useSecond());
    const linker = unstable_linker({ groupsPer: 'item' });
    linker.describe([useFirst]);
    linker.describe([useSecond]);

    // Both are at index 0, in code that was handed out
    expect(() => linker.describe([useBoth])).toThrowErrorMatchingInlineSnapshot(
      `[Error: Bind group layouts 'first' and 'second' were given the group index 0 by earlier requests that didn't use them together. Pin one of them with '.$idx()' before it is first linked.]`,
    );
    expect(linker.records.map((r) => r.name)).not.toContain('useBoth');
  });

  // tests/log-test (14 guarded pipelines), simple/ripple-cube, rendering/global-illumination:
  // 13 guarded pipelines have one size uniform each. An output with the link's whole catch-all
  // layout would have 13 uniform buffers visible to compute (maxUniformBuffersPerShaderStage is
  // 12). It gets the automatic bindings it uses, at the link's binding numbers.
  it('keeps the catch-all layout of each output within the per-stage limits', ({ root }) => {
    const pipelines = Array.from({ length: 13 }, () =>
      root.createGuardedComputePipeline(() => {
        'use gpu';
      }),
    );
    const linked = unstable_link(pipelines.map((p) => p.pipeline));

    const out = linked.output([pipelines[0]?.pipeline as never]);
    validateWgsl(out.code);
    expect(computeUniforms(out)).toBe(1);
    expect(computeUniforms(linked)).toBe(13);
    expect(linked.output([pipelines[12]?.pipeline as never]).code).toContain('@binding(12)');
  });
});
