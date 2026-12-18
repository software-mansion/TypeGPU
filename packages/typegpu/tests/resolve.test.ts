import { describe, expect, vi } from 'vitest';
import {
  tgpu,
  d,
  type Configurable,
  type ResolvableObject,
  type TgpuFn,
  type LinkOutput,
  type TgpuRoot,
  unstable_linker,
} from 'typegpu';
import { it } from 'typegpu-testing-utility';

describe('tgpu resolve', () => {
  it('should resolve an external struct', () => {
    const Gradient = d.struct({
      start: d.vec3f,
      end: d.vec3f,
    });
    const resolved = tgpu.resolve({
      template: 'fn foo() { var g: Gradient; }',
      externals: {
        Gradient,
      },
      names: 'strict',
    });
    expect(resolved).toMatchInlineSnapshot(`
      "struct Gradient {
        start: vec3f,
        end: vec3f,
      }

      fn foo() { var g: Gradient; }"
    `);
  });

  it('should resolve a nested external JS struct', () => {
    const resolved = tgpu.resolve({
      template: 'fn foo() { var g = _EXT_.constants.n; }',
      externals: {
        _EXT_: {
          constants: {
            n: 1000,
          },
        },
      },
      names: 'strict',
    });
    expect(resolved).toMatchInlineSnapshot(`"fn foo() { var g = 1000; }"`);
  });

  it('properly resolves a combination of functions, structs and strings', () => {
    const PlayerData = d.struct({
      position: d.vec3f,
      velocity: d.vec3f,
      health: d.f32,
    });

    const getPlayerHealth = tgpu.fn(
      [PlayerData],
      d.f32,
    )((pInfo) => {
      return pInfo.health;
    });

    const resolved = tgpu.resolve({
      template: `
@compute @workgroup_size(1)
fn main() {
  var player: PlayerData;
  player.health = 100;
  let health = getPlayerHealth(player);
}
`,
      externals: {
        PlayerData,
        getPlayerHealth,
      },
      names: 'strict',
    });

    expect(resolved).toMatchInlineSnapshot(`
      "struct PlayerData {
        position: vec3f,
        velocity: vec3f,
        health: f32,
      }

      fn getPlayerHealth(pInfo: PlayerData) -> f32 {
        return pInfo.health;
      }


      @compute @workgroup_size(1)
      fn main() {
        var player: PlayerData;
        player.health = 100;
        let health = getPlayerHealth(player);
      }
      "
    `);
  });

  it('should resolve a function with its dependencies', () => {
    const Random = d.struct({
      seed: d.vec2f,
      range: d.vec2f,
    });

    const random = tgpu.fn([], d.f32)`() {
        var r: Random;
        r.seed = vec2<f32>(3.14, 1.59);
        r.range = vec2<f32>(0.0, 1.0);
        r.seed.x = fract(cos(dot(r.seed, vec2f(23.14077926, 232.61690225))) * 136.8168);
        r.seed.y = fract(cos(dot(r.seed, vec2f(54.47856553, 345.84153136))) * 534.7645);
        return clamp(r.seed.y, r.range.x, r.range.y);
      }`.$uses({ Random });

    const shaderLogic = `
      @compute @workgroup_size(1)
      fn main() {
        var value = randomTest();
      }`;

    const resolved = tgpu.resolve({
      template: shaderLogic,
      externals: { randomTest: random },
      names: 'strict',
    });

    expect(resolved).toMatchInlineSnapshot(`
      "struct Random {
        seed: vec2f,
        range: vec2f,
      }

      fn random() -> f32 {
              var r: Random;
              r.seed = vec2<f32>(3.14, 1.59);
              r.range = vec2<f32>(0.0, 1.0);
              r.seed.x = fract(cos(dot(r.seed, vec2f(23.14077926, 232.61690225))) * 136.8168);
              r.seed.y = fract(cos(dot(r.seed, vec2f(54.47856553, 345.84153136))) * 534.7645);
              return clamp(r.seed.y, r.range.x, r.range.y);
            }


            @compute @workgroup_size(1)
            fn main() {
              var value = random();
            }"
    `);
  });

  it('should resolve an unstruct to its corresponding struct', () => {
    const VertexInfo = d.unstruct({
      color: d.snorm8x4,
      colorHDR: d.unorm10_10_10_2,
      position2d: d.float16x2,
    });

    const resolved = tgpu.resolve({
      template: 'fn foo() { var v: VertexInfo; }',
      externals: { VertexInfo },
      names: 'strict',
    });

    expect(resolved).toMatchInlineSnapshot(`
      "struct VertexInfo {
        color: vec4f,
        colorHDR: vec4f,
        position2d: vec2f,
      }

      fn foo() { var v: VertexInfo; }"
    `);
  });

  it('should resolve an unstruct with a disarray to its corresponding struct', () => {
    const VertexInfo = d.unstruct({
      color: d.snorm8x4,
      colorHDR: d.unorm10_10_10_2,
      position2d: d.float16x2,
      extra: d.disarrayOf(d.snorm8x4, 16),
    });

    const resolved = tgpu.resolve({
      template: 'fn foo() { var v: VertexInfo; }',
      externals: { VertexInfo },
      names: 'strict',
    });

    expect(resolved).toMatchInlineSnapshot(`
      "struct VertexInfo {
        color: vec4f,
        colorHDR: vec4f,
        position2d: vec2f,
        extra: array<vec4f, 16>,
      }

      fn foo() { var v: VertexInfo; }"
    `);
  });

  it('should resolve vertex attributes inside loose schemas to the types of their formats', () => {
    const layout = tgpu.vertexLayout(d.disarrayOf(d.float32x2));
    // Not allowed by the types, but worked in JS
    const attrib = layout.attrib as unknown as d.AnyData;
    const VertexInfo = d.unstruct({ v: attrib, arr: d.disarrayOf(attrib, 2) });

    expect(tgpu.resolve([VertexInfo])).toBe(`struct VertexInfo {
  v: vec2f,
  arr: array<vec2f, 2>,
}`);
  });

  it('should resolve an unstruct with a complex nested structure', () => {
    const Extra = d.unstruct({
      a: d.snorm8,
      b: d.snorm8x4,
      c: d.float16x2,
    });

    const More = d.unstruct({
      a: d.snorm8,
      b: d.snorm8x4,
    });

    const VertexInfo = d.unstruct({
      color: d.snorm8x4,
      colorHDR: d.unorm10_10_10_2,
      position2d: d.float16x2,
      extra: Extra,
      more: d.disarrayOf(More, 16),
    });

    const resolved = tgpu.resolve({
      template: 'fn foo() { var v: VertexInfo; }',
      externals: { VertexInfo },
      names: 'strict',
    });

    expect(resolved).toMatchInlineSnapshot(`
      "struct Extra {
        a: f32,
        b: vec4f,
        c: vec2f,
      }

      struct More {
        a: f32,
        b: vec4f,
      }

      struct VertexInfo {
        color: vec4f,
        colorHDR: vec4f,
        position2d: vec2f,
        extra: Extra,
        more: array<More, 16>,
      }

      fn foo() { var v: VertexInfo; }"
    `);
  });

  it('should resolve object externals and replace their usages in template', () => {
    const getColor = tgpu
      .fn(
        [],
        d.vec3f,
      )(`() -> vec3f {
        let color = vec3f();
        return color;
      }`)
      .$name('get_color');

    const layout = tgpu.bindGroupLayout({
      intensity: { uniform: d.u32 },
    });

    const resolved = tgpu.resolve({
      template: `
      fn main () {
        let c = functions.getColor() * layout.$.intensity;
      }`,
      externals: {
        layout,
        functions: { getColor },
      },
      names: 'strict',
    });

    expect(resolved).toMatchInlineSnapshot(`
      "fn get_color() -> vec3f {
              let color = vec3f();
              return color;
            }

      @group(0) @binding(0) var<uniform> intensity: u32;


            fn main () {
              let c = get_color() * intensity;
            }"
    `);
  });

  it('should resolve only used object externals and ignore non-existing', () => {
    const getColor = tgpu.fn([], d.vec3f)`() {
      let color = vec3f();
      return color;
    }`;

    const getIntensity = tgpu.fn([], d.vec3f)`() {
      return 1;
    }`;

    const layout = tgpu.bindGroupLayout({
      intensity: { uniform: d.u32 },
    });

    const resolved = tgpu.resolve({
      template: `
      fn main () {
        let c = functions.getColor() * layout.$.intensity;
        let i = function.getWater();
      }`,
      externals: {
        layout,
        functions: { getColor, getIntensity },
      },
      names: 'strict',
    });

    expect(resolved).toContain('let i = function.getWater();');
    expect(resolved).not.toContain('get_intensity');
  });

  it('should resolve deeply nested objects', () => {
    expect(
      tgpu.resolve({
        template: 'fn main () { let x = a.b.c.d + a.e; }',
        externals: {
          a: {
            b: {
              c: {
                d: 2,
              },
            },
            e: 3,
          },
        },
        names: 'strict',
      }),
    ).toMatchInlineSnapshot(`"fn main () { let x = 2 + 3; }"`);
  });

  it('should treat dot as a regular character in regex when resolving object access externals and not a wildcard', () => {
    expect(
      tgpu.resolve({
        template: `
fn main () {
  let x = a.b;
  let y = axb;
}`,
        externals: {
          a: {
            b: 3,
          },
          axb: 2,
        },
        names: 'strict',
      }),
    ).toMatchInlineSnapshot(`
      "
      fn main () {
        let x = 3;
        let y = 2;
      }"
    `);
  });

  it('allows resolving multiple pipelines', ({ root }) => {
    const renderPipeline = root.createRenderPipeline({
      vertex: tgpu.vertexFn({ out: { pos: d.builtin.position } })`/* impl */`,
      fragment: tgpu.fragmentFn({ out: d.vec4f })`/* impl */`,
      targets: { format: 'rgba8unorm' },
    });

    const computePipeline = root.createComputePipeline({
      compute: tgpu.computeFn({ workgroupSize: [1, 1, 1] })`/* impl */`,
    });

    expect(tgpu.resolve([renderPipeline, computePipeline])).toMatchInlineSnapshot(`
      "struct vertex_Output {
        @builtin(position) pos: vec4f,
      }

      @vertex fn vertex() -> vertex_Output /* impl */

      @compute @workgroup_size(1) fn compute() /* impl */

      @fragment fn fragment() -> @location(0) vec4f /* impl */"
    `);
  });

  it('throws when resolving resources originating from different roots', async () => {
    const root1 = await tgpu.init();
    const root2 = await tgpu.init();

    expect(() =>
      tgpu.resolve([
        root1.createMutable(d.u32, 1).$name('A'),
        root2.createMutable(d.u32, 1).$name('B'),
        tgpu.const(d.u32, 1).$name('C'),
        root2.createSampler({}).$name('D'),
      ]),
    ).toThrowErrorMatchingInlineSnapshot(
      `[Error: Found resources originating from different roots in a single resolve (root 1: A; root 2: B, D).]`,
    );
  });
});

