import { describe, expect, vi } from 'vitest';
import {
  tgpu,
  d,
  common,
  type Configurable,
  type ResolvableObject,
  type TgpuFn,
  type TgpuRoot,
} from 'typegpu';
import { lowerWgsl, wgslTarget } from 'typegpu/~internal';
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
      }fn foo() { var g: Gradient; }"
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
      }fn foo() { var v: VertexInfo; }"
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
      }fn foo() { var v: VertexInfo; }"
    `);
  });

  it('should resolve vertex attributes inside loose schemas to the types of their formats', () => {
    const layout = tgpu.vertexLayout(d.disarrayOf(d.float32x2));
    // Not allowed by the types, but worked in JS
    const attrib = layout.attrib as unknown as d.AnyData;
    const VertexInfo = d.unstruct({ v: attrib, arr: d.disarrayOf(attrib, 2) });

    expect(tgpu.resolve([VertexInfo])).toMatchInlineSnapshot(`
      "struct VertexInfo {
        v: vec2f,
        arr: array<vec2f, 2>,
      }"
    `);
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
      }fn foo() { var v: VertexInfo; }"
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

      @fragment fn fragment() -> @location(0)  vec4f /* impl */

      @compute @workgroup_size(1, 1, 1) fn compute() /* impl */"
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
      "const pi: f32 = 3.141592653589793f;

      fn getPi2() -> f32 {
        return (pi * 2f);
      }

      fn foo() -> f32 {
        return ((getPi2() * pi) + 2f);
      }"
    `);
  });

  it('should allow for nested use with a shared namespace', () => {
    const namespace = tgpu['~unstable'].namespace();

    const nestedDeclarations: string[] = [];
    const getGeneratedName = tgpu.comptime((resource: ResolvableObject) => {
      const { code, declarations } = tgpu.resolveWithContext({
        template: `resource`,
        externals: { resource },
        names: namespace,
      });
      nestedDeclarations.push(...declarations.map((d) => d.code));
      return code;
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

    // A nested resolve completes and commits first: it emits FLAG, even though the outer
    // resolve has reached it, and the outer one finds FLAG already emitted. The nested text
    // is spliced into the outer function here (as a comment), so the declaration of `flag`
    // ends up inside the comment and the outer output is invalid on its own and when joined.
    // Embedding a nested resolve's text is not supported: a name has to be asked for without
    // emitting (a non-consuming lookup), see the prototype report.
    expect(tgpu.resolve([foo], { names: namespace })).toMatchInlineSnapshot(`
      "fn foo() {
        const flag_1 = true;
        let a = (flag && flag_1);
        // const flag: bool = false;flag;
      }"
    `);
    expect(nestedDeclarations).toStrictEqual(['const flag: bool = false;']);
  });

  it('declares a resource that the outer resolve has not reached yet in the nested resolve', () => {
    const namespace = tgpu['~unstable'].namespace();
    const FLAG = tgpu.const(d.bool, false).$name('flag');

    let nested = '';
    const recordName = tgpu.comptime((resource: ResolvableObject) => {
      nested = tgpu.resolve({ template: 'resource', externals: { resource }, names: namespace });
    });

    function foo() {
      'use gpu';
      recordName(FLAG);
      return FLAG.$;
    }

    const code = tgpu.resolve({ template: 'foo', externals: { foo }, names: namespace });
    expect(nested).toMatchInlineSnapshot(`"const flag: bool = false;flag"`);
    expect(code).toMatchInlineSnapshot(`
      "fn foo() -> bool {
        return flag;
      }foo"
    `);
  });

  it('emits what the outer resolve has reached in the nested resolve, numbering bind groups per resolve', () => {
    const A = tgpu.bindGroupLayout({ a: { uniform: d.u32 } });
    const B = tgpu.bindGroupLayout({ b: { uniform: d.u32 } });
    const readA = () => {
      'use gpu';
      return A.$.a;
    };
    const names = tgpu['~unstable'].namespace();

    let nested = '';
    const nest = tgpu.comptime(() => {
      nested = tgpu.resolve([readA], { names });
    });
    const main = tgpu.computeFn({ workgroupSize: [1] })(() => {
      'use gpu';
      const y = B.$.b + 1;
      const z = readA();
      nest();
      const t = z + y;
    });

    const result = tgpu.resolveWithContext([main], { names });
    // The nested resolve completes first and emits what it reaches, with its own group numbers
    expect(nested).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> a: u32;

      fn readA() -> u32 {
        return a;
      }"
    `);
    // The outer one leaves out what was emitted, but numbers its layouts by itself: A is reported
    // at index 1 while the nested output declared it at 0, and joined, `a` and `b` collide on
    // @group(0) @binding(0). Group numbers have to be owned by the namespace (pinned on first
    // commit) for joined outputs to agree, see the prototype report.
    expect(result.code).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> b: u32;

      @compute @workgroup_size(1) fn main() {
        let y = (b + 1u);
        let z = readA();
        let t = (z + y);
      }"
    `);
    expect(result.usedBindGroupLayouts).toStrictEqual([B, A]);
  });

  it('emits what the outer resolve has reached in the nested resolve, with its own automatic bind group', ({
    root,
  }) => {
    const first = root.createUniform(d.u32);
    const second = root.createUniform(d.u32);
    const readSecond = () => {
      'use gpu';
      return second.$;
    };
    const names = tgpu['~unstable'].namespace();

    let nested: ReturnType<typeof tgpu.resolveWithContext> | undefined;
    const nest = tgpu.comptime(() => {
      nested = tgpu.resolveWithContext([readSecond], { names });
    });
    const main = tgpu.computeFn({ workgroupSize: [1] })(() => {
      'use gpu';
      const y = first.$ + 1;
      const z = readSecond();
      nest();
      const t = z + y;
    });

    const result = tgpu.resolveWithContext([main], { names });
    expect(nested?.code).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> second: u32;

      fn readSecond() -> u32 {
        return second;
      }"
    `);
    expect(nested?.declarations.map((d) => d.name)).toStrictEqual(['second', 'readSecond']);
    // Joined, `first` and `second` collide on @group(0) @binding(0), and the outer catch-all
    // group puts `second` at binding 1, where nothing declares it
    expect(result.code).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> first: u32;

      @compute @workgroup_size(1) fn main() {
        let y = (first + 1u);
        let z = readSecond();
        let t = (z + y);
      }"
    `);
    expect(Object.keys(result.catchall?.[1].layout.entries ?? {})).toStrictEqual(['0', '1']);
  });

  it('emits what a nested resolve refers to in the nested resolve, even if the outer resolve reached it', () => {
    const names = tgpu['~unstable'].namespace();
    const K = tgpu.const(d.f32, 2);
    const Pair = d.arrayOf(d.f32, 2);
    const pair = tgpu.fn(
      [],
      Pair,
    )(() => {
      'use gpu';
      return Pair([K.$, 1]);
    });

    let nested = '';
    const nameOfPair = tgpu.comptime(() => {
      nested = tgpu.resolve({ template: 'pair', externals: { pair }, names });
      return 0;
    });
    const main = () => {
      'use gpu';
      // The call is folded away
      const n = pair().length;
      return n + nameOfPair();
    };

    const code = tgpu.resolve([main], { names });
    expect(nested).toMatchInlineSnapshot(`
      "const K: f32 = 2f;

      fn pair() -> array<f32, 2> {
        return array<f32, 2>(K, 1f);
      }pair"
    `);
    expect(code).toMatchInlineSnapshot(`
      "fn main() -> i32 {
        const n = 2;
        return (n + 0i);
      }"
    `);
  });
});

