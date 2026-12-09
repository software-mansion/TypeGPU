import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import WGSLNodeBuilder from 'three/src/renderers/webgpu/nodes/WGSLNodeBuilder.js';
// @ts-expect-error -- @types/three does not declare the WebGL fallback node builder.
import GLSLNodeBuilder from 'three/src/renderers/webgl-fallback/nodes/GLSLNodeBuilder.js';
import { describe, expect, it, vi } from 'vitest';
import { tgpu, d, std } from 'typegpu';
import { fromTSL, positionLocal, toTSL } from '@typegpu/three';
import { CAPTURE, captureSnippets } from 'typegpu-testing-utility';

class ObservableFloatNode extends THREE.Node {
  analyzeCount = 0;
  generateCount = 0;

  getNodeType() {
    return 'float';
  }

  analyze() {
    this.analyzeCount += 1;
  }

  generate() {
    this.generateCount += 1;
    return '1.0';
  }
}

class THREEWebGPUBackendMock {
  isWebGPUBackend = true;
}

class THREEWebGLBackendMock {
  isWebGLBackend = true;
}

class THREERendererMock {
  backend: THREEWebGPUBackendMock | THREEWebGLBackendMock = new THREEWebGPUBackendMock();
  // The defaults of `Renderer.debug`, which node builders read when declaring names
  debug = { checkShaderErrors: true, diagnostics: { keywords: false } };

  hasFeature() {
    return false;
  }
}

function observableAccessor() {
  const node = new ObservableFloatNode();
  return {
    node,
    accessor: fromTSL(TSL.nodeObject(node), d.f32),
  };
}

function builderFor(stage: 'analyze' | 'generate') {
  const builder = new WGSLNodeBuilder();
  builder.renderer = new THREERendererMock() as unknown as THREE.Renderer;
  builder.setShaderStage('fragment');
  builder.setBuildStage(stage);
  return builder;
}

function webglBuilderFor(stage: 'analyze' | 'generate') {
  const renderer = new THREERendererMock();
  renderer.backend = new THREEWebGLBackendMock();

  const builder = new GLSLNodeBuilder(undefined, renderer as unknown as THREE.Renderer);
  builder.setShaderStage('fragment');
  builder.setBuildStage(stage);
  return builder;
}

function fragmentUniforms(builder: WGSLNodeBuilder) {
  return (
    builder as unknown as {
      uniforms: { fragment: { type: string }[] };
    }
  ).uniforms.fragment;
}

describe('TypeGPU node generation context', () => {
  it.each(['analyze', 'generate'] as const)(
    'restores the outer context after nested %s traversal',
    (stage) => {
      const before = observableAccessor();
      const inner = observableAccessor();
      const after = observableAccessor();

      const innerNode = toTSL(() => {
        'use gpu';
        return inner.accessor.$;
      });
      const innerNodeAccessor = fromTSL(innerNode, d.f32);

      const outerNode = toTSL(() => {
        'use gpu';
        return before.accessor.$ + innerNodeAccessor.$ + after.accessor.$;
      });

      expect(() => outerNode.build(builderFor(stage))).not.toThrow();

      if (stage === 'analyze') {
        expect(before.node.analyzeCount).toBe(1);
        expect(inner.node.analyzeCount).toBe(1);
        expect(after.node.analyzeCount).toBe(1);
      } else {
        expect(before.node.generateCount).toBe(1);
        expect(inner.node.generateCount).toBe(1);
        expect(after.node.generateCount).toBe(1);
      }
    },
  );

  it('restores the outer context when nested generation throws and is caught', () => {
    const before = observableAccessor();
    const after = observableAccessor();
    const fail = tgpu.comptime(() => {
      throw new Error('inner failure');
    });

    class CatchingNode extends THREE.Node {
      getNodeType() {
        return 'float';
      }

      generate(builder: THREE.NodeBuilder) {
        const throwingInner = toTSL(() => {
          'use gpu';
          fail();
          return d.f32(0);
        });

        expect(() => throwingInner.getNodeType(builder)).toThrow('inner failure');
        return '2.0';
      }
    }

    const catchingAccessor = fromTSL(TSL.nodeObject(new CatchingNode()), d.f32);
    const outerNode = toTSL(() => {
      'use gpu';
      return before.accessor.$ + catchingAccessor.$ + after.accessor.$;
    });

    expect(() => outerNode.build(builderFor('generate'))).not.toThrow();
    expect(before.node.generateCount).toBe(1);
    expect(after.node.generateCount).toBe(1);
  });
});