describe('tgpu resolve - nesting', () => {
  it('should allow for nested use', () => {
    const pi = tgpu.const(d.f32, Math.PI);

    function getPi2() {
      'use gpu';
      return pi.$ * 2;
    }

    const getDeclarationsOfGetPi2 = tgpu.comptime(() => {
      return tgpu.resolveWithContext([getPi2]).declarations.length;
    });

    function foo() {
      'use gpu';
      return getPi2() * pi.$ + getDeclarationsOfGetPi2();
    }

    expect(tgpu.resolve([foo])).toMatchInlineSnapshot(`
      "const pi = 3.141592653589793f;

      fn getPi2() -> f32 {
        return pi * 2f;
      }

      fn foo() -> f32 {
        return getPi2() * pi + 2f;
      }"
    `);
  });

  it('should allow for nested use of a linker', () => {
    const linker = unstable_linker();

    const getGeneratedName = tgpu.comptime((resource: ResolvableObject) => {
      return linker.describe([], { template: 'resource', externals: { resource } }).tail;
    });

    const comment = tgpu.comptime((msg: string) =>
      tgpu['~unstable'].rawCodeSnippet(`// ${msg}`, d.Void),
    );

    const FLAG = tgpu.const(d.bool, false).$name('flag');

    function foo() {
      'use gpu';
      const flag = true;
      const a = FLAG.$ && flag;
      comment(getGeneratedName(FLAG)).$;
    }

    expect(linker.output(linker.describe([foo]).roots).code).toMatchInlineSnapshot(`
      "const flag = false;

      fn foo() {
        const flag_1 = true;
        const a = flag && flag_1;
        // flag
      ;
      }"
    `);
  });

  it('commits a constant first reached by a nested template only once', () => {
    const linker = unstable_linker();
    const FLAG = tgpu.const(d.bool, false).$name('flag');
    const recordName = tgpu.comptime(() => {
      const nested = linker.describe([], { template: 'resource', externals: { resource: FLAG } });
      expect(nested.tail).toBe('flag');
      expect(nested.fresh.map((r) => r.name)).toEqual(['flag']);
    });

    function foo() {
      'use gpu';
      recordName();
      return FLAG.$;
    }

    const outer = linker.describe([foo]);
    expect(outer.fresh.map((r) => r.name)).toEqual(['foo']);
    expect(linker.output([foo]).declarations.map((r) => r.name)).toEqual(['flag', 'foo']);
  });

  it('includes a folded helper and its dependencies when a nested template names it', () => {
    const linker = unstable_linker();
    const K = tgpu.const(d.f32, 2);
    const Pair = d.arrayOf(d.f32, 2);
    const pair = tgpu.fn(
      [],
      Pair,
    )(() => {
      'use gpu';
      return Pair([K.$, 1]);
    });

    const nameOfPair = tgpu.comptime(() => {
      const nested = linker.describe([], { template: 'pair', externals: { pair } });
      expect(nested.tail).toBe('pair');
      expect(linker.output(nested.roots).declarations.map((r) => r.name)).toEqual(['K', 'pair']);
      return 0;
    });
    const main = () => {
      'use gpu';
      const n = pair().length;
      return n + nameOfPair();
    };

    const { entry } = linker.describe([main]);
    expect(entry?.code).not.toContain('pair()');
    expect(linker.output([main]).declarations.map((r) => r.name)).toEqual(['K', 'pair', 'main']);
  });

  it('reuses the logs of a pipeline that a nested request generated first', ({ root }) => {
    const linker = unstable_linker();
    const inner = tgpu.computeFn({ workgroupSize: [1] })(() => {
      'use gpu';
      console.log('inner');
    });
    const p = root.createComputePipeline({ compute: inner });
    let first: LinkOutput | undefined;
    const sub = tgpu.comptime(() => {
      first = linker.output(linker.describe([p]).roots);
    });
    const outer = tgpu.computeFn({ workgroupSize: [1] })(() => {
      'use gpu';
      sub();
      console.log('outer');
    });
    const q = root.createComputePipeline({ compute: outer });

    const combined = linker.output(linker.describe([q]).roots);
    const replay = linker.describe([p]);
    const last = linker.output(replay.roots);
    expect([...(first?.logResources?.logIdToMeta.keys() ?? [])]).toEqual([1]);
    expect([...(combined.logResources?.logIdToMeta.keys() ?? [])]).toEqual([1, 2]);
    expect(replay.fresh).toEqual([]);
    expect(last.code).toBe(first?.code);
    expect(last.logResources?.logIdToMeta).toEqual(first?.logResources?.logIdToMeta);
    expect(last.logResources?.dataBuffer).toBe(combined.logResources?.dataBuffer);
  });

  it('rejects another root before replaying a lazy that described a logging pipeline', ({
    root,
    device,
  }) => {
    const otherRoot = tgpu.initFromDevice({ device });
    const linker = unstable_linker();
    const h = tgpu.fn(
      [],
      d.u32,
    )(() => {
      'use gpu';
      console.log('h');
      return 1;
    });
    const inner = root.createComputePipeline({
      compute: tgpu.computeFn({ workgroupSize: [1] })(() => {
        'use gpu';
        h();
      }),
    });
    const x = tgpu.lazy(() => {
      linker.describe([inner]);
      return 2;
    });
    const pipeline = (r: TgpuRoot) =>
      r.createComputePipeline({
        compute: tgpu.computeFn({ workgroupSize: [1] })(() => {
          'use gpu';
          const n = h() + x.$;
        }),
      });
    const first = pipeline(root);
    linker.describe([first]);
    const logs = linker.output([first]).logResources;
    expect([...(logs?.logIdToMeta.keys() ?? [])]).toEqual([1]);
    expect(() => linker.describe([pipeline(otherRoot)])).toThrow(/one root/);
    const retry = linker.describe([pipeline(root)]);
    expect(linker.output(retry.roots).logResources?.logIdToMeta).toEqual(logs?.logIdToMeta);
  });
});

