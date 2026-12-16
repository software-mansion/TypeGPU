import { describe, expect, it } from 'vitest';
import { d, tgpu } from 'typegpu';
import { createFlattenState, wgslTarget, wgsir } from 'typegpu/~internal';

describe('tgpu.resolveToIR', () => {
  it('returns the resolved items as roots', () => {
    const Boid = d.struct({ pos: d.vec3f });
    const getPos = tgpu.fn([Boid], d.f32)((boid) => boid.pos.x);

    const module = tgpu['~unstable'].resolveToIR([getPos]);

    expect(module.roots).toHaveLength(1);
    const [fn] = module.roots as [wgsir.FnDecl];
    expect(fn[0]).toBe(wgsir.fnKind);
    expect(fn[2]).toBe('getPos');
    // The struct is referenced by the parameter, not listed as a root
    expect(fn[3][0]?.[1]).toBe(wgsir.nodeOf(Boid));
    expect(module.enables).toStrictEqual([]);
    expect(module.template).toBeUndefined();
  });

  it('flattens to the same code as tgpu.resolve', () => {
    const counter = tgpu.privateVar(d.u32);
    const increment = tgpu.fn([])(() => {
      counter.$ += 1;
    });

    const module = tgpu['~unstable'].resolveToIR([increment]);
    const { code } = wgslTarget.flatten(module, createFlattenState('strict'));

    expect(code).toBe(tgpu.resolve([increment]));
  });

  it('puts the template into the module', () => {
    const Gradient = d.struct({ start: d.vec3f, end: d.vec3f });

    const module = tgpu['~unstable'].resolveToIR({
      template: 'fn foo(g: Gradient) {}',
      externals: { Gradient },
    });

    expect(module.roots).toStrictEqual([]);
    expect(module.template).toStrictEqual(['fn foo(g: ', wgsir.nodeOf(Gradient), ') {}']);
  });

  it('resolves bind group layouts to their entries', () => {
    const layout = tgpu.bindGroupLayout({ value: { uniform: d.f32 } });

    const module = tgpu['~unstable'].resolveToIR([layout]);

    expect(module.roots).toHaveLength(1);
    const [variable] = module.roots as [wgsir.GlobalVarDecl];
    expect(variable[0]).toBe(wgsir.globalVarKind);
    // The group index depends on the module, not on the (cacheable) variable
    expect(variable[6]).toStrictEqual([
      [wgsir.groupKind, -1],
      [wgsir.bindingKind, 0],
    ]);
    expect(module.bindings?.get(variable[6]?.[0] as wgsir.GroupAttributeNode)).toBe(0);
  });
});