describe('TypeGPU node type', () => {
  // Three.js asks for the type of a node at various points, e.g. NodeBuilder.flowNode() does it
  // before setting up the flow that the node generates into, and newer versions of GLSLNodeBuilder
  // do it after resetting both the build stage and the shader stage to null.
  it.each(['setup', 'analyze', 'generate', null] as const)(
    'is inferred without building TSL nodes during the %s build stage',
    (stage) => {
      const observable = observableAccessor();
      const shared = fromTSL(TSL.workgroupArray('float', 1), d.arrayOf(d.f32, 1));
      const positions = fromTSL(TSL.instancedArray(1, 'vec3'), d.arrayOf(d.vec3f, 1));

      const node = toTSL(() => {
        'use gpu';
        positions.$[0]!.x = shared.$[0]!;
        const value = observable.accessor.$;
        return d.vec2f(value, positions.$[0]!.yz.x);
      });

      const builder = builderFor('generate');
      // @ts-expect-error Three.js renamed this stage from 'construct' to 'setup', but its types lag behind.
      builder.setBuildStage(stage);
      // @ts-expect-error -- @types/three does not allow resetting the shader stage, which Three.js does
      builder.setShaderStage(stage === null ? null : 'compute');

      expect(node.getNodeType(builder)).toBe('vec2');
      expect(observable.node.analyzeCount).toBe(0);
      expect(observable.node.generateCount).toBe(0);
      // @ts-expect-error -- @types/three does not declare the flow
      expect(builder.flow.code).toBe('');
    },
  );
});

