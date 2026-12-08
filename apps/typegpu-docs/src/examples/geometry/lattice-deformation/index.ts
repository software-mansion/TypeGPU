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

// Pre-allocate for the maximum N=5 grid: (5+1)³=216 control points, 1080 wire verts
const MAX_LATTICE_CP = 6 ** 3; // 216
const MAX_WIRE_VERTS = 1080; // 3 axes × 5 × 6² edges × 2 endpoints

const LatticeSchema = d.arrayOf(d.vec3f, MAX_LATTICE_CP);
const LatticeConfig = d.struct({ n: d.u32 });
const WireEdgesSchema = d.arrayOf(d.u32, MAX_WIRE_VERTS);

// ── Cube Mesh (SUBDIV subdivisions per face) ───────────────────────────────────
const SUBDIV = 20;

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
    for (let j = 0; j <= SUBDIV; j++) {
      for (let i = 0; i <= SUBDIV; i++) {
        const u = (i / SUBDIV) * 2 - 1;
        const v = (j / SUBDIV) * 2 - 1;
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
    for (let j = 0; j < SUBDIV; j++) {
      for (let i = 0; i < SUBDIV; i++) {
        const a = base + j * (SUBDIV + 1) + i;
        const b = a + 1;
        const c = a + (SUBDIV + 1);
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
// Grid layout: index = xi + (N+1)*yi + (N+1)²*zi,  xi,yi,zi ∈ {0…N}
// Rest position: maps grid coords to [-1,+1]³

function pseudoRand(seed: number) {
  return ((seed * 1664525 + 1013904223) >>> 0) / 0x100000000;
}

// Pre-generate animation params for all possible control points (max 216)
const cpFreqs = Array.from({ length: MAX_LATTICE_CP }, (_, i) => 0.3 + pseudoRand(i * 5 + 0) * 0.8);
const cpPhases = Array.from({ length: MAX_LATTICE_CP }, (_, i) => pseudoRand(i * 5 + 1) * 6.28);
const cpDirs = Array.from({ length: MAX_LATTICE_CP }, (_, i) => {
  const dx = pseudoRand(i * 5 + 2) * 2 - 1;
  const dy = pseudoRand(i * 5 + 3) * 2 - 1;
  const dz = pseudoRand(i * 5 + 4) * 2 - 1;
  const len = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
  return d.vec3f(dx / len, dy / len, dz / len);
});

const latticeBuffer = root.createReadonly(LatticeSchema);
const latticeConfig = root.createUniform(LatticeConfig, { n: 2 });
const wireEdgesBuffer = root.createReadonly(WireEdgesSchema);

let deformStrength = 0.4;
let latticeN = 2;
let wireVertexCount = 0;

// Build the list of endpoint indices for every edge in an (N+1)³ grid.
// Returns a flat array of [start0, end0, start1, end1, ...] indices.
function buildLatticeEdges(n: number): { edges: number[]; vertexCount: number } {
  const M = n + 1; // grid size per axis
  const edges: number[] = [];
  const idx = (xi: number, yi: number, zi: number) => xi + M * yi + M * M * zi;
  for (let zi = 0; zi < M; zi++)
    for (let yi = 0; yi < M; yi++)
      for (let xi = 0; xi < n; xi++) edges.push(idx(xi, yi, zi), idx(xi + 1, yi, zi)); // X-edges
  for (let zi = 0; zi < M; zi++)
    for (let xi = 0; xi < M; xi++)
      for (let yi = 0; yi < n; yi++) edges.push(idx(xi, yi, zi), idx(xi, yi + 1, zi)); // Y-edges
  for (let yi = 0; yi < M; yi++)
    for (let xi = 0; xi < M; xi++)
      for (let zi = 0; zi < n; zi++) edges.push(idx(xi, yi, zi), idx(xi, yi, zi + 1)); // Z-edges
  return { edges, vertexCount: edges.length };
}

function applyLatticeN(n: number) {
  latticeN = n;
  latticeConfig.write({ n });
  const { edges, vertexCount } = buildLatticeEdges(n);
  // Pad to MAX_WIRE_VERTS so the pre-allocated buffer is fully written
  const padded = [...edges, ...new Array(MAX_WIRE_VERTS - edges.length).fill(0)];
  wireEdgesBuffer.write(padded as number[]);
  wireVertexCount = vertexCount;
}

applyLatticeN(2); // initial setup

function updateLattice(time: number) {
  const M = latticeN + 1;
  const totalCP = M ** 3;
  const points: d.v3f[] = [];
  for (let i = 0; i < totalCP; i++) {
    const xi = i % M;
    const yi = Math.floor(i / M) % M;
    const zi = Math.floor(i / (M * M));
    // Rest positions span [-1, +1]³ uniformly
    const ox = (xi / latticeN) * 2 - 1;
    const oy = (yi / latticeN) * 2 - 1;
    const oz = (zi / latticeN) * 2 - 1;
    const amp = Math.sin(time * cpFreqs[i] + cpPhases[i]) * deformStrength;
    points.push(d.vec3f(ox + cpDirs[i].x * amp, oy + cpDirs[i].y * amp, oz + cpDirs[i].z * amp));
  }
  // Pad to MAX_LATTICE_CP so the pre-allocated buffer is fully written
  while (points.length < MAX_LATTICE_CP) points.push(d.vec3f(0, 0, 0));
  latticeBuffer.write(points);
}

// ── Bernstein basis helpers ───────────────────────────────────────────────────
// Flat binomial coefficient table: BINOM_TABLE[N*6 + i] = C(N,i), 0 for i>N
const BINOM_TABLE = [
  1,
  0,
  0,
  0,
  0,
  0, // n=0
  1,
  1,
  0,
  0,
  0,
  0, // n=1
  1,
  2,
  1,
  0,
  0,
  0, // n=2
  1,
  3,
  3,
  1,
  0,
  0, // n=3
  1,
  4,
  6,
  4,
  1,
  0, // n=4
  1,
  5,
  10,
  10,
  5,
  1, // n=5
];

// B_i^N(t) = C(N,i) · (1−t)^(N−i) · t^i
// Returns 0 for i>N (the binomial coefficient in the table is 0).
const bernsteinBasis = tgpu.fn(
  [d.i32, d.i32, d.f32],
  d.f32,
)((N, i, t) => {
  const coeff = d.f32(BINOM_TABLE[N * 6 + i]);
  const ni = std.max(d.i32(0), N - i); // clamp N-i ≥ 0 to avoid negative exponents
  return coeff * std.pow(d.f32(1) - t, d.f32(ni)) * std.pow(t, d.f32(i));
});

// dB_i^N(t)/dt = C(N,i) · [i·(1−t)^(N−i)·t^(i−1) − (N−i)·(1−t)^(N−i−1)·t^i]
// Edge cases: factor i=0 zeroes first term; factor (N−i)=0 zeroes second term.
// Exponents are clamped to ≥0 to avoid pow(x, negative).
const bernsteinDeriv = tgpu.fn(
  [d.i32, d.i32, d.f32],
  d.f32,
)((N, i, t) => {
  const coeff = d.f32(BINOM_TABLE[N * 6 + i]);
  const iF = d.f32(i);
  const niF = d.f32(N - i);
  const pow1t_ni = std.pow(d.f32(1) - t, d.f32(std.max(d.i32(0), N - i)));
  const pow1t_ni1 = std.pow(d.f32(1) - t, d.f32(std.max(d.i32(0), N - i - 1)));
  const powt_i = std.pow(t, d.f32(i));
  const powt_im1 = std.pow(t, d.f32(std.max(d.i32(0), i - 1)));
  return coeff * (iF * pow1t_ni * powt_im1 - niF * pow1t_ni1 * powt_i);
});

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
// Implements Sederberg-Parry (1986) Free-Form Deformation exactly.
//
// The FFD volume is the parallelepiped X₀=(−1,−1,−1), S=T=U=(2,0,0)/(0,2,0)/(0,0,2).
// Parametric coords (Eq. 1):  s=(x+1)/2, t=(y+1)/2, u=(z+1)/2  ∈ [0,1]³
// Deformed position (Eq. 2):  X_ffd = Σᵢ Σⱼ Σₖ B_i^N(s)·B_j^N(t)·B_k^N(u)·P_ijk
//
// A single degree-N Bernstein polynomial over ALL (N+1)³ control points gives C∞
// continuity — no cell boundaries, no seams of any kind.
//
// The Jacobian columns are: J_s = ∂X/∂s, J_t = ∂X/∂t, J_u = ∂X/∂u, each computed
// by replacing one basis row with its derivative.  World-space scale: ds/dx = 0.5.
//
// Iterates a fixed 6×6×6 = 216 term triple sum (JS unrolls at compile time).
// Out-of-range basis values are zero due to the binomial coefficient in the table.
const cubeVertex = tgpu.vertexFn({
  in: { ...Vertex.propTypes },
  out: VertexOut,
})((input) => {
  'use gpu';
  const n = d.i32(latticeConfig.$.n);
  const stride = n + 1; // P_ijk = latticeBuffer[i + stride*j + stride²*k]

  // Sederberg-Parry Eq.(1): parametric coords for an axis-aligned parallelepiped
  const s = (input.position.x + d.f32(1)) * d.f32(0.5);
  const t = (input.position.y + d.f32(1)) * d.f32(0.5);
  const u = (input.position.z + d.f32(1)) * d.f32(0.5);

  // Precompute the 6 basis and 6 derivative values for each axis.
  // bernsteinBasis(n, i, ·) returns 0 for i > n, so the 6-wide arrays
  // are safe for any n ∈ [1,5].
  const Bs = [
    bernsteinBasis(n, 0, s),
    bernsteinBasis(n, 1, s),
    bernsteinBasis(n, 2, s),
    bernsteinBasis(n, 3, s),
    bernsteinBasis(n, 4, s),
    bernsteinBasis(n, 5, s),
  ];
  const Bt = [
    bernsteinBasis(n, 0, t),
    bernsteinBasis(n, 1, t),
    bernsteinBasis(n, 2, t),
    bernsteinBasis(n, 3, t),
    bernsteinBasis(n, 4, t),
    bernsteinBasis(n, 5, t),
  ];
  const Bu = [
    bernsteinBasis(n, 0, u),
    bernsteinBasis(n, 1, u),
    bernsteinBasis(n, 2, u),
    bernsteinBasis(n, 3, u),
    bernsteinBasis(n, 4, u),
    bernsteinBasis(n, 5, u),
  ];
  const dBs = [
    bernsteinDeriv(n, 0, s),
    bernsteinDeriv(n, 1, s),
    bernsteinDeriv(n, 2, s),
    bernsteinDeriv(n, 3, s),
    bernsteinDeriv(n, 4, s),
    bernsteinDeriv(n, 5, s),
  ];
  const dBt = [
    bernsteinDeriv(n, 0, t),
    bernsteinDeriv(n, 1, t),
    bernsteinDeriv(n, 2, t),
    bernsteinDeriv(n, 3, t),
    bernsteinDeriv(n, 4, t),
    bernsteinDeriv(n, 5, t),
  ];
  const dBu = [
    bernsteinDeriv(n, 0, u),
    bernsteinDeriv(n, 1, u),
    bernsteinDeriv(n, 2, u),
    bernsteinDeriv(n, 3, u),
    bernsteinDeriv(n, 4, u),
    bernsteinDeriv(n, 5, u),
  ];

  // Sederberg-Parry Eq.(2) — accumulate position and three Jacobian columns.
  // for...of iterates compile-time arrays of literals so TypeGPU can unroll them.
  let worldPos = d.vec3f(0, 0, 0);
  let dF_ds = d.vec3f(0, 0, 0);
  let dF_dt = d.vec3f(0, 0, 0);
  let dF_du = d.vec3f(0, 0, 0);
  for (const ii of [0, 1, 2, 3, 4, 5]) {
    for (const jj of [0, 1, 2, 3, 4, 5]) {
      for (const kk of [0, 1, 2, 3, 4, 5]) {
        const P = latticeBuffer.$[d.i32(ii) + stride * d.i32(jj) + stride * stride * d.i32(kk)];
        worldPos = worldPos + Bs[ii] * Bt[jj] * Bu[kk] * P;
        dF_ds = dF_ds + dBs[ii] * Bt[jj] * Bu[kk] * P;
        dF_dt = dF_dt + Bs[ii] * dBt[jj] * Bu[kk] * P;
        dF_du = dF_du + Bs[ii] * Bt[jj] * dBu[kk] * P;
      }
    }
  }

  // World-space Jacobian: ds/dx = dt/dy = du/dz = 0.5 (constant; no chain-rule correction)
  const J0 = dF_ds * d.f32(0.5);
  const J1 = dF_dt * d.f32(0.5);
  const J2 = dF_du * d.f32(0.5);

  // Normal transform via cofactor matrix of J (det-invariant under normalize):
  // n' = normalize( cross(J1,J2)·n.x + cross(J2,J0)·n.y + cross(J0,J1)·n.z )
  const worldNormal = std.normalize(
    std.cross(J1, J2) * input.normal.x +
      std.cross(J2, J0) * input.normal.y +
      std.cross(J0, J1) * input.normal.z,
  );

  const cam = cameraUniform.$;
  const pos = cam.projection * cam.view * d.vec4f(worldPos, d.f32(1));
  return { worldPos, worldNormal, pos };
});

// ── Phong fragment shader ─────────────────────────────────────────────────────
const cubeFragment = tgpu.fragmentFn({
  in: VertexOut,
  out: d.vec4f,
})((input) => {
  'use gpu';
  const lightDir = std.normalize(d.vec3f(1, 1.5, 1));
  const viewDir = std.normalize(cameraUniform.$.position.xyz - input.worldPos);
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
// wireEdgesBuffer holds [start0, end0, start1, end1, …] lattice point indices.
// Updated on CPU whenever N changes; the shader just indexes into it.
const wireframeVertex = tgpu.vertexFn({
  in: { vertexIndex: d.builtin.vertexIndex },
  out: { pos: d.builtin.position, uv: d.f32 },
})((input) => {
  'use gpu';
  const cornerIdx = wireEdgesBuffer.$[input.vertexIndex];
  const corner = latticeBuffer.$[cornerIdx];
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
    .draw(wireVertexCount);

  frameId = requestAnimationFrame(frame);
}
frameId = requestAnimationFrame(frame);

// ── Controls & Cleanup ────────────────────────────────────────────────────────
export const controls = defineControls({
  lattice: {
    initial: 2,
    min: 1,
    max: 5,
    step: 1,
    onSliderChange(v) {
      applyLatticeN(Math.round(v));
    },
  },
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