describe('tgpu resolveWithContext', () => {
  it('should resolve a template with external values', () => {
    const Gradient = d.struct({
      start: d.vec3f,
      end: d.vec3f,
    });

    const { code } = tgpu.resolveWithContext({
      template: `
        fn getGradientAngle(gradient: Gradient) -> f32 {
          return atan(gradient.end.y - gradient.start.y, gradient.end.x - gradient.start.x);
        }
      `,
      externals: { Gradient },
      names: 'strict',
    });

    expect(code).toMatchInlineSnapshot(`
      "struct Gradient {
        start: vec3f,
        end: vec3f,
      }


              fn getGradientAngle(gradient: Gradient) -> f32 {
                return atan(gradient.end.y - gradient.start.y, gradient.end.x - gradient.start.x);
              }
            "
    `);
  });

  it('should resolve a template with additional config', () => {
    const configSpy = vi.fn((innerCfg) => innerCfg);

    const Voxel = d.struct({
      position: d.vec3f,
      color: d.vec4f,
    });
    const { code } = tgpu.resolveWithContext({
      template: `
          fn getVoxelColor(voxel: Voxel) -> vec4f {
            return voxel.color;
          }
        `,
      externals: { Voxel },
      names: 'strict',
      config: (cfg) => cfg.pipe(configSpy),
    });

    expect(code).toMatchInlineSnapshot(`
      "struct Voxel {
        position: vec3f,
        color: vec4f,
      }


                fn getVoxelColor(voxel: Voxel) -> vec4f {
                  return voxel.color;
                }
              "
    `);

    // verify resolveWithContext::config impl is being called
    expect(configSpy.mock.lastCall?.[0]).toBeDefined();
  });

  it('should resolve a template with a slot', () => {
    const configSpy = vi.fn((innerCfg) => innerCfg);

    const v = d.vec4f(1, 0, 1, 0);
    const colorSlot = tgpu.slot<d.v4f>();

    const Voxel = d.struct({
      position: d.vec3f,
      color: d.vec4f,
    });
    const { code } = tgpu.resolveWithContext({
      template: `
          fn getVoxelColor(voxel: Voxel) -> vec4f {
            return voxel.color * colorTint;
          }
        `,
      externals: { Voxel, colorTint: colorSlot },
      names: 'strict',
      config: (cfg) => cfg.with(colorSlot, v).pipe(configSpy),
    });

    expect(code).toMatchInlineSnapshot(`
      "struct Voxel {
        position: vec3f,
        color: vec4f,
      }


                fn getVoxelColor(voxel: Voxel) -> vec4f {
                  return voxel.color * vec4f(1, 0, 1, 0);
                }
              "
    `);
    // verify resolveWithContext::config impl is actually working
    expect(configSpy.mock.lastCall?.[0].bindings).toEqual([[colorSlot, v]]);
  });

  it('pipes a configuration without repeating its bindings', () => {
    const a = tgpu.slot<number>();
    const b = tgpu.slot<number>();
    const c = tgpu.slot<number>();
    let bindings: Configurable['bindings'] = [];

    tgpu.resolve({
      template: 'fn main() {}',
      externals: {},
      config: (cfg) => {
        const piped = cfg
          .with(a, 1)
          .pipe((inner) => inner.with(b, 2).pipe((innermost) => innermost.with(c, 3)));
        bindings = piped.bindings;
        return piped;
      },
    });

    expect(bindings).toEqual([
      [a, 1],
      [b, 2],
      [c, 3],
    ]);
  });

  it('pipes without creating an extra configuration', () => {
    const slot = tgpu.slot<number>();

    tgpu.resolve({
      template: 'fn main() {}',
      externals: {},
      config: (cfg) => {
        const configured = cfg.with(slot, 1);
        const piped = configured.pipe((inner) => inner);

        expect(piped).toBe(configured);

        return piped;
      },
    });
  });

  it('should warn when external is neither wgsl nor an object', () => {
    using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    tgpu.resolve({
      template: 'fn testFn() { var a = identity(1); return; }',
      externals: { identity: (a: number) => a },
    });

    expect(consoleWarnSpy.mock.calls[0]).toMatchInlineSnapshot(`
      [
        "⚠️ [external-omitted] ",
        "During resolution, the external 'identity' has been omitted. Only TGPU resources, 'use gpu' functions, primitives, and plain JS objects can be used as externals.",
      ]
    `);
  });

  it('should warn when the end of external chain was reached without a resolvable', () => {
    using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const getColor = tgpu.fn([])`() {
      let color = EXT.p.q;
    }`.$uses({ EXT: { p: { q: { r: d.vec3f() } } } });

    expect(tgpu.resolve([getColor])).toMatchInlineSnapshot(`
      "fn getColor() {
            let color = EXT.p.q;
          }"
    `);

    expect(consoleWarnSpy.mock.calls[0]).toMatchInlineSnapshot(`
      [
        "⚠️ [external-omitted] ",
        "During resolution, the external 'EXT.p.q' has been omitted. Only TGPU resources, 'use gpu' functions, primitives, and plain JS objects can be used as externals.",
      ]
    `);
  });

  it('should not warn when In/Out are unused', () => {
    using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    tgpu.resolve({
      template: 'fn testFn() { return; }',
      externals: {},
    });

    expect(consoleWarnSpy).toHaveBeenCalledTimes(0);
  });

  it('does not resolve the same nested property twice', () => {
    using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const resolved = tgpu.resolve({
      template: 'fn testFn() { return _EXT_.n + _EXT_.n; }',
      externals: { _EXT_: { n: 100 } },
    });

    expect(resolved).toMatchInlineSnapshot(`"fn testFn() { return 100 + 100; }"`);

    expect(consoleWarnSpy).toHaveBeenCalledTimes(0);
  });

  it('makes automatic bindings visible only to the stages using them', ({ root }) => {
    const offset = root.createUniform(d.vec2f);
    const color = root.createUniform(d.vec4f);
    const scale = root.createReadonly(d.f32);

    const getScale = () => {
      'use gpu';
      return scale.$;
    };
    const scaled = (value: number) => {
      'use gpu';
      return value * getScale();
    };

    const pipeline = root.createRenderPipeline({
      vertex: ({ $vertexIndex }) => {
        'use gpu';
        const x = scaled(d.f32($vertexIndex));
        return { $position: d.vec4f(d.vec2f(x, 0) + offset.$, 0, 1) };
      },
      fragment: () => {
        'use gpu';
        return color.$ * scaled(1);
      },
      targets: { format: 'rgba8unorm' },
    });

    const { catchall } = tgpu.resolveWithContext([pipeline]);
    expect(catchall?.[1].layout.entries).toStrictEqual({
      0: { storage: d.f32, access: 'readonly', visibility: ['vertex', 'fragment'] },
      1: { uniform: d.vec2f, visibility: ['vertex'] },
      2: { uniform: d.vec4f, visibility: ['fragment'] },
    });
  });

  it('keeps automatic binding visibility when resolving an entry function twice', ({ root }) => {
    const time = root.createUniform(d.f32);
    const main = tgpu.vertexFn({ out: { position: d.builtin.position } })(() => {
      'use gpu';
      return { position: d.vec4f(time.$, 0, 0, 1) };
    });

    const { catchall } = tgpu.resolveWithContext([main, main]);
    expect(catchall?.[1].layout.entries).toStrictEqual({
      0: { uniform: d.f32, visibility: ['vertex'] },
    });
  });

  it('keeps automatic bindings visible to every stage outside entry functions', ({ root }) => {
    const scale = root.createUniform(d.f32);
    const doubled = () => {
      'use gpu';
      return 2 * scale.$;
    };

    const { catchall } = tgpu.resolveWithContext([doubled]);
    expect(catchall?.[1].layout.entries).toStrictEqual({ 0: { uniform: d.f32 } });
  });

  it('keeps automatic binding visibility of plain functions resolved by an entry function', ({
    root,
  }) => {
    const scale = root.createUniform(d.f32);
    const doubled = () => {
      'use gpu';
      return 2 * scale.$;
    };
    const main = tgpu.computeFn({ workgroupSize: [1] })`{ let x = doubled(); }`.$uses({ doubled });

    const { catchall } = tgpu.resolveWithContext([main]);
    expect(catchall?.[1].layout.entries).toStrictEqual({
      0: { uniform: d.f32, visibility: ['compute'] },
    });
  });
});

