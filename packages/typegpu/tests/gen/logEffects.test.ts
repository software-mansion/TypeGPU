import { expect, vi } from 'vitest';
import { d, unstable_linker } from 'typegpu';
import { it } from 'typegpu-testing-utility';
import { generate, GenerationMemo, ResolutionCtxImpl } from '../../src/resolutionCtx.ts';
import { $internal, $resolve } from '../../src/shared/symbols.ts';
import { bindingUseProbe, logUseProbe } from '../../src/core/resolve/effects.ts';
import { LogGeneratorImpl, nullLogGenerator } from '../../src/tgsl/consoleLog/logGenerator.ts';
import type { LogGenerator } from '../../src/tgsl/consoleLog/types.ts';
import { moduleResources } from '../../src/tgsl/gen/moduleResources.ts';
import { isBox } from '../../src/tgsl/gen/value.ts';
import type { ResolutionCtx } from '../../src/types.ts';
import * as ir from '../../src/wgsir/index.ts';
import { assertValidModule, forEachChild } from '../../src/wgsir/meta.ts';
import { createFlattenState } from '../../src/wgsir/flatten/shared.ts';
import { wgslTarget } from '../../src/wgsir/flatten/wgsl.ts';

it('specializes a rootless helper for logging and replays its metadata and bindings on hits', ({
  root,
}) => {
  using _ = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const Payload = d.struct({ cells: d.arrayOf(d.vec3f, 2), n: d.u32 });
  const memo = new GenerationMemo();
  const logger = new LogGeneratorImpl(root);
  let visits = 0;
  const helper = {
    [$resolve](ctx: ResolutionCtx): ir.FnDecl {
      visits++;
      const call = ctx.generateLog(console.log, [
        ctx.valueOf('cell'),
        [ir.constructKind, ctx.resolveType(Payload), []],
        ctx.valueOf(1),
      ]);
      const body: ir.StmtNode[] = isBox(call) ? [] : [[ir.exprStmtKind, call]];
      return [ir.fnKind, ir.voidType, 'helper', [], [ir.blockKind, body], [], []];
    },
  };
  function run(logGenerator: LogGenerator) {
    const ctx = new ResolutionCtxImpl(memo);
    const module = generate(ctx, { logGenerator }, (roots) => {
      roots.add(ctx.resolve(helper) as ir.FnDecl);
    });
    const logs = ctx.rootEffects.get(logUseProbe);
    const { bindings } = moduleResources(ctx.rootEffects, undefined);
    const complete = { ...module, bindings };
    assertValidModule(complete);
    const seen = new Set<ir.Node>();
    function visit(node: ir.Node) {
      if (seen.has(node)) return;
      seen.add(node);
      expect([ir.rawDeclKind, ir.rawExprKind, ir.rawStmtKind]).not.toContain(ir.kindOf(node));
      forEachChild(node, visit);
    }
    complete.roots.forEach(visit);
    return {
      code: wgslTarget.flatten(complete, createFlattenState()).code,
      logs: logGenerator.resourcesFor(logs)?.logIdToMeta,
      buffers: ctx.rootEffects.get(bindingUseProbe).size,
    };
  }
  expect(run(nullLogGenerator)).toMatchObject({ logs: undefined, buffers: 0 });
  const first = run(logger);
  expect(first.buffers).toBe(2);
  expect(first.logs?.get(1)?.argTypes).toEqual(['cell', Payload, d.i32]);
  expect(first.code).toContain('atomicAdd(');
  expect(run(logger)).toEqual(first);
  expect(visits).toBe(2);
});

it('shares IDs during nested requests and projects logs from writer records alone', ({ root }) => {
  const linker = unstable_linker();
  const anchor = root.createUniform(d.u32);
  function logging(label: string, before?: () => void) {
    return {
      [$internal]: true,
      [$resolve](ctx: ResolutionCtx): ir.FnDecl {
        before?.();
        const call = ctx.generateLog(console.log, [ctx.valueOf(label)]);
        if (isBox(call)) throw new Error('Missing log writer');
        return [
          ir.fnKind,
          ir.voidType,
          label,
          [],
          [ir.blockKind, [[ir.exprStmtKind, call]]],
          [],
          [],
        ];
      },
    };
  }
  const inner = logging('inner');
  const outer = logging('outer', () => linker.describe([anchor, inner]));
  const result = linker.output(linker.describe([anchor, outer]).roots);
  expect([...result.logResources!.logIdToMeta.keys()]).toEqual([1, 2]);
  expect(linker.describe([anchor, inner]).fresh).toEqual([]);
  const writer = result.declarations.find((record) => record.code.includes('atomicAdd('));
  const subset = linker.output([writer!]).logResources;
  expect(subset?.dataBuffer).toBe(result.logResources?.dataBuffer);
  expect([...subset!.logIdToMeta.keys()]).toEqual([1]);
});
