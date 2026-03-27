import tgpu, { d, std } from 'typegpu';
import { Camera, setupOrbitCamera } from '../../common/setup-orbit-camera.ts';
import { defineControls } from '../../common/defineControls.ts';

const root = await tgpu.init();
const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const context = root.configureContext({ canvas, alphaMode: 'premultiplied' });

const Vertex = d.struct({
  position: d.vec3f,
  normal: d.vec3f,
});

const vertexLayout = tgpu.vertexLayout(d.arrayOf(Vertex));

// 8 lattice corner world positions (xyz = displaced position)
const LatticeSchema = d.arrayOf(d.vec3f, 8);

// ── Cube Mesh (N subdivisions per face) ───────────────────────────────────────
const N = 20;

function buildCubeMesh() {
  type VertData = d.Infer<typeof Vertex>;
  const verts: VertData[] = [];
  const idxs: number[] = [];

  // Each face: [outward normal, u-tangent, v-tangent].
  // Position = normal + uAxis*u + vAxis*v, with u,v ∈ [-1,1].
  const faces: [d.v3f, d.v3f, d.v3f][] = [
    [d.vec3f(1, 0, 0), d.vec3f(0, 0, 1), d.vec3f(0, 1, 0)], // +X
    [d.vec3f(-1, 0, 0), d.vec3f(0, 0, -1), d.vec3f(0, 1, 0)], // -X
    [d.vec3f(0, 1, 0), d.vec3f(1, 0, 0), d.vec3f(0, 0, 1)], // +Y
    [d.vec3f(0, -1, 0), d.vec3f(1, 0, 0), d.vec3f(0, 0, -1)], // -Y
    [d.vec3f(0, 0, 1), d.vec3f(-1, 0, 0), d.vec3f(0, 1, 0)], // +Z
    [d.vec3f(0, 0, -1), d.vec3f(1, 0, 0), d.vec3f(0, 1, 0)], // -Z
  ];

  for (const [normal, uAxis, vAxis] of faces) {
    const base = verts.length;
    for (let j = 0; j <= N; j++) {
      for (let i = 0; i <= N; i++) {
        const u = (i / N) * 2 - 1;
        const v = (j / N) * 2 - 1;
        verts.push({
          position: d.vec3f(
            normal.x + uAxis.x * u + vAxis.x * v,
            normal.y + uAxis.y * u + vAxis.y * v,
            normal.z + uAxis.z * u + vAxis.z * v,
          ),
          normal,
        });
      }
    }
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const a = base + j * (N + 1) + i;
        const b = a + 1;
        const c = a + (N + 1);
        const e = c + 1;
        idxs.push(a, b, c, b, e, c);
      }
    }
  }

  return { verts, idxs };
}

const mesh = buildCubeMesh();

const cubeMeshBuffer = root
  .createBuffer(vertexLayout.schemaForCount(mesh.verts.length), mesh.verts)
  .$usage('vertex');

const indexBuffer = root
  .createBuffer(d.arrayOf(d.u16, mesh.idxs.length), mesh.idxs)
  .$usage('index');

// ── Lattice ───────────────────────────────────────────────────────────────────
// Corner index encoding: i = xBit | (yBit << 1) | (zBit << 2), bit=0 → -1, bit=1 → +1
// c[0]=(-1,-1,-1) c[1]=(+1,-1,-1) c[2]=(-1,+1,-1) c[3]=(+1,+1,-1)
// c[4]=(-1,-1,+1) c[5]=(+1,-1,+1) c[6]=(-1,+1,+1) c[7]=(+1,+1,+1)

const cornerFreqs = [0.7, 0.51, 0.89, 0.63, 0.77, 1.1, 0.42, 0.75];
const cornerPhases = [0.0, 1.2, 2.4, 0.8, 1.6, 3.0, 0.4, 2.0];
const cornerDirs = [
  d.vec3f(0.6, 0.8, 0.0),
  d.vec3f(-0.5, 0.7, 0.5),
  d.vec3f(0.7, -0.5, 0.5),
  d.vec3f(-0.6, -0.8, 0.0),
  d.vec3f(0.0, 0.6, 0.8),
  d.vec3f(0.5, -0.5, 0.7),
  d.vec3f(-0.7, 0.0, 0.7),
  d.vec3f(0.6, 0.6, -0.5),
];

const latticeBuffer = root.createReadonly(LatticeSchema);

let deformStrength = 0.4;

function updateLattice(time: number) {
  const corners: d.v3f[] = [];
  for (let i = 0; i < 8; i++) {
    const ox = i & 1 ? 1 : -1;
    const oy = i & 2 ? 1 : -1;
    const oz = i & 4 ? 1 : -1;
    const amp = Math.sin(time * cornerFreqs[i] + cornerPhases[i]) * deformStrength;
    corners.push(
      d.vec3f(ox + cornerDirs[i].x * amp, oy + cornerDirs[i].y * amp, oz + cornerDirs[i].z * amp),
    );
  }
  latticeBuffer.write(corners);
}

// ── Camera ────────────────────────────────────────────────────────────────────
const cameraUniform = root.createUniform(Camera);