describe('resolve without template', () => {
  it('warns when using deprecated resolve API', () => {
    using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const Boid = d.struct({ pos: d.vec2f, vel: d.vec2f });

    tgpu.resolve({ externals: { Boid }, template: '' });

    expect(consoleWarnSpy.mock.calls[0]).toMatchInlineSnapshot(`
      [
        "⚠️ [deprecated] ",
        "Calling resolve with an empty template is deprecated and will soon return an empty string. Consider using the 'tgpu.resolve(resolvableArray, options)' API instead.",
      ]
    `);
  });

  it('resolves one item', () => {
    const Boid = d.struct({ pos: d.vec2f, vel: d.vec2f });

    expect(tgpu.resolve([Boid])).toMatchInlineSnapshot(`
      "struct Boid {
        pos: vec2f,
        vel: vec2f,
      }"
    `);
  });

  it('resolves items with dependencies', () => {
    const Boid = d.struct({ pos: d.vec2f, vel: d.vec2f });

    const myFn = tgpu.fn(
      [],
      Boid,
    )(() => {
      return Boid({ pos: d.vec2f(1, 2), vel: d.vec2f(3, 4) });
    });

    expect(tgpu.resolve([myFn])).toMatchInlineSnapshot(`
      "struct Boid {
        pos: vec2f,
        vel: vec2f,
      }

      fn myFn() -> Boid {
        return Boid(vec2f(1, 2), vec2f(3, 4));
      }"
    `);
  });

  it('resolves multiple items', () => {
    const Boid = d.struct({ pos: d.vec2f, vel: d.vec2f });
    const Player = d.struct({ hp: d.u32, str: d.f32 });

    expect(tgpu.resolve([Boid, Player])).toMatchInlineSnapshot(`
      "struct Boid {
        pos: vec2f,
        vel: vec2f,
      }

      struct Player {
        hp: u32,
        str: f32,
      }"
    `);
  });

  it('does not duplicate dependencies', () => {
    const Boid = d.struct({ pos: d.vec2f, vel: d.vec2f });

    const myFn1 = tgpu.fn(
      [],
      Boid,
    )(() => {
      return Boid({ pos: d.vec2f(1, 2), vel: d.vec2f(3, 4) });
    });

    const myFn2 = tgpu.fn(
      [],
      Boid,
    )(() => {
      return Boid({ pos: d.vec2f(10, 20), vel: d.vec2f(30, 40) });
    });

    expect(tgpu.resolve([myFn1, myFn2])).toMatchInlineSnapshot(`
      "struct Boid {
        pos: vec2f,
        vel: vec2f,
      }

      fn myFn1() -> Boid {
        return Boid(vec2f(1, 2), vec2f(3, 4));
      }

      fn myFn2() -> Boid {
        return Boid(vec2f(10, 20), vec2f(30, 40));
      }"
    `);
  });

  it('resolves unnamed items', () => {
    expect(tgpu.resolve([d.struct({ pos: d.vec2f, vel: d.vec2f })])).toMatchInlineSnapshot(`
        "struct item {
          pos: vec2f,
          vel: vec2f,
        }"
      `);
  });
});

