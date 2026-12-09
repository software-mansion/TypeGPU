import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { describe, expect, it } from 'vitest';
import { d } from 'typegpu';
import { fromTSL, modelViewProjection, positionLocal, screenSize, toTSL } from '@typegpu/three';

type Backend = 'WebGPU' | 'WebGL';

/**
 * A renderer that never gets a device, which is enough for a node builder to generate shader code.
 */
function createRenderer(backend: Backend) {
  const renderer = new THREE.WebGPURenderer({
    canvas: {
      style: {},
      width: 1,
      height: 1,
      addEventListener() {},
      removeEventListener() {},
      getContext: () => null,
    } as unknown as HTMLCanvasElement,
    forceWebGL: backend === 'WebGL',
  });
  // The only builder input that requires an adapter
  renderer.hasFeature = () => false;
  // Newer versions of Three.js share bind groups through the renderer's bindings, which only exist
  // once there's a device. Builders skip the sharing when the bindings are `undefined` (`null` before init).
  (renderer as unknown as { _bindings: unknown })._bindings = undefined;
  return renderer;
}

/**
 * Generates the shaders of a mesh with `material`, using the node builder of `backend`.
 */
function buildMaterial(material: THREE.NodeMaterial, backend: Backend) {
  const renderer = createRenderer(backend);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), material);
  // Creating the builder through the backend, so that it comes from the same build of Three.js as the nodes
  const builder = (
    renderer.backend as unknown as {
      createNodeBuilder(
        object: THREE.Object3D,
        renderer: THREE.Renderer,
      ): THREE.NodeBuilder & {
        scene: THREE.Scene;
        camera: THREE.Camera;
        vertexShader: string;
        fragmentShader: string;
      };
    }
  ).createNodeBuilder(mesh, renderer);
  builder.scene = new THREE.Scene();
  builder.camera = new THREE.Camera();
  builder.material = material;
  builder.geometry = mesh.geometry;
  builder.build();
  return builder;
}

/**
 * Asks for the type of `inner` during the 'setup' and 'analyze' build stages, like some
 * Three.js nodes do, before it gets generated.
 */
class TypeProbeNode extends THREE.Node {
  readonly inner: THREE.Node;

  constructor(inner: THREE.Node) {
    super();
    this.inner = inner;
  }

  getNodeType(builder: THREE.NodeBuilder) {
    return this.inner.getNodeType(builder);
  }

  setup(builder: THREE.NodeBuilder) {
    this.inner.getNodeType(builder);
    return this.inner;
  }

  analyze(builder: THREE.NodeBuilder, output?: THREE.Node | null) {
    this.inner.getNodeType(builder);
    super.analyze(builder, output);
  }
}

const combine = (whole: d.v4f, x: number, pair: d.v2f) => {
  'use gpu';
  return d.vec4f(whole.x + x, pair, whole.w);
};

interface AccessorKind {
  /** Creates a function that reads the value */
  read: () => () => d.v4f;
  /** Expected in the shader stage that the function is in, shows where the value is read from */
  source: RegExp;
  /** Expected in the vertex shader, shows that the value is computed before it's read */
  computedInVertex?: RegExp;
}

/**
 * Each kind of value that the integration distinguishes, read inside a TypeGPU function in a few
 * ways: aliased, swizzled to a single component and to multiple components, and passed into
 * another function.
 */
