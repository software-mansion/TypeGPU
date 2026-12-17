/**
 * Exactly-once installation of TypeGPU declarations in the final builder strings, across the
 * orders in which Three.js may inspect and build `toTSL` nodes.
 */
import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import WGSLNodeBuilder from 'three/src/renderers/webgpu/nodes/WGSLNodeBuilder.js';
// @ts-expect-error -- @types/three does not declare the WebGL fallback node builder.
import GLSLNodeBuilder from 'three/src/renderers/webgl-fallback/nodes/GLSLNodeBuilder.js';
import { describe, expect, it } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { fromTSL, toTSL } from '@typegpu/three';

type Backend = 'wgsl' | 'glsl';

class FloatNode extends THREE.Node {
  generateCount = 0;
  readonly #value: string;

  constructor(value = '1.0') {
    super('float');
    this.#value = value;
  }

  getNodeType() {
    return 'float';
  }

  generate() {
    this.generateCount += 1;
    return this.#value;
  }
}

function makeBuilder(backend: Backend, stage: 'vertex' | 'fragment' = 'fragment') {
  const renderer = {
    backend: backend === 'wgsl' ? { isWebGPUBackend: true } : { isWebGLBackend: true },
    hasFeature: () => false,
  } as unknown as THREE.Renderer;
  const builder =
    backend === 'wgsl'
      ? Object.assign(new WGSLNodeBuilder(), { renderer })
      : (new GLSLNodeBuilder(undefined, renderer) as THREE.NodeBuilder);
  builder.setShaderStage(stage);
  builder.setBuildStage('generate');
  return builder as THREE.NodeBuilder;
}

const codes = (builder: THREE.NodeBuilder, stage: 'vertex' | 'fragment' = 'fragment') =>
  builder.getCodes(stage);
const flow = (builder: THREE.NodeBuilder) =>
  (builder as unknown as { flow: { code: string } }).flow.code;

/** How many times `name` is declared (a struct or a function) */
function declared(code: string, name: string): number {
  return (
    code.match(new RegExp(`^(?:struct ${name}\\b|fn ${name}\\(|\\w+ ${name}\\()`, 'gm'))?.length ??
    0
  );
}

/** Where `name` is declared, for checking that GLSL declares before use */
function declIndex(code: string, name: string): number {
  return code.search(new RegExp(`^(?:struct ${name}\\b|fn ${name}\\(|\\w+ ${name}\\()`, 'm'));
}

function expectNestedBridge(builder: THREE.NodeBuilder, backend: Backend) {
  const code = codes(builder);
  // Only H directly references the bridge. Three must still install and populate it first.
  const bridge = /return S\((\w+)\);/.exec(code)?.[1];
  expect(bridge).toBeDefined();
  const declaration = backend === 'wgsl' ? `var<private> ${bridge}: f32;` : `float ${bridge};`;
  expect(code.slice(0, declIndex(code, 'H'))).toContain(declaration);
  const assignment = `${bridge} = 7.0;`;
  expect(flow(builder)).toContain(assignment);
  expect(flow(builder).indexOf(assignment)).toBeLessThan(flow(builder).indexOf('= H();'));
}

/** A and B share H → S, and H reads one TSL value through a bridge variable */
function sharedFixture() {
  const x = fromTSL(TSL.nodeObject(new FloatNode('7.0')), d.f32);
  const S = d.struct({ v: d.f32 }).$name('S');
  const H = tgpu
    .fn(
      [],
      S,
    )(() => {
      'use gpu';
      return S({ v: x.$ });
    })
    .$name('H');
  const A = tgpu
    .fn(
      [],
      d.f32,
    )(() => {
      'use gpu';
      return H().v + 1;
    })
    .$name('A');
  const B = tgpu
    .fn(
      [],
      d.f32,
    )(() => {
      'use gpu';
      return H().v + 2;
    })
    .$name('B');
  return { x, S, H, A, B, nodeA: toTSL(A), nodeB: toTSL(B), nodeH: toTSL(H) };
}