describe('fromTSL type comparison', () => {
  it('validates only during the generate stage', () => {
    const getNodeTypeStages: (string | null)[] = [];

    class StageAwareNode extends THREE.Node {
      getNodeType(builder: THREE.NodeBuilder): string {
        getNodeTypeStages.push(builder.getBuildStage());
        return 'float';
      }

      generate(_builder: THREE.NodeBuilder, _output: string | null | undefined): string {
        return '1.0';
      }
    }

    const accessor = fromTSL(TSL.nodeObject(new StageAwareNode()), d.f32);
    const node = toTSL(() => {
      'use gpu';
      return d.f32(accessor.$);
    });
    const builder = builderFor('generate');

    // @ts-expect-error Three.js renamed this stage from 'construct' to 'setup', but its types lag behind.
    builder.setBuildStage('setup');
    node.build(builder);
    builder.setBuildStage('analyze');
    node.build(builder);
    expect(getNodeTypeStages).toEqual([]);

    builder.setBuildStage('generate');
    node.build(builder);
    // Three.js also asks for the type of nodes it generates, so we only check the stage
    expect(getNodeTypeStages).not.toHaveLength(0);
    expect(getNodeTypeStages.every((stage) => stage === 'generate')).toBe(true);
  });

  it('uses the actual generation builder for context-dependent nodes', () => {
    using warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    class ContextDependentNode extends THREE.Node {
      getNodeType(builder: THREE.NodeBuilder): string {
        if (!builder.renderer) {
          throw new Error('Missing compilation context');
        }
        return 'vec3';
      }

      generate(): string {
        return 'vec3( 0.0 )';
      }
    }

    const accessor = fromTSL(TSL.nodeObject(new ContextDependentNode()), d.vec3f);
    const node = toTSL(() => {
      'use gpu';
      return d.vec3f(accessor.$);
    });

    expect(() => node.build(builderFor('generate'))).not.toThrow();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('warns once during generation when the resolved node type does not match', () => {
    using warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const accessor = fromTSL(TSL.nodeObject(new ObservableFloatNode()), d.vec3f);
    expect(warnSpy).not.toHaveBeenCalled();

    const node = toTSL(() => {
      'use gpu';
      return accessor.$.x + accessor.$.y;
    });
    node.build(builderFor('generate'));

    expect(warnSpy).toHaveBeenCalledOnce();
    expect(warnSpy).toHaveBeenCalledWith(
      "Suspected type mismatch between TSL type 'f32' (originally 'float') and TypeGPU type 'vec3<f32>'.",
    );
  });
});

describe('TSL texture access', () => {
  it('loads from a Three.js DataTexture through a TypeGPU texture handle', () => {
    const texture = new THREE.DataTexture(new Uint8Array([255, 128, 0, 255]), 1, 1);
    const textureAccess = fromTSL(texture, d.texture2d());

    const node = toTSL(() => {
      'use gpu';
      return std.textureLoad(textureAccess.$, d.vec2i(0), 0);
    });

    const builder = builderFor('generate');
    expect(() => node.build(builder)).not.toThrow();
    expect(builder.getCodes('fragment')).toContain('textureLoad');
    expect(fragmentUniforms(builder)).toHaveLength(1);
    expect(fragmentUniforms(builder)[0]?.type).toBe('texture');
  });

  it('samples a Three.js texture with its TSL sampler', () => {
    const texture = new THREE.DataTexture(new Uint8Array([255, 128, 0, 255]), 1, 1);
    const textureAccess = fromTSL(texture, d.texture2d());
    const samplerAccess = fromTSL(TSL.sampler(texture), d.sampler());

    const node = toTSL(() => {
      'use gpu';
      return std.textureSample(textureAccess.$, samplerAccess.$, d.vec2f(0.5));
    });

    const builder = builderFor('generate');
    expect(() => node.build(builder)).not.toThrow();
    expect(builder.getCodes('fragment')).toContain('textureSample');
    expect(fragmentUniforms(builder)).toHaveLength(1);
  });

  it('loads from a Three.js texture with the WebGL backend', () => {
    const texture = new THREE.DataTexture(new Uint8Array([255, 128, 0, 255]), 1, 1);
    const textureAccess = fromTSL(texture, d.texture2d());

    const node = toTSL(() => {
      'use gpu';
      return std.textureLoad(textureAccess.$, d.vec2i(0), 0);
    });

    const builder = webglBuilderFor('generate');
    expect(() => node.build(builder)).not.toThrow();
    expect(builder.getCodes('fragment')).toContain('texelFetch(nodeUniform0, ivec2(0), 0)');
    expect(builder.getCodes('fragment')).not.toContain('textureLoad');
  });

  it('samples a Three.js texture with the WebGL backend', () => {
    const texture = new THREE.DataTexture(new Uint8Array([255, 128, 0, 255]), 1, 1);
    const textureAccess = fromTSL(texture, d.texture2d());
    const samplerAccess = fromTSL(TSL.sampler(texture), d.sampler());

    const node = toTSL(() => {
      'use gpu';
      return std.textureSample(textureAccess.$, samplerAccess.$, d.vec2f(0.5));
    });

    const builder = webglBuilderFor('generate');
    expect(() => node.build(builder)).not.toThrow();
    expect(builder.getCodes('fragment')).toContain('texture(nodeUniform0, vec2(0.5))');
    expect(builder.getCodes('fragment')).not.toContain('textureSample');
    expect(builder.getCodes('fragment')).not.toContain('nodeUniform0_sampler');
  });
});

describe('TSL varyings', () => {
  function vertexBuilder(builder: THREE.NodeBuilder) {
    builder.setShaderStage('vertex');
    return builder;
  }

  it.each([
    ['WebGPU', 'varyings.vNormal', () => vertexBuilder(builderFor('generate'))],
    ['WebGL', 'vNormal', () => vertexBuilder(webglBuilderFor('generate'))],
  ])('can be written to in the vertex stage (%s)', (_, varyingRef, makeBuilder) => {
    const vNormal = fromTSL(TSL.varyingProperty('vec3', 'vNormal'), d.vec3f);

    const updateNormal = (newNormal: d.v3f) => {
      'use gpu';
      vNormal.$.x = newNormal.x;
      vNormal.$ = d.vec3f(newNormal);
    };

    const node = toTSL(() => {
      'use gpu';
      positionLocal.$.y += 1;
      updateNormal(d.vec3f(0, 1, 0));
      return d.f32(1);
    });

    for (const stage of ['analyze', 'generate'] as const) {
      const builder = makeBuilder();
      builder.setBuildStage(stage);
      expect(() => node.build(builder)).not.toThrow();
      if (stage === 'generate') {
        expect(builder.getCodes('vertex')).toContain(`${varyingRef}.x = newNormal.x;`);
        expect(builder.getCodes('vertex')).toContain(`${varyingRef} = newNormal;`);
      }
    }
  });
});

describe('TSL storage buffers', () => {
  function computeBuilder() {
    const builder = builderFor('generate');
    builder.setShaderStage('compute');
    return builder;
  }

  it('uses the appropriate storage origin for each WebGPU shader stage', () => {
    for (const [stage, expectedOrigin] of [
      ['vertex', 'readonly'],
      ['fragment', 'readonly'],
      ['compute', 'mutable'],
    ] as const) {
      const positions = fromTSL(TSL.instancedArray(1, 'vec3'), d.arrayOf(d.vec3f, 1));
      const read = () => {
        'use gpu';
        return CAPTURE(positions.$)[0]!.x;
      };

      let capturedOrigin: string | undefined;
      const captureOrigin = tgpu.comptime(() => {
        capturedOrigin = captureSnippets(read)[0]?.origin;
        return d.f32(0);
      });

      const node = toTSL(() => {
        'use gpu';
        return captureOrigin();
      });

      const builder = builderFor('generate');
      builder.setShaderStage(stage);
      node.build(builder);

      expect(capturedOrigin).toBe(expectedOrigin);
    }
  });

  it.each(['vertex', 'fragment'] as const)(
    'rejects writes to storage with default access mode in the WebGPU %s stage',
    (stage) => {
      const positions = fromTSL(TSL.instancedArray(1, 'vec3'), d.arrayOf(d.vec3f, 1));
      const node = toTSL(() => {
        'use gpu';
        positions.$[0]!.x = 1;
        return d.f32(1);
      });

      for (const buildStage of ['analyze', 'generate'] as const) {
        const builder = builderFor(buildStage);
        builder.setShaderStage(stage);
        expect(() => node.build(builder)).toThrowErrorMatchingInlineSnapshot(`
          [Error: Resolution of the following tree failed:
          - <root>
          - fn*:undefined
          - fn*:<unnamed>(): 'positions.$[0].x = 1' is invalid, because readonly buffers cannot be mutated.]
        `);
      }
    },
  );

  it('can be written to', () => {
    const positions = fromTSL(TSL.instancedArray(4, 'vec3'), d.arrayOf(d.vec3f, 4));

    const node = toTSL(() => {
      'use gpu';
      positions.$[0] = d.vec3f(1, 2, 3);
      positions.$[1]!.x += 1;
      return d.f32(1);
    });

    for (const stage of ['analyze', 'generate'] as const) {
      const builder = computeBuilder();
      builder.setBuildStage(stage);
      expect(() => node.build(builder)).not.toThrow();
    }
  });

  it('cannot be written to when read-only', () => {
    const positions = fromTSL(TSL.instancedArray(4, 'vec3').toReadOnly(), d.arrayOf(d.vec3f, 4));

    const node = toTSL(() => {
      'use gpu';
      positions.$[0] = d.vec3f(1, 2, 3);
      return d.f32(1);
    });

    expect(() => node.build(computeBuilder())).toThrow(/readonly buffers cannot be mutated/);
  });
});

describe('TSL workgroup memory', () => {
  it('preserves the workgroup origin for arrays and elements', () => {
    const sharedArray = TSL.workgroupArray('float', 1);
    const shared = fromTSL(sharedArray, d.arrayOf(d.f32, 1));
    const element = fromTSL(sharedArray.element(TSL.uint(0)), d.f32);

    const read = () => {
      'use gpu';
      return CAPTURE(shared.$)[0]! + CAPTURE(element.$);
    };

    let capturedOrigins: string[] = [];
    const captureOrigin = tgpu.comptime(() => {
      capturedOrigins = captureSnippets(read).map((snippet) => snippet.origin);
      return d.f32(0);
    });

    const node = toTSL(() => {
      'use gpu';
      return captureOrigin();
    });

    const builder = builderFor('generate');
    builder.setShaderStage('compute');
    node.build(builder);

    expect(capturedOrigins).toEqual(['workgroup', 'workgroup']);
  });
});