const accessorKinds: Record<string, AccessorKind> = {
  'bridged expression': {
    read: () => {
      const value = fromTSL(TSL.vec4(TSL.positionGeometry, 1), d.vec4f);
      return () => {
        'use gpu';
        const v = value.$;
        return combine(v, v.x, value.$.yw);
      };
    },
    source: /\( (position|nodeVarying\d+), 1\.0 \)/,
  },
  uniform: {
    read: () => {
      const value = fromTSL(TSL.uniform(new THREE.Vector4(1, 2, 3, 4)), d.vec4f);
      return () => {
        'use gpu';
        const v = value.$;
        return combine(v, v.x, value.$.yw);
      };
    },
    source: /nodeUniform\d+\.yw/,
  },
  'read-only storage': {
    read: () => {
      const values = fromTSL(TSL.instancedArray(4, 'vec4').toReadOnly(), d.arrayOf(d.vec4f, 4));
      return () => {
        'use gpu';
        const v = values.$[0]!;
        return combine(v, v.x, values.$[1]!.yw);
      };
    },
    source: /\[1i?\]\.yw/,
  },
  'read-write storage': {
    read: () => {
      const values = fromTSL(TSL.instancedArray(4, 'vec4'), d.arrayOf(d.vec4f, 4));
      return () => {
        'use gpu';
        const v = values.$[0]!;
        return combine(v, v.x, values.$[1]!.yw);
      };
    },
    source: /\[1i?\]\.yw/,
  },
  'varying property': {
    read: () => {
      const value = fromTSL(TSL.varyingProperty('vec4', 'vCustom'), d.vec4f);
      return () => {
        'use gpu';
        const v = value.$;
        return combine(v, v.x, value.$.yw);
      };
    },
    source: /\bvCustom\b/,
  },
  modelViewProjection: {
    read: () => () => {
      'use gpu';
      const v = modelViewProjection.$;
      return combine(v, v.x, modelViewProjection.$.yw);
    },
    // Three.js prefixes the name in sub-builds, e.g. `POSITION_v_modelViewProjection`
    source: /v_modelViewProjection\b/,
    computedInVertex: /v_modelViewProjection = /,
  },
  screenSize: {
    read: () => () => {
      'use gpu';
      const v = screenSize.$;
      return combine(d.vec4f(v, v), v.x, screenSize.$.yx);
    },
    source: /var_\d+ = [\w.]*nodeUniform\d+/,
  },
  positionLocal: {
    read: () => () => {
      'use gpu';
      const v = positionLocal.$;
      return combine(d.vec4f(v, 1), v.x, positionLocal.$.zy);
    },
    source: /\bpositionLocal\b/,
    computedInVertex: /\bpositionLocal = position\b/,
  },
};

const slots = {
  vertexNode: { stage: 'vertex', type: 'vec4', wrap: (read: () => d.v4f) => read },
  positionNode: {
    stage: 'vertex',
    type: 'vec3',
    wrap: (read: () => d.v4f) => () => {
      'use gpu';
      return read().xyz;
    },
  },
  colorNode: { stage: 'fragment', type: 'vec4', wrap: (read: () => d.v4f) => read },
  fragmentNode: { stage: 'fragment', type: 'vec4', wrap: (read: () => d.v4f) => read },
} as const;

describe.each(['WebGPU', 'WebGL'] as const)('TypeGPU functions in materials (%s)', (backend) => {
  describe.each(Object.keys(slots) as (keyof typeof slots)[])('as %s', (slotName) => {
    const slot = slots[slotName];

    for (const [kindName, kind] of Object.entries(accessorKinds)) {
      // Three.js r181 fails to assemble a WGSL vertex shader that has a varying which isn't
      // interpolated, and no other variables. This works in later versions of Three.js.
      const unsupportedByThree =
        Number(THREE.REVISION) <= 181 &&
        backend === 'WebGPU' &&
        slotName === 'vertexNode' &&
        kindName === 'positionLocal';

      it.skipIf(unsupportedByThree)(`read a ${kindName}`, () => {
        for (const probe of [false, true]) {
          const node = toTSL(slot.wrap(kind.read()));
          const material = new THREE.MeshBasicNodeMaterial();
          material[slotName] = probe ? TSL.nodeObject(new TypeProbeNode(node)) : node;

          const builder = buildMaterial(material, backend);
          const code = slot.stage === 'vertex' ? builder.vertexShader : builder.fragmentShader;

          // The function made it into the shader
          expect(code).toContain('combine(');
          // Values of TSL nodes that weren't generated
          expect(code).not.toMatch(/\bnull\b|\[object/);
          // Reads the value from the right place...
          expect(code).toMatch(kind.source);
          // ...which is computed before being read
          for (const [, bridgeVar] of code.matchAll(/\b(var_\d+)\b/g)) {
            expect(code).toContain(`${bridgeVar} = `);
          }
          if (kind.computedInVertex) {
            expect(builder.vertexShader).toMatch(kind.computedInVertex);
          }

          // Newer versions of Three.js ask for the type of the output node when assembling the
          // shaders, with both the build stage and the shader stage reset to null.
          expect(builder.getBuildStage()).toBeNull();
          expect(builder.shaderStage).toBeNull();
          expect(node.getNodeType(builder)).toBe(slot.type);
        }
      });
    }
  });
});