const { cleanupCamera } = setupOrbitCamera(
  canvas,
  { initPos: d.vec4f(4, 3, 4, 1), minZoom: 2, maxZoom: 20 },
  (updates) => cameraUniform.writePartial(updates),
);

const VertexOut = {
  worldPos: d.vec3f,
  worldNormal: d.vec3f,
  pos: d.builtin.position,
} as const;

// ── Cube vertex shader ────────────────────────────────────────────────────────
// Applies smooth-step trilinear Free-Form Deformation (FFD).
// Parametric coords s,t,u map the original [-1,1]³ cube to [0,1]³.
// Each corner's contribution is weighted by a smooth-step Hermite curve
// (3p²−2p³) instead of a linear weight, giving an organic "squashy" feel.
// Normals are transformed using the analytic Jacobian of the FFD map.
const cubeVertex = tgpu.vertexFn({
  in: { ...Vertex.propTypes },
  out: VertexOut,
})((input) => {
  'use gpu';
  // Map original position [-1,1]³ → parametric coords [0,1]³
  const linear = (input.position + 1) * 0.5;

  // Smooth-step: ss = 3s²−2s³  (Hermite interpolant)
  const hermite = std.smoothstep(d.vec3f(0), d.vec3f(1), linear);

  // Read 8 lattice corner positions from GPU storage buffer
  const c0 = latticeBuffer.$[0];
  const c1 = latticeBuffer.$[1];
  const c2 = latticeBuffer.$[2];
  const c3 = latticeBuffer.$[3];
  const c4 = latticeBuffer.$[4];
  const c5 = latticeBuffer.$[5];
  const c6 = latticeBuffer.$[6];
  const c7 = latticeBuffer.$[7];

  // ── Smooth-step trilinear FFD ─────────────────────────────────────────────
  // Blend along X (ss), for each combination of Y (st) and Z (hermite.z) face
  const b00 = c0 * (1 - hermite.x) + c1 * hermite.x; // st=0, su=0
  const b10 = c2 * (1 - hermite.x) + c3 * hermite.x; // st=1, su=0
  const b01 = c4 * (1 - hermite.x) + c5 * hermite.x; // st=0, su=1
  const b11 = c6 * (1 - hermite.x) + c7 * hermite.x; // st=1, su=1
  // Blend along Y (st)
  const b0 = b00 * (1 - hermite.y) + b10 * hermite.y; // su=0
  const b1 = b01 * (1 - hermite.y) + b11 * hermite.y; // su=1
  // Blend along Z (hermite.z) → deformed world position
  const worldPos = b0 * (1 - hermite.z) + b1 * hermite.z;

  // ── Analytic Jacobian for correct normal transformation ───────────────────
  // dF/dSS, dF/dST, dF/dSU: trilinear partial derivatives (each a vec3f)
  const dF_dss =
    (c1 - c0) * (1 - hermite.y) * (1 - hermite.z) +
    (c3 - c2) * hermite.y * (1 - hermite.z) +
    (c5 - c4) * (1 - hermite.y) * hermite.z +
    (c7 - c6) * hermite.y * hermite.z;

  const dF_dst = c2
    .sub(c0)
    .mul(d.f32(1) - hermite.x)
    .mul(d.f32(1) - hermite.z)
    .add(
      c3
        .sub(c1)
        .mul(hermite.x)
        .mul(d.f32(1) - hermite.z),
    )
    .add(
      c6
        .sub(c4)
        .mul(d.f32(1) - hermite.x)
        .mul(hermite.z),
    )
    .add(c7.sub(c5).mul(hermite.x).mul(hermite.z));

  const dF_dsu = c4
    .sub(c0)
    .mul(d.f32(1) - hermite.x)
    .mul(d.f32(1) - hermite.y)
    .add(
      c5
        .sub(c1)
        .mul(hermite.x)
        .mul(d.f32(1) - hermite.y),
    )
    .add(
      c6
        .sub(c2)
        .mul(d.f32(1) - hermite.x)
        .mul(hermite.y),
    )
    .add(c7.sub(c3).mul(hermite.x).mul(hermite.y));

  // Chain rule: dF/dx = dF/dSS * d(smoothstep)/ds * ds/dx = dF/dSS * 6s(1-s) * 0.5
  //                   = dF/dSS * 3s(1-s)
  const J0 = dF_dss * (3 * linear.x * (1 - linear.x));
  const J1 = dF_dst * (3 * linear.y * (1 - linear.y));
  const J2 = dF_dsu * (3 * linear.z * (1 - linear.z));

  // Transform normal via cofactor matrix of J (= adj(J)^T, det-invariant under normalize):
  // n' = normalize( cross(J1,J2)*n.x + cross(J2,J0)*n.y + cross(J0,J1)*n.z )
  const worldNormal = std.normalize(
    std.cross(J1, J2) * input.normal.x +
      std.cross(J2, J0) * input.normal.y +
      std.cross(J0, J1) * input.normal.z,
  );

  const cam = cameraUniform.$;
  const pos = cam.projection.mul(cam.view).mul(d.vec4f(worldPos, d.f32(1)));
  return { worldPos, worldNormal, pos };
});