describe('tgpu resolveWithContext declarations', () => {
  it('reports each module-scope declaration with its resolved name', () => {
    const Boid = d.struct({
      pos: d.vec3f,
      vel: d.vec3f,
    });

    const getSpeed = tgpu.fn([Boid], d.f32)((boid) => boid.vel.x);

    const isFast = tgpu.fn([Boid], d.bool)((boid) => getSpeed(boid) > 1);

    const { code, declarations } = tgpu.resolveWithContext([isFast], {
      names: 'strict',
    });

    expect(declarations.map((decl) => decl.name)).toEqual(['Boid', 'getSpeed', 'isFast']);
    // The code is exactly the declarations, joined.
    expect(declarations.map((decl) => decl.code).join('\n\n')).toBe(code);
  });

  it('reports declarations that have no name', () => {
    const declaration = '/* my declaration */';
    const myDecl = tgpu['~unstable'].declare(declaration);

    const main = () => {
      'use gpu';
      myDecl;
    };

    const { declarations } = tgpu.resolveWithContext([main], { names: 'strict' });

    expect(declarations).toContainEqual({ name: undefined, code: declaration });
  });

  it('does not include the template itself in declarations', () => {
    const Gradient = d.struct({
      start: d.vec3f,
      end: d.vec3f,
    });

    const { declarations } = tgpu.resolveWithContext({
      template: 'fn foo() { var g: Gradient; }',
      externals: { Gradient },
      names: 'strict',
    });

    expect(declarations.map((decl) => decl.name)).toEqual(['Gradient']);
  });

  it('reports only the declarations a linker request was the first to name', () => {
    const Boid = d.struct({
      pos: d.vec3f,
    });

    const getX = tgpu.fn([Boid], d.f32)((boid) => boid.pos.x);
    const getY = tgpu.fn([Boid], d.f32)((boid) => boid.pos.y);

    const linker = unstable_linker();

    const first = linker.describe([getX]);
    const second = linker.describe([getY]);

    expect(first.fresh.map((decl) => decl.name)).toEqual(['Boid', 'getX']);
    // Boid was named by the first request
    expect(second.fresh.map((decl) => decl.name)).toEqual(['getY']);
    expect(second.entry?.deps.map((decl) => decl.name)).toEqual(['Boid']);
  });

  it('applies bind group indices to declaration code', () => {
    const layout = tgpu.bindGroupLayout({
      ambient: { uniform: d.vec3f },
    });

    const readAmbient = tgpu.fn([], d.vec3f)(() => layout.$.ambient);

    const { declarations } = tgpu.resolveWithContext([readAmbient], {
      names: 'strict',
    });

    const ambient = declarations.find((decl) => decl.name === 'ambient');
    expect(ambient?.code).toContain('@group(0)');
    expect(ambient?.code).not.toContain('#BIND_GROUP_LAYOUT');
  });
});

