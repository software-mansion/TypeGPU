import { describe, expect, it } from 'vitest';
import * as ir from '../../src/wgsir/index.ts';
import { parseWgsl } from '../../src/wgsir/parse.ts';
import { createFlattenState } from '../../src/wgsir/flatten/shared.ts';
import { wgslTarget } from '../../src/wgsir/flatten/wgsl.ts';
import {
  lowerEntryIo,
  pairTextureSamplers,
  removePointers,
  Rewriter,
} from '../../src/wgsir/passes/index.ts';

const print = (m: ir.Module) => wgslTarget.flatten(m, createFlattenState()).code;

function fnNamed(module: ir.Module, name: string): ir.FnDecl {
  const found = module.roots.find((root) => root[0] === ir.fnKind && root[2] === name);
  if (!found) throw new Error(`No function '${name}'`);
  return found as ir.FnDecl;
}

describe('Rewriter', () => {
  it('returns the module itself when nothing changes', () => {
    const module = parseWgsl('fn f() -> f32 { return 1.0; }');
    const rewriter = new Rewriter({});
    expect(rewriter.module(module)).toBe(module);
    expect(rewriter.declarations().size).toBe(0);
  });

  it('rewrites a shared declaration once, and reports the copy', () => {
    const module = parseWgsl(`
      fn helper() -> f32 { return 2.0; }
      fn a() -> f32 { return helper(); }
      fn b() -> f32 { return helper(); }
    `);
    const rewriter = new Rewriter({
      post: (node, mapped) =>
        node[0] === ir.literalKind && node[2] === 2 ? [ir.literalKind, node[1], 3] : mapped,
    });
    const rewritten = rewriter.module(module);
    const helper = fnNamed(rewritten, 'helper');
    const calls: ir.Node[] = [];
    for (const name of ['a', 'b']) {
      const ret = fnNamed(rewritten, name)[4][1][0] as ir.ReturnNode;
      calls.push((ret[1] as ir.CallNode)[2]);
    }
    expect(calls).toEqual([helper, helper]);
    expect(calls[0]).toBe(calls[1]);
    expect(rewriter.declarations().get(fnNamed(module, 'helper'))).toBe(helper);
  });
});

describe('lowerEntryIo', () => {
  const src = `
    struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
    @vertex fn vs(@builtin(vertex_index) vi: u32) -> VOut {
      if (vi > 3) { return VOut(vec4f(0), vec2f(1)); }
      return VOut(vec4f(f32(vi)), vec2f(0.5));
    }
    struct FIn { @location(0) uv: vec2f }
    @fragment fn fs(input: FIn) -> @location(0) vec4f {
      return vec4f(input.uv, 0, 1);
    }
  `;

  it('turns inputs and outputs into module variables, a varying shared by both stages', () => {
    const lowered = lowerEntryIo(parseWgsl(src), {
      builtin: (name) => [ir.externalValueKind, ir.u32, `builtin_${name}`],
    });
    expect(print(lowered.module)).toMatchInlineSnapshot(`
      "struct FIn {
        @location(0) uv: vec2f,
      }

      struct VOut {
        @builtin(position) pos: vec4f,
        @location(0) uv: vec2f,
      }

      @location(0) var<private> uv: vec2f;

      @location(0) var<private> item: vec4f;

      @fragment fn fs() {
        let input = FIn(uv);
        item = vec4f(input.uv, 0, 1);
      }

      @vertex fn vs() {
        if (builtin_vertex_index > 3) {
          builtin_position = vec4f(0);
          uv = vec2f(1);
          return;
        }
        builtin_position = vec4f(f32(builtin_vertex_index));
        uv = vec2f(0.5);
      }
      "
    `);
    expect([...lowered.entries.values()]).toEqual(['vertex', 'fragment']);
    const varyings = [...lowered.variables.values()].filter(
      (v) => v.output === 'vertex' && v.input === 'fragment',
    );
    expect(varyings).toHaveLength(1);
    expect(lowered.copies.size).toBe(2);
  });

  it('leaves a module without entry functions as it is', () => {
    const module = parseWgsl('fn f() -> f32 { return 1.0; }');
    expect(lowerEntryIo(module).module).toBe(module);
  });
});