// ── Phong fragment shader ─────────────────────────────────────────────────────
const cubeFragment = tgpu.fragmentFn({
  in: VertexOut,
  out: d.vec4f,
})((input) => {
  'use gpu';
  const lightDir = std.normalize(d.vec3f(1, 1.5, 1));
  const viewDir = std.normalize(cameraUniform.$.position.xyz.sub(input.worldPos));
  const objColor = d.vec3f(0.4, 0.6, 0.9);
  const lightColor = d.vec3f(0.9, 0.85, 0.8);
  const ambient = d.vec3f(0.15, 0.15, 0.25);

  const diff = std.max(d.f32(0), std.dot(input.worldNormal, lightDir));
  const diffuse = lightColor * diff;

  const reflDir = std.reflect(lightDir * -1, input.worldNormal);
  const spec = std.pow(std.max(d.f32(0), std.dot(reflDir, viewDir)), d.f32(32));
  const specular = lightColor * spec * d.f32(0.5);

  const color = objColor * (ambient + diffuse) + specular;
  return d.vec4f(color, 1);
});

// ── Wireframe shaders (lattice cage) ──────────────────────────────────────────
// Uses vertexIndex to look up corner positions from the lattice storage buffer.
const wireframeVertex = tgpu.vertexFn({
  in: { vertexIndex: d.builtin.vertexIndex },
  out: { pos: d.builtin.position, uv: d.f32 },
})((input) => {
  'use gpu';
  // 12 edges × 2 endpoints = 24 vertices, indexing into lattice corners [0..7]
  const edges = [
    0,
    1,
    2,
    3,
    4,
    5,
    6,
    7, // 4 edges along X
    0,
    2,
    1,
    3,
    4,
    6,
    5,
    7, // 4 edges along Y
    0,
    4,
    1,
    5,
    2,
    6,
    3,
    7, // 4 edges along Z
  ];
  const cornerIdx = edges[input.vertexIndex];
  const corner = latticeBuffer.$[cornerIdx].xyz;
  const cam = cameraUniform.$;

  return {
    pos: cam.projection * cam.view * d.vec4f(corner, 1),
    uv: d.f32(0),
  };
});

const wireframeFragment = tgpu.fragmentFn({
  in: { uv: d.f32 },
  out: d.vec4f,
})(() => d.vec4f(1, 0.9, 0.2, 1));

// ── Depth texture ─────────────────────────────────────────────────────────────
function createDepthTexture() {
  return root.device.createTexture({
    size: [canvas.width, canvas.height],
    format: 'depth24plus',
    usage: GPUTextureUsage.RENDER_ATTACHMENT,
  });
}
let depthTexture = createDepthTexture();

// ── Pipelines ─────────────────────────────────────────────────────────────────
const cubePipeline = root
  .createRenderPipeline({
    attribs: vertexLayout.attrib,
    vertex: cubeVertex,
    fragment: cubeFragment,
    depthStencil: {
      format: 'depth24plus',
      depthWriteEnabled: true,
      depthCompare: 'less',
    },
  })
  .withIndexBuffer(indexBuffer);

const wireframePipeline = root.createRenderPipeline({
  vertex: wireframeVertex,
  fragment: wireframeFragment,
  primitive: { topology: 'line-list' },
  depthStencil: {
    format: 'depth24plus',
    depthWriteEnabled: false,
    depthCompare: 'less-equal',
  },
});

let frameId: number;
let startTime: undefined | number;

function frame(timestamp: number) {
  if (startTime === undefined) {
    startTime = timestamp;
  }
  const time = (timestamp - startTime) / 1000;
  updateLattice(time);

  const depthView = depthTexture.createView();

  cubePipeline
    .withColorAttachment({
      view: context,
      clearValue: [0.08, 0.08, 0.12, 1],
      loadOp: 'clear',
      storeOp: 'store',
    })
    .withDepthStencilAttachment({
      view: depthView,
      depthClearValue: 1,
      depthLoadOp: 'clear',
      depthStoreOp: 'store',
    })
    .with(vertexLayout, cubeMeshBuffer)
    .drawIndexed(mesh.idxs.length);

  wireframePipeline
    .withColorAttachment({
      view: context,
      loadOp: 'load',
      storeOp: 'store',
    })
    .withDepthStencilAttachment({
      view: depthView,
      depthLoadOp: 'load',
      depthStoreOp: 'store',
    })
    .draw(24);

  frameId = requestAnimationFrame(frame);
}
frameId = requestAnimationFrame(frame);

// ── Controls & Cleanup ────────────────────────────────────────────────────────
export const controls = defineControls({
  strength: {
    initial: 0.4,
    min: 0,
    max: 1,
    step: 0.01,
    onSliderChange(v) {
      deformStrength = v;
    },
  },
});

const resizeObserver = new ResizeObserver(() => {
  depthTexture.destroy();
  depthTexture = createDepthTexture();
});
resizeObserver.observe(canvas);

export function onCleanup() {
  cancelAnimationFrame(frameId);
  cleanupCamera();
  resizeObserver.disconnect();
  root.destroy();
}
