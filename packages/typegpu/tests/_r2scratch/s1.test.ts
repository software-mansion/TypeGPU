import { appendFileSync } from 'node:fs';
const log = (...a: unknown[]) => appendFileSync('/private/tmp/claude-502/-Users-iwo--t3-worktrees-wigsill-0ec59958-6e7340dc08233f12/2b4871f3-15a8-4d5f-8a6a-3a7616202e17/scratchpad/out.txt', a.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join(' ') + '\n');
import { tgpu, d, type ResolvableObject } from 'typegpu';
import { it } from 'typegpu-testing-utility';

it('s1', ({ root }) => {
  const u = tgpu['~unstable'];
  for (const mode of ['layouts', 'direct']) {
    const names = u.namespace();
    const A = tgpu.bindGroupLayout({ a: { uniform: d.u32 } });
    const B = tgpu.bindGroupLayout({ b: { uniform: d.u32 } });
    const ua = root.createUniform(d.u32);
    const ub = root.createUniform(d.u32);
    const readA = mode === 'layouts' ? () => { 'use gpu'; return A.$.a; } : () => { 'use gpu'; return ua.$; };
    let prefix = '';
    const nest = tgpu.comptime(() => { prefix = tgpu.resolve([readA], { names }); });
    const entry = mode === 'layouts' ? tgpu.computeFn({ workgroupSize: [1] })(() => {
      'use gpu';
      const y = B.$.b + 1; const z = readA(); nest(); const t = z + y;
    }) : tgpu.computeFn({ workgroupSize: [1] })(() => {
      'use gpu';
      const y = ub.$ + 1; const z = readA(); nest(); const t = z + y;
    });
    const r = tgpu.resolveWithContext([entry], { names });
    log(mode, JSON.stringify(prefix), '\n' + r.code, r.usedBindGroupLayouts.map((l) => Object.keys(l.entries)), r.catchall && Object.keys(r.catchall[1].layout.entries));
  }
  const namespace = u.namespace();
  const getGeneratedName = tgpu.comptime((resource: ResolvableObject) => {
    const { code, declarations } = tgpu.resolveWithContext({ template: `resource`, externals: { resource }, names: namespace });
    if (declarations.length > 0) throw new Error(`nope`);
    return code;
  });
  const comment = tgpu.comptime((msg: string) => u.rawCodeSnippet(`// ${msg}`, d.Void));
  const FLAG = tgpu.const(d.bool, false).$name('flag');
  function foo() {
    'use gpu';
    const flag = true;
    const a = FLAG.$ && flag;
    comment(getGeneratedName(FLAG)).$;
  }
  log(tgpu.resolve([foo], { names: namespace }));
});
