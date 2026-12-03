import { describe, expect, it } from 'vitest';
import { d } from 'typegpu';
import * as wgsir from '../src/wgsir/index.ts';
// `abstruct` isn't exported, so it's imported from source. That loads a second copy of
// `shared/meta.ts` when testing built packages, which takes over auto-naming, so this test lives
// in a separate file to keep struct names intact in `wgsir.test.ts`.
import { abstruct } from '../src/data/struct.ts';

describe('abstruct IR nodes', () => {
  it('wraps abstructs in an intrinsic type node', () => {
    const FrexpResult = abstruct('__frexp_result_f32', { fract: d.f32, exp: d.i32 });
    const frexpNode = wgsir.nodeOf(FrexpResult);
    expect(frexpNode).toStrictEqual([
      wgsir.intrinsicTypeKind,
      [
        wgsir.structKind,
        '__frexp_result_f32',
        [
          ['fract', wgsir.f32, []],
          ['exp', wgsir.i32, []],
        ],
      ],
    ]);
    // Cached, and referenced directly from other schemas
    expect(wgsir.nodeOf(FrexpResult)).toBe(frexpNode);
    expect((wgsir.nodeOf(d.ptrFn(FrexpResult)) as wgsir.PtrTypeNode)[2]).toBe(frexpNode);
  });
});
