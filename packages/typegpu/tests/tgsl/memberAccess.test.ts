import { describe, expect } from 'vitest';
import { it } from 'typegpu-testing-utility';
import { extractSnippetFromFn } from '../utils/parseResolved.ts';
import { tgpu, d } from 'typegpu';
import * as ir from '../../src/wgsir/index.ts';
import { describeValue } from '../../src/tgsl/gen/describe.ts';

/** The returned expression as WGSL (with name hints), its type node and its origin */
function expectSnippetOf(cb: () => unknown) {
  const { value, dataType, origin } = extractSnippetFromFn(cb);
  return expect([describeValue(value), dataType, origin]);
}

const vec3f = ir.nodeOf(d.vec3f);

describe('Member Access', () => {
  const Boid = d.struct({
    pos: d.vec3f,
  });

  it('should access member properties of literals', () => {
    expectSnippetOf(() => {
      'use gpu';
      return Boid().pos;
    }).toStrictEqual(['Boid().pos', vec3f, 'constant']);

    const swizzleSnippet = extractSnippetFromFn(() => {
      'use gpu';
      return Boid().pos.xyz;
    });
    expect(swizzleSnippet.dataType).toBe(vec3f);
    expect(swizzleSnippet.origin).toBe('constant');
  });

  it('should access member properties of externals', () => {
    const boid = Boid({ pos: d.vec3f(1, 2, 3) });

    expectSnippetOf(() => {
      'use gpu';
      return boid.pos;
    }).toStrictEqual(['vec3f(1, 2, 3)', vec3f, 'constant']);

    expectSnippetOf(() => {
      'use gpu';
      return boid.pos.zyx;
    }).toStrictEqual(['vec3f(3, 2, 1)', vec3f, 'constant']);
  });

  it('should access member properties of variables', () => {
    const boidVar = tgpu.privateVar(Boid);

    expectSnippetOf(() => {
      'use gpu';
      return boidVar.$.pos;
    }).toStrictEqual(['boidVar.pos', vec3f, 'private']);

    const swizzleSnippet = extractSnippetFromFn(() => {
      'use gpu';
      return boidVar.$.pos.xyz;
    });
    expect(swizzleSnippet.dataType).toBe(vec3f);
    expect(swizzleSnippet.origin).toBe('runtime');
  });

  it('derefs access to local variables with proper address space', () => {
    expectSnippetOf(() => {
      'use gpu';
      // Creating a new Boid instance
      const boid = Boid();
      // Taking a reference that is local to this function
      const boidRef = boid;
      return boidRef.pos;
    }).toStrictEqual(['(*boidRef).pos', vec3f, 'local-def']);
  });

  it('derefs access to storage with proper address space', ({ root }) => {
    const boidReadonly = root.createReadonly(Boid);
    const boidMutable = root.createMutable(Boid);

    expectSnippetOf(() => {
      'use gpu';
      // Taking a reference to a storage variable
      const boidRef = boidReadonly.$;
      return boidRef.pos;
    }).toStrictEqual(['(*boidRef).pos', vec3f, 'readonly']);

    expectSnippetOf(() => {
      'use gpu';
      // Taking a reference to a storage variable
      const boidRef = boidMutable.$;
      return boidRef.pos;
    }).toStrictEqual(['(*boidRef).pos', vec3f, 'mutable']);
  });
});