describe.each(['wgsl', 'glsl'] as const)('installation (%s)', (backend) => {
  it('inspecting A only, then building B, installs S, H and B, but not A', () => {
    const f = sharedFixture();
    const builder = makeBuilder(backend);

    f.nodeA.getNodeType(builder);
    expect(f.nodeB.build(builder)).toBe('B()');

    const code = codes(builder);
    expect(declared(code, 'S')).toBe(1);
    expect(declared(code, 'H')).toBe(1);
    expect(declared(code, 'B')).toBe(1);
    expect(declared(code, 'A')).toBe(0);
    expect(declIndex(code, 'S')).toBeLessThan(declIndex(code, 'H'));
    expect(declIndex(code, 'H')).toBeLessThan(declIndex(code, 'B'));
    // B's call reads the bridge variable H reads, so it has to be assigned before it
    expect(flow(builder)).toMatch(/= 7\.0;/);
  });

  it('exposing H directly afterwards installs nothing new, then A adds only A', () => {
    const f = sharedFixture();
    const builder = makeBuilder(backend);

    f.nodeA.getNodeType(builder);
    f.nodeB.build(builder);
    const before = codes(builder);

    expect(f.nodeH.build(builder)).toBe('H()');
    expect(codes(builder)).toBe(before);

    expect(f.nodeA.build(builder)).toBe('A()');
    const code = codes(builder);
    expect(code.startsWith(before)).toBe(true);
    for (const name of ['S', 'H', 'A', 'B']) {
      expect(declared(code, name), name).toBe(1);
    }
  });

  it('gives the same declarations in the reverse order', () => {
    const f = sharedFixture();
    const builder = makeBuilder(backend);

    f.nodeB.getNodeType(builder);
    f.nodeA.build(builder);
    f.nodeH.build(builder);
    f.nodeB.build(builder);

    const code = codes(builder);
    for (const name of ['S', 'H', 'A', 'B']) {
      expect(declared(code, name), name).toBe(1);
    }
    expect(declIndex(code, 'A')).toBeLessThan(declIndex(code, 'B'));
  });

  it('builds the same function twice, through one node and through two', () => {
    const f = sharedFixture();
    const builder = makeBuilder(backend);

    f.nodeB.build(builder);
    f.nodeB.build(builder);
    toTSL(f.B).build(builder);

    const code = codes(builder);
    expect(declared(code, 'B')).toBe(1);
    expect(declared(code, 'H')).toBe(1);
  });

  it('installs everything again in a second shader stage', () => {
    const f = sharedFixture();
    const builder = makeBuilder(backend);

    f.nodeB.build(builder);
    builder.setShaderStage('vertex');
    f.nodeA.build(builder);

    const fragment = codes(builder, 'fragment');
    const vertex = codes(builder, 'vertex');
    expect(declared(fragment, 'A')).toBe(0);
    expect(declared(vertex, 'B')).toBe(0);
    for (const code of [fragment, vertex]) {
      expect(declared(code, 'S')).toBe(1);
      expect(declared(code, 'H')).toBe(1);
    }
  });

  it('installs everything again for a second builder', () => {
    const f = sharedFixture();
    const first = makeBuilder(backend);
    const second = makeBuilder(backend);

    f.nodeB.build(first);
    f.nodeB.build(second);
    expect(codes(second)).toBe(codes(first));
  });

  it('assigns the bridge variable of a cached helper before every caller (no dependency leak)', () => {
    const f = sharedFixture();
    const builder = makeBuilder(backend);

    f.nodeB.build(builder);
    f.nodeA.build(builder);

    // One assignment before the call of B, another one before the call of A
    expect(flow(builder).match(/= 7\.0;/g)).toHaveLength(2);
  });

  it('assigns the bridge variable of a helper first reached while only inspecting another node', () => {
    const f = sharedFixture();
    const builder = makeBuilder(backend);

    f.nodeA.getNodeType(builder);
    f.nodeB.build(builder);

    expect(flow(builder).match(/= 7\.0;/g)).toHaveLength(1);
  });

  it('declares a nested toTSL function before the function that reads it', () => {
    const f = sharedFixture();
    const innerAccessor = fromTSL(f.nodeH, d.f32);
    // Reads H itself, and the result of the toTSL node of H
    const outer = tgpu
      .fn(
        [],
        d.f32,
      )(() => {
        'use gpu';
        return innerAccessor.$ + H2().v;
      })
      .$name('outer');
    const H2 = f.H;
    const builder = makeBuilder(backend);

    expect(toTSL(outer).build(builder)).toBe('outer()');

    const code = codes(builder);
    for (const name of ['S', 'H', 'outer']) {
      expect(declared(code, name), name).toBe(1);
    }
    expect(declIndex(code, 'H')).toBeLessThan(declIndex(code, 'outer'));
    expectNestedBridge(builder, backend);
  });

  it('nests a toTSL node whose function the outer one reached first', () => {
    const f = sharedFixture();
    const innerAccessor = fromTSL(f.nodeH, d.f32);
    const outer = tgpu
      .fn(
        [],
        d.f32,
      )(() => {
        'use gpu';
        const first = f.H().v;
        return first + innerAccessor.$;
      })
      .$name('outer');
    const builder = makeBuilder(backend);

    expect(() => toTSL(outer).build(builder)).not.toThrow();
    const code = codes(builder);
    for (const name of ['S', 'H', 'outer']) {
      expect(declared(code, name), name).toBe(1);
    }
    expect(declIndex(code, 'H')).toBeLessThan(declIndex(code, 'outer'));
    expectNestedBridge(builder, backend);
  });

  it('leaves nothing of a nested describe that failed and was caught', () => {
    const fail = tgpu.comptime(() => {
      throw new Error('inner failure');
    });
    const f = sharedFixture();

    class CatchingNode extends THREE.Node {
      getNodeType() {
        return 'float';
      }

      generate(builder: THREE.NodeBuilder) {
        const throwingInner = toTSL(
          tgpu
            .fn(
              [],
              d.f32,
            )(() => {
              'use gpu';
              fail();
              return f.H().v;
            })
            .$name('broken'),
        );
        expect(() => throwingInner.getNodeType(builder)).toThrow('inner failure');
        return '2.0';
      }
    }

    const catching = fromTSL(TSL.nodeObject(new CatchingNode()), d.f32);
    const outer = tgpu
      .fn(
        [],
        d.f32,
      )(() => {
        'use gpu';
        return catching.$ + f.H().v;
      })
      .$name('outer');
    const builder = makeBuilder(backend);

    toTSL(outer).build(builder);
    const code = codes(builder);
    expect(declared(code, 'broken')).toBe(0);
    expect(declared(code, 'outer')).toBe(1);
    expect(declared(code, 'H')).toBe(1);
  });

  it('calls a void function as a statement', () => {
    const x = fromTSL(TSL.nodeObject(new FloatNode()), d.f32);
    const sink = tgpu.privateVar(d.f32).$name('sink');
    const V = tgpu
      .fn([])(() => {
        'use gpu';
        sink.$ = x.$;
      })
      .$name('V');
    const builder = makeBuilder(backend);

    const node = toTSL(V);
    expect(node.getNodeType(builder)).toBe('void');
    // Like Three's own void expressions, the call is a statement in the flow, not a value
    expect(node.build(builder, 'void')).toBe('');
    expect(declared(codes(builder), 'V')).toBe(1);
    expect(flow(builder)).toMatch(/^\s*\w+ = 1\.0;\n\s*V\(\);\n$/);
  });

  it('calls a void function placed on a TSL stack', () => {
    const x = fromTSL(TSL.nodeObject(new FloatNode()), d.f32);
    const sink = tgpu.privateVar(d.f32).$name('sink');
    const V = tgpu
      .fn([])(() => {
        'use gpu';
        sink.$ = x.$;
      })
      .$name('V');
    const R = tgpu
      .fn(
        [],
        d.f32,
      )(() => {
        'use gpu';
        return sink.$;
      })
      .$name('R');
    const builder = makeBuilder(backend);

    // What `Fn(() => { toTSL(V).toStack(); return toTSL(R); })` builds
    const stack = new THREE.StackNode();
    // @ts-expect-error -- @types/three does not declare addToStack
    stack.addToStack(toTSL(V));
    stack.outputNode = toTSL(R);
    const result = stack.build(builder, 'float');

    // V() writes `sink`, so it has to be called, and before R() reads it
    expect(flow(builder)).toMatch(/^\s*\w+ = 1\.0;\n\s*V\(\);\n$/);
    expect(result).toBe('R()');
    expect(declared(codes(builder), 'V')).toBe(1);
    expect(declared(codes(builder), 'R')).toBe(1);
    expect(codes(builder).match(/^(?:var<private> sink:|\w+ sink;)/gm)).toHaveLength(1);
  });

  it('produces these builder strings', () => {
    const f = sharedFixture();
    const builder = makeBuilder(backend);

    f.nodeA.getNodeType(builder);
    const calls = [f.nodeB.build(builder), f.nodeH.build(builder), f.nodeA.build(builder)];
    expect({ calls, codes: codes(builder), flow: flow(builder) }).toMatchSnapshot();
  });

  it('installs once when Three builds the node inside a sub-build', () => {
    const f = sharedFixture();
    const builder = makeBuilder(backend);

    // What `Fn` sub-builds do to the nodes in their chain during setup
    (builder.getDataFromNode(f.nodeB, 'any' as 'vertex') as { subBuilds?: Set<string> }).subBuilds =
      new Set(['velocity']);
    f.nodeB.build(builder);
    TSL.subBuild(f.nodeB, 'velocity').build(builder);

    const code = codes(builder);
    expect(declared(code, 'B')).toBe(1);
    expect(declared(code, 'H')).toBe(1);
  });
});