describe('nested resolves with WGSL lowering', () => {
  const structured = { unstable_target: { ...wgslTarget, lowerRaw: lowerWgsl } };

  it('emits a raw function and its bind group in the nested resolve', () => {
    const A = tgpu.bindGroupLayout({ a: { uniform: d.u32 } });
    const B = tgpu.bindGroupLayout({ b: { uniform: d.u32 } });
    const readA = tgpu.fn([], d.u32)`() { return A.$.a; }`.$uses({ A });
    const options = { names: tgpu['~unstable'].namespace(), ...structured };
    let nested: string | undefined;
    const nest = tgpu.comptime(() => {
      nested = tgpu.resolve([readA], options);
    });
    const main = () => {
      'use gpu';
      const bValue = B.$.b + 1;
      const aValue = readA();
      nest();
      return bValue + aValue;
    };

    const result = tgpu.resolveWithContext([main], options);
    expect(nested).toContain('@group(0) @binding(0) var<uniform> a: u32;');
    expect(nested).toContain('fn readA() -> u32');
    // Joined, `a` (nested) and `b` (outer) collide on @group(0) @binding(0), and A is reported at 1
    expect(result.usedBindGroupLayouts).toStrictEqual([B, A]);
    expect(result.code).toContain('@group(0) @binding(0) var<uniform> b: u32;');
    expect(result.declarations.map((d) => d.name)).toEqual(['b', 'main']);
    expect(tgpu.resolve([readA], { names: options.names })).toBe('');
  });

  it('emits the automatic binding of a copied caller in the nested resolve', ({ root }) => {
    const first = root.createUniform(d.u32);
    const second = root.createUniform(d.u32);
    const raw = tgpu.fn([], d.u32)`() { return second; }`.$uses({ second });
    const readSecond = () => {
      'use gpu';
      return raw();
    };
    const options = { names: tgpu['~unstable'].namespace(), ...structured };
    let nested: string | undefined;
    const nest = tgpu.comptime(() => {
      nested = tgpu.resolve([readSecond], options);
    });
    const main = () => {
      'use gpu';
      const x = first.$ + 1;
      const y = readSecond();
      nest();
      return x + y;
    };

    const result = tgpu.resolveWithContext([main], options);
    // Joined, `second` (nested) and `first` (outer) collide on @group(0) @binding(0)
    expect(nested).toContain('@group(0) @binding(0) var<uniform> second: u32;');
    expect(result.code).toContain('@group(0) @binding(0) var<uniform> first: u32;');
    expect(result.declarations.map((d) => d.name)).toEqual(['first', 'main']);
    expect(Object.keys(result.catchall?.[1].layout.entries ?? {})).toStrictEqual(['0', '1']);
    expect(tgpu.resolve([readSecond], options)).toBe('');
  });

  it('emits every root of a fragment in the nested resolve', () => {
    const constants = tgpu['~unstable'].declare('const a = 1u; const b = 2u;');
    const sum = tgpu.fn([], d.u32)`constants () { return a + b; }`.$uses({ constants });
    const options = { names: tgpu['~unstable'].namespace(), ...structured };
    let nested: string | undefined;
    const nest = tgpu.comptime(() => {
      nested = tgpu.resolve([sum], options);
    });
    const main = () => {
      'use gpu';
      const n = sum();
      nest();
      return n;
    };

    const result = tgpu.resolveWithContext([main], options);
    expect(nested).toMatchInlineSnapshot(`
      "const a: u32 = 1u;

      const b: u32 = 2u;

      fn sum() -> u32 {
        return (a + b);
      }"
    `);
    expect(result.declarations.map((d) => d.name)).toEqual(['main']);
    expect(tgpu.resolve([constants], { names: options.names })).toBe('');
  });

  it.each([
    [true, true],
    [true, false],
    [false, true],
  ])(
    'emits a folded raw call in the nested resolve (outer lowering %s, nested lowering %s)',
    (outer, inner) => {
      const names = tgpu['~unstable'].namespace();
      const pair = tgpu.fn([], d.arrayOf(d.f32, 2))`() { return array<f32, 2>(2, 1); }`;
      let nested: string | undefined;
      const nest = tgpu.comptime(() => {
        nested = tgpu.resolve({
          names,
          template: 'fn usePair() -> f32 { return pair()[0]; }',
          externals: { pair },
          ...(inner ? structured : {}),
        });
        return 0;
      });
      const main = () => {
        'use gpu';
        const n = pair().length;
        return n + nest();
      };

      const result = tgpu.resolveWithContext([main], { names, ...(outer ? structured : {}) });
      expect(nested).toContain('return pair()[0');
      expect(nested).toMatch(/^fn pair\(\)/);
      expect(result.declarations.map((d) => d.name)).toEqual(['main']);
      expect(tgpu.resolve([pair], { names, ...structured })).toBe('');
      expect(tgpu.resolve([pair], { names })).toBe('');
    },
  );
});