describe('pairTextureSamplers', () => {
  const src = `
    @group(0) @binding(0) var tex: texture_2d<f32>;
    @group(0) @binding(1) var linear: sampler;
    @group(0) @binding(2) var nearest: sampler;
    fn a() -> vec4f { return textureSample(tex, linear, vec2f(0.5)); }
    fn b() -> vec4f { return textureSample(tex, nearest, vec2f(0.5)); }
    fn c(t: texture_2d<f32>, s: sampler) -> vec4f { return textureSample(t, s, vec2f(0.5)); }
  `;
  const only = (names: string[]) => {
    const module = parseWgsl(src);
    return {
      ...module,
      roots: module.roots.filter((r) => r[0] !== ir.fnKind || names.includes(r[2] as string)),
    };
  };

  it('drops the sampler argument and pairs it with the texture', () => {
    const module = only(['a']);
    const paired = pairTextureSamplers(module);
    expect(print(paired.module)).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var tex: texture_2d<f32>;

      fn a() -> vec4f {
        return textureSample(tex, vec2f(0.5));
      }
      "
    `);
    const [[texture, sampler]] = [...paired.pairs] as [[ir.GlobalVarDecl, ir.GlobalVarDecl]];
    expect([texture[2], sampler[2]]).toEqual(['tex', 'linear']);
    expect(paired.copies.has(fnNamed(module, 'a'))).toBe(true);
  });

  it('throws for a texture sampled with two samplers, also across calls', () => {
    expect(() => pairTextureSamplers(only(['a', 'b']))).toThrowErrorMatchingInlineSnapshot(
      `[Error: The texture 'tex' is sampled with multiple samplers ('linear' and 'nearest'), which this target doesn't support]`,
    );
    const module = parseWgsl(src);
    const first = pairTextureSamplers({
      ...module,
      roots: module.roots.filter((r) => r[0] !== ir.fnKind || r[2] === 'a'),
    });
    expect(() =>
      pairTextureSamplers(
        { ...module, roots: module.roots.filter((r) => r[0] !== ir.fnKind || r[2] === 'b') },
        first.pairs,
      ),
    ).toThrow(/multiple samplers/);
  });

  it('throws for a texture or sampler passed as a parameter', () => {
    expect(() => pairTextureSamplers(only(['c']))).toThrowErrorMatchingInlineSnapshot(
      `[Error: 'textureSample' has to be called with a texture and a sampler declared at module scope, not passed as function arguments]`,
    );
  });
});

describe('removePointers', () => {
  it('passes pointer parameters by reference and aliases pointer locals', () => {
    const module = parseWgsl(`
      struct Boid { pos: vec3f }
      var<private> boids: array<Boid, 4>;
      fn idx() -> i32 { return 1; }
      fn modify(p: ptr<function, vec3f>) { (*p).x = 1; }
      fn f(i: i32) {
        let boid = &boids[idx() + i];
        (*boid).pos.y = 2;
        var q = vec3f();
        modify(&q);
        let stable = &boids[i];
        (*stable).pos.z = 3;
      }
    `);
    const removed = removePointers(module);
    expect(print(removed.module)).toMatchInlineSnapshot(`
      "struct Boid {
        pos: vec3f,
      }

      var<private> boids: array<Boid, 4>;

      fn idx() -> i32 {
        return 1;
      }

      fn modify(p: vec3f) {
        p.x = 1;
      }

      fn f(i: i32) {
        let idx_1 = idx() + i;
        boids[idx_1].pos.y = 2;
        var q = vec3f();
        modify(q);
        boids[i].pos.z = 3;
      }
      "
    `);
    expect([...removed.byReference].map((param) => param[2])).toEqual(['p']);
  });
});