describe.each(['wgsl', 'glsl'] as const)('names next to Three (%s)', (backend) => {
  // Three declares its own module-scope names in the same shader (`main`, and in WGSL `output`,
  // `object`, `render`, `varyings` and their structs; in GLSL `fragColor`, `positionLocal`, ...).
  // A function or variable called like one of them would redeclare it, and the shader wouldn't
  // compile: 'redeclaration of object/output' (WGSL), "'fragColor' : redefinition" (GLSL). The
  // stage's linker is told the names (`reservedNames`).
  it("doesn't give TypeGPU declarations the names Three declares", () => {
    const output = tgpu.privateVar(d.f32).$name('output');
    const main = tgpu
      .fn(
        [],
        d.f32,
      )(() => {
        'use gpu';
        output.$ = 1;
        return output.$;
      })
      .$name('main');
    const builder = makeBuilder(backend);

    toTSL(main).build(builder);

    const code = codes(builder);
    expect(declared(code, 'main')).toBe(0);
    expect(code).not.toMatch(/^(?:var<private> output:|float output;)/m);
  });
});

describe('installation (glsl helpers)', () => {
  it('declares a GLSL helper shared by two functions once', () => {
    const x = fromTSL(TSL.nodeObject(new FloatNode()), d.f32);
    const A = tgpu
      .fn(
        [],
        d.f32,
      )(() => {
        'use gpu';
        return x.$ % 2;
      })
      .$name('A');
    const B = tgpu
      .fn(
        [],
        d.f32,
      )(() => {
        'use gpu';
        return x.$ % 3;
      })
      .$name('B');
    const builder = makeBuilder('glsl');

    toTSL(A).build(builder);
    toTSL(B).build(builder);

    const code = codes(builder);
    // GLSL lowers `%` on floats to a helper function
    expect(code.match(/^float remainder\w*\(/gm)).toHaveLength(1);
    expect(declared(code, 'A')).toBe(1);
    expect(declared(code, 'B')).toBe(1);
  });
});