describe('nested resolves reusing cached code', () => {
  const A = tgpu.bindGroupLayout({ a: { uniform: d.u32 } });
  const B = tgpu.bindGroupLayout({ b: { uniform: d.u32 } });
  const prepass = (items: unknown[], names: ReturnType<(typeof tgpu)['~unstable']['namespace']>) =>
    tgpu['~unstable'].resolveToIR(items as never, { names });

  it.each(['plain', 'deeper', 'raw'])(
    'emits the dependencies of a cached function in the nested resolve (%s)',
    (variant) => {
      const names = tgpu['~unstable'].namespace();
      const readA = () => {
        'use gpu';
        return A.$.a;
      };
      const middle = () => {
        'use gpu';
        return readA() + 1;
      };
      const deeper = () => {
        'use gpu';
        return middle() + 1;
      };
      const raw = tgpu.fn([], d.u32)('() { return readA(); }').$uses({ readA });
      const cached = variant === 'deeper' ? deeper : variant === 'raw' ? raw : middle;
      prepass([cached], names);

      let nested: string | undefined;
      const nest = tgpu.comptime(() => {
        nested = tgpu.resolve([readA], { names });
      });
      const main = tgpu.computeFn({ workgroupSize: [1] })(() => {
        'use gpu';
        const y = B.$.b + 1;
        const z = cached();
        nest();
        const t = z + y;
      });

      const result = tgpu.resolveWithContext([main], { names });
      expect(nested).toContain('@group(0) @binding(0) var<uniform> a: u32;');
      expect(nested).toContain('fn readA() -> u32');
      // Joined, `a` and `b` collide on @group(0) @binding(0)
      expect(result.usedBindGroupLayouts).toStrictEqual([B, A]);
      expect(result.code).toContain('@group(0) @binding(0) var<uniform> b: u32;');
      expect(result.code).not.toContain('var<uniform> a');
      expect(result.code).not.toContain('fn readA');
    },
  );

  it('emits the automatic bindings of a cached function in the nested resolve', ({ root }) => {
    const names = tgpu['~unstable'].namespace();
    const first = root.createUniform(d.u32);
    const second = root.createUniform(d.u32);
    const readSecond = () => {
      'use gpu';
      return second.$;
    };
    const middle = () => {
      'use gpu';
      return readSecond() + 1;
    };
    prepass([middle], names);

    let nested: string | undefined;
    const nest = tgpu.comptime(() => {
      nested = tgpu.resolve([readSecond], { names });
    });
    const main = tgpu.computeFn({ workgroupSize: [1] })(() => {
      'use gpu';
      const y = first.$ + 1;
      const z = middle();
      nest();
      const t = z + y;
    });

    const result = tgpu.resolveWithContext([main], { names });
    // Joined, `second` and `first` collide on @group(0) @binding(0)
    expect(nested).toContain('@group(0) @binding(0) var<uniform> second: u32;');
    expect(result.code).toContain('@group(0) @binding(0) var<uniform> first: u32;');
    expect(result.code).not.toContain('var<uniform> second');
  });

  it('emits the dependencies of a cached function in a nested resolve under a render pipeline', ({
    root,
  }) => {
    const names = tgpu['~unstable'].namespace();
    const readA = () => {
      'use gpu';
      return A.$.a;
    };
    const middle = () => {
      'use gpu';
      return readA() + 1;
    };
    prepass([middle], names);

    let nested: string | undefined;
    const nest = tgpu.comptime(() => {
      nested = tgpu.resolve([readA], { names });
    });
    const fragment = tgpu.fragmentFn({ out: d.vec4f })(() => {
      'use gpu';
      const y = B.$.b + 1;
      const z = middle();
      nest();
      return d.vec4f(d.f32(z + y));
    });
    const pipeline = root.createRenderPipeline({
      vertex: common.fullScreenTriangle,
      fragment,
      targets: { format: 'rgba8unorm' },
    });

    const result = tgpu.resolveWithContext([pipeline], { names });
    // Joined, `a` and `b` collide on @group(0) @binding(0)
    expect(nested).toContain('@group(0) @binding(0) var<uniform> a: u32;');
    expect(result.code).toContain('@group(0) @binding(0) var<uniform> b: u32;');
    expect(result.code).not.toContain('var<uniform> a');
  });

  it.each(['structured', 'raw'])(
    'splices a folded %s helper into the caller when a nested resolve text is embedded (invalid)',
    (variant) => {
      const names = tgpu['~unstable'].namespace();
      const Arr = d.arrayOf(d.u32, 2);
      const h =
        variant === 'raw'
          ? tgpu.fn([], Arr)('() { return array<u32, 2>(1u, 2u); }')
          : tgpu.fn(
              [],
              Arr,
            )(() => {
              'use gpu';
              return Arr();
            });
      const expression = tgpu.comptime(() => {
        const code = tgpu.resolve({ names, externals: { h }, template: 'h()[0]' });
        return tgpu['~unstable'].rawCodeSnippet(code, d.u32);
      });
      const f = () => {
        'use gpu';
        const n = h().length;
        return expression().$ + d.u32(n);
      };

      const module = prepass([f], names);
      // Nothing makes h a root of f any more
      expect(module.roots).toHaveLength(1);

      // The nested resolve emitted h into the text that the comptime embeds in f, so the
      // declaration of h sits inside an expression: invalid WGSL
      const code = tgpu.resolve([f], { names });
      expect(code).toMatch(/return \(fn h\(\) ?-> ?array<u32, ?2>/);
    },
  );

  it('leaves out a helper that a discarded nested resolve emitted for a different caller (invalid)', () => {
    const names = tgpu['~unstable'].namespace();
    const Arr = d.arrayOf(d.u32, 2);
    const h = tgpu.fn(
      [],
      Arr,
    )(() => {
      'use gpu';
      return Arr();
    });
    const expression = tgpu.comptime(() => {
      const code = tgpu.resolve({ names, externals: { h }, template: 'h()[0]' });
      return tgpu['~unstable'].rawCodeSnippet(code, d.u32);
    });
    const f = () => {
      'use gpu';
      const n = h().length;
      return expression().$ + d.u32(n);
    };
    const g = () => {
      'use gpu';
      const n = h().length;
      return expression().$ * d.u32(n);
    };

    // The nested resolve in the prepass emits h into text that only f's cached IR holds
    prepass([f], names);
    const code = tgpu.resolve([g], { names });
    expect(code).toContain('return (h()[0] * u32(n));');
    // h was emitted (consumed) by the earlier nested resolve, so g's output calls an undeclared h
    expect(code).not.toContain('fn h()');
  });

  it.each(['generation', 'flattening'])(
    'splices a helper emitted by a nested resolve into the caller when retrying after a failed %s (invalid)',
    (failure) => {
      const names = tgpu['~unstable'].namespace();
      const Arr = d.arrayOf(d.u32, 2);
      const h = tgpu.fn(
        [],
        Arr,
      )(() => {
        'use gpu';
        return Arr();
      });
      const expression = tgpu.comptime(() => {
        const code = tgpu.resolve({ names, externals: { h }, template: 'h()[0]' });
        return tgpu['~unstable'].rawCodeSnippet(code, d.u32);
      });
      const f = () => {
        'use gpu';
        const n = h().length;
        return expression().$ + d.u32(n);
      };
      // Rejected by generation (a number isn't resolvable), or by flattening (the buffer size
      // needs f16)
      const broken =
        failure === 'generation'
          ? Number.NaN
          : tgpu.fn(
              [d.ptrStorage(d.buffer(6))],
              d.u32,
            )(() => {
              'use gpu';
              return 1;
            });

      if (failure === 'flattening') {
        // Generation only checks the schema the first time, the flattener checks it every time
        tgpu['~unstable'].resolveToIR([broken as never], { names, enableExtensions: ['f16'] });
      }
      expect(() => tgpu.resolve([f, broken as never], { names })).toThrow();
      // The nested resolve committed h while the outer one was generating. The outer failure
      // doesn't undo it, and the text with h's declaration is baked into f's cached IR
      const code = tgpu.resolve([f], { names });
      expect(code).toContain('return (fn h() -> array<u32, 2> {');
    },
  );

  it.for(['layout', 'buffer', 'immediate', 'layout after a failed generation'])(
    'emits a helper with its resources in the nested resolve that refers to it (%s)',
    (variant, { root }) => {
      const names = tgpu['~unstable'].namespace();
      const buffer = root.createUniform(d.u32);
      const immediate = tgpu['~unstable'].immediateVar(d.u32);
      const h = tgpu.fn(
        [],
        d.u32,
      )(
        variant === 'buffer'
          ? () => {
              'use gpu';
              return buffer.$;
            }
          : variant === 'immediate'
            ? () => {
                'use gpu';
                return immediate.$;
              }
            : () => {
                'use gpu';
                return A.$.a;
              },
      );
      let prefix = '';
      const sub = tgpu.comptime(() => {
        prefix = tgpu.resolve({
          names,
          externals: { h },
          template: 'fn sub() -> u32 { return h(); }',
        });
      });
      const caller = tgpu.fn(
        [],
        d.u32,
      )(() => {
        'use gpu';
        sub();
        return 5;
      });

      // h is reached as a sibling of caller, but the nested resolve completes first and emits it
      if (variant.endsWith('generation')) {
        expect(() => tgpu.resolve([h, caller, Number.NaN as never], { names })).toThrow();
      } else {
        prepass([h, caller], names);
      }
      expect(prefix).toMatch(/fn h\(\) -> u32 \{[^]*\}fn sub\(\) -> u32 \{ return h\(\); \}$/);
      if (variant === 'buffer') {
        expect(prefix).toMatch(/@group\(0\) @binding\(0\) var<uniform> buffer\w*: u32;/);
      } else if (variant === 'immediate') {
        expect(prefix).toMatch(/var<immediate> immediate\w*: u32;/);
      } else {
        expect(prefix).toContain('@group(0) @binding(0) var<uniform> a: u32;');
      }

      // caller itself doesn't reference h, so its output has neither h nor h's resources
      const result = tgpu.resolveWithContext([caller], { names });
      expect(result.code).not.toContain('fn h()');
      expect(result.catchall).toBeUndefined();
      expect(result.usedImmediate).toBeUndefined();
      expect(result.usedBindGroupLayouts).toStrictEqual([]);
    },
  );

  it.each(['prepass', 'failed generation'])(
    'splices a helper emitted by a nested resolve in a cached lazy into the caller (%s, invalid)',
    (variant) => {
      const names = tgpu['~unstable'].namespace();
      const Arr = d.arrayOf(d.u32, 2);
      const h = tgpu.fn(
        [],
        Arr,
      )(() => {
        'use gpu';
        return Arr();
      });
      const x = tgpu.lazy(() =>
        tgpu['~unstable'].rawCodeSnippet(
          tgpu.resolve({ names, externals: { h }, template: 'h()[0]' }),
          d.u32,
        ),
      );
      const f = () => {
        'use gpu';
        const n = h().length;
        return x.$ + d.u32(n);
      };
      const g = () => {
        'use gpu';
        const m = h().length;
        return 1 + x.$ + d.u32(m);
      };

      if (variant === 'prepass') {
        prepass([f], names);
      } else {
        expect(() => tgpu.resolve([f, Number.NaN as never], { names })).toThrow();
      }
      const code = tgpu.resolve([g], { names });
      // The lazy's cached text carries h's declaration into the middle of an expression
      expect(code).toContain('return ((1u + fn h() -> array<u32, 2> {');
    },
  );

  it('reuses the logs of a pipeline that a nested resolve generated first', ({ root }) => {
    using _ = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const names = tgpu['~unstable'].namespace();
    const inner = tgpu.computeFn({ workgroupSize: [1] })(() => {
      'use gpu';
      console.log('inner');
    });
    const p = root.createComputePipeline({ compute: inner });
    let first: ReturnType<typeof tgpu.resolveWithContext> | undefined;
    const sub = tgpu.comptime(() => {
      first = tgpu.resolveWithContext([p], { names });
    });
    const outer = tgpu.computeFn({ workgroupSize: [1] })(() => {
      'use gpu';
      sub();
      console.log('outer');
    });
    const q = root.createComputePipeline({ compute: outer });

    const mid = tgpu.resolveWithContext([q], { names });
    const last = tgpu.resolveWithContext([p], { names });
    expect([...(first?.logResources?.logIdToMeta.keys() ?? [])]).toStrictEqual([1]);
    expect([...(mid.logResources?.logIdToMeta.keys() ?? [])]).toStrictEqual([2]);
    expect(last.code).toBe('');
    expect([...(last.logResources?.logIdToMeta.keys() ?? [])]).toStrictEqual([1]);
  });

  it('reuses a lazy for another root when its nested resolve emitted a helper that logs', ({
    root,
    device,
  }) => {
    const otherRoot = tgpu.initFromDevice({ device });
    const names = tgpu['~unstable'].namespace();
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
    // The nested resolve shares the root of the first outer one, so it emits that one's `h`
    const x = tgpu.lazy(() => {
      tgpu.resolve([inner], { names });
      return 2;
    });
    const pipeline = (r: TgpuRoot) =>
      r.createComputePipeline({
        compute: tgpu.computeFn({ workgroupSize: [1] })(() => {
          'use gpu';
          const n = h() + x.$;
        }),
      });
    const logIds = (r: TgpuRoot) => [
      ...(tgpu.resolveWithContext([pipeline(r)], { names }).logResources?.logIdToMeta.keys() ?? []),
    ];

    const earlier = otherRoot.createComputePipeline({
      compute: tgpu.computeFn({ workgroupSize: [1] })(() => {
        'use gpu';
        console.log('earlier');
      }),
    });
    tgpu.resolve([earlier], { names });

    expect(logIds(root)).toStrictEqual([1]);
    // Not the id of `h` in the first root, which the nested resolve emitted
    expect(logIds(otherRoot)).toStrictEqual([2]);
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

    expect(declarations[0]).toStrictEqual({ name: undefined, code: declaration });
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

  it('reports only newly emitted declarations when sharing a namespace', () => {
    const Boid = d.struct({
      pos: d.vec3f,
    });

    const getX = tgpu.fn([Boid], d.f32)((boid) => boid.pos.x);
    const getY = tgpu.fn([Boid], d.f32)((boid) => boid.pos.y);

    const names = tgpu['~unstable'].namespace();

    const first = tgpu.resolveWithContext([getX], { names });
    const second = tgpu.resolveWithContext([getY], { names });

    expect(first.declarations.map((decl) => decl.name)).toEqual(['Boid', 'getX']);
    // Boid is memoized in the namespace, so it is neither re-emitted nor re-reported.
    expect(second.declarations.map((decl) => decl.name)).toEqual(['getY']);
  });

  it('numbers bind groups per resolution when functions are reused from a shared namespace', () => {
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
    const names = tgpu['~unstable'].namespace();

    // Generates (and caches) `readA` without emitting it
    tgpu['~unstable'].resolveToIR([readA], { names });
    const result = tgpu.resolveWithContext([readB], { names });

    expect(result.code).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> x: u32;

      fn readA() -> u32 {
        return x;
      }

      @group(1) @binding(0) var<uniform> z: u32;

      fn readB() -> u32 {
        return (z + readA());
      }"
    `);
    expect(result.usedBindGroupLayouts).toHaveLength(2);
    expect(result.usedBindGroupLayouts[0]).toBe(layoutA);
    expect(result.usedBindGroupLayouts[1]).toBe(layoutB);
  });

  it('numbers fixed bindings per resolution when functions are reused from a shared namespace', ({
    root,
  }) => {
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
    const names = tgpu['~unstable'].namespace();

    tgpu['~unstable'].resolveToIR([readFirst], { names });
    const result = tgpu.resolveWithContext([readBoth], { names });

    expect(result.code).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> first: u32;

      fn readFirst() -> u32 {
        return first;
      }

      @group(0) @binding(1) var<uniform> second: f32;

      fn readBoth() -> f32 {
        return (second + f32(readFirst()));
      }"
    `);
    expect(result.catchall?.[1].layout.entries).toStrictEqual({
      0: { uniform: d.u32 },
      1: { uniform: d.f32 },
    });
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
    // `size_1` would shadow A if B took its name
    expect(
      tgpu.resolve({ externals: { A, D }, template: '\nfn fun(size_1:u32)->u32{return A+y;} D' }),
    ).toBe(
      'const size: u32 = 1u;\n\nconst size_1: u32 = 2u;\n\nconst y=size_1;\nfn fun(size_1:u32)->u32{return size+y;} ',
    );

    const F = tgpu.fn([], d.u32)('(){return 1u;}').$name('size');
    const viaFn = tgpu.fn([], d.u32)('D () {return y;}').$uses({ D }).$name('f2');
    expect(
      tgpu.resolve({
        externals: { F, viaFn },
        template: '\nfn fun(size_1:u32)->u32{return F()+viaFn();}',
      }),
    ).toBe(
      'fn size() -> u32 {return 1u;}\n\nconst size_1: u32 = 2u;\n\nconst y=size_1;\n\nfn f2() -> u32 {return y;}\nfn fun(size_1:u32)->u32{return size()+f2();}',
    );

    const G = tgpu.fn([], d.u32)('(){return 2u;}').$name('size');
    const DD = declare('fn getSize()->u32{return G();}').$uses({ G });
    expect(
      tgpu.resolve({
        externals: { F, DD },
        template: '\nfn fun(size_1:u32)->u32{return F()+getSize();} DD',
      }),
    ).toBe(
      'fn size() -> u32 {return 1u;}\n\nfn size_1() -> u32 {return 2u;}\n\nfn getSize()->u32{return size_1();}\nfn fun(size_1:u32)->u32{return size()+getSize();} ',
    );
  });

  it('names an anonymous struct after the header on the first resolve', ({ root, device }) => {
    // Built by a helper, so that the struct isn't named after a variable
    const anon = () => d.struct({ x: d.f32 });
    const cases: Record<string, (P: ReturnType<typeof anon>) => TgpuFn> = {
      result: (P) => tgpu.fn([d.f32], P)('(item: f32) -> Pair {return Pair(item);}'),
      explicit: (P) => tgpu.fn([], P)('()->Pair{return Pair(1);}').$uses({ Pair: P }),
      argument: (P) => tgpu.fn([P], P)('(p:Pair)->Pair{return Pair(p.x);}'),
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

    const make = tgpu.fn([d.f32], anon())('(item: f32) -> Pair {return Pair(item);}').$name('make');
    const main = tgpu
      .computeFn({ workgroupSize: [1] })('{_=make(1);}')
      .$uses({ make });
    root.createComputePipeline({ compute: main }).dispatchWorkgroups(1);
    const code = (device.mock.createShaderModule.mock.calls[0] as { code: string }[])[0]?.code;
    expect(code).toContain('struct Pair {');
    expect(code).toContain('fn make(item: f32) -> Pair {return Pair(item);}');
  });
});