describe('tgpu.resolve name order', () => {
  it('names template references before declarations they bring along', () => {
    const declare = tgpu['~unstable'].declare;
    const A = tgpu.const(d.u32, 1).$name('size');
    const B = tgpu.const(d.u32, 2).$name('size');
    const D = declare('const y=B;').$uses({ B });
    // Both generated names must avoid the template parameter.
    expect(
      tgpu.resolve({ externals: { A, D }, template: '\nfn fun(size_1:u32)->u32{return A+y;} D' }),
    ).toBe(
      'const size = 1u;\n\nconst size_2 = 2u;\n\nconst y=size_2;\n\n\nfn fun(size_1:u32)->u32{return size+y;} ',
    );

    const F = tgpu.fn([], d.u32)('(){return 1u;}').$name('size');
    const viaFn = tgpu.fn([], d.u32)('D () {return y;}').$uses({ D }).$name('f2');
    expect(
      tgpu.resolve({
        externals: { F, viaFn },
        template: '\nfn fun(size_1:u32)->u32{return F()+viaFn();}',
      }),
    ).toBe(
      'fn size() -> u32 {return 1u;}\n\nconst size_2 = 2u;\n\nconst y=size_2;\n\nfn f2() -> u32 {return y;}\n\n\nfn fun(size_1:u32)->u32{return size()+f2();}',
    );

    const G = tgpu.fn([], d.u32)('(){return 2u;}').$name('size');
    const DD = declare('fn getSize()->u32{return G();}').$uses({ G });
    expect(
      tgpu.resolve({
        externals: { F, DD },
        template: '\nfn fun(size_1:u32)->u32{return F()+getSize();} DD',
      }),
    ).toBe(
      'fn size() -> u32 {return 1u;}\n\nfn size_2() -> u32 {return 2u;}\n\nfn getSize()->u32{return size_2();}\n\n\nfn fun(size_1:u32)->u32{return size()+getSize();} ',
    );
  });

  it('names an anonymous struct after the header on the first resolve', ({ root, device }) => {
    // Built by a helper, so that the struct isn't named after a variable
    const anon = () => d.struct({ x: d.f32 });
    const cases: Record<string, (P: ReturnType<typeof anon>) => TgpuFn> = {
      result: (P) =>
        tgpu.fn([d.f32], P)('(item: f32) -> Pair {return Pair(item);}').$uses({ Pair: P }),
      explicit: (P) => tgpu.fn([], P)('()->Pair{return Pair(1);}').$uses({ Pair: P }),
      argument: (P) => tgpu.fn([P], P)('(p:Pair)->Pair{return Pair(p.x);}').$uses({ Pair: P }),
      array: (P) =>
        tgpu
          .fn(
            [],
            d.arrayOf(P, 2),
          )('()->array<Pair,2>{return array<Pair,2>();}')
          .$uses({ Pair: P }),
      nested: (P) => tgpu.fn([], P)('()->ns.P{return ns.P(1);}').$uses({ ns: { P } }),
    };
    for (const [key, make] of Object.entries(cases)) {
      const fn = make(anon()).$name('make');
      const first = tgpu.resolve([fn]);
      expect(first, key).toBe(tgpu.resolve([fn]));
      expect(first, key).toMatch(key === 'nested' ? /^struct ns_P \{/ : /^struct Pair \{/);
    }

    const P = anon();
    const make = tgpu
      .fn(
        [d.f32],
        P,
      )('(item: f32) -> Pair {return Pair(item);}')
      .$uses({ Pair: P })
      .$name('make');
    const main = tgpu
      .computeFn({ workgroupSize: [1] })('{_=make(1);}')
      .$uses({ make });
    root.createComputePipeline({ compute: main }).dispatchWorkgroups(1);
    const code = (device.mock.createShaderModule.mock.calls[0] as { code: string }[])[0]?.code;
    expect(code).toContain('struct Pair {');
    expect(code).toContain('fn make(item: f32) -> Pair {return Pair(item);}');
  });
});

it('maps loose vertex attributes and their arrays to the format type', () => {
  const layout = tgpu.vertexLayout(d.disarrayOf(d.float32x2));
  const attr = layout.attrib as unknown as d.AnyData;
  const code = tgpu.resolve([d.unstruct({ v: attr, arr: d.disarrayOf(attr, 2) })]);
  expect(code).toContain('v: vec2f,');
  expect(code).toContain('arr: array<vec2f, 2>,');
});
