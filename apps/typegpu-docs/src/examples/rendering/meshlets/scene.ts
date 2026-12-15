import { d, std, type TgpuRoot } from 'typegpu';

export const TRIANGLES_PER_MESHLET = 64;

const Vertex = d.struct({
  position: d.vec3f,
  normal: d.u32,
});

export const Meshlet = d.struct({
  center: d.vec3f,
  radius: d.f32,
  coneTip: d.vec3f,
  coneCutoff: d.f32,
  coneAxis: d.vec3f,
  color: d.u32,
  firstIndex: d.u32,
  indexCount: d.u32,
});

interface Scene {
  meshletCount: number;
  indexCount: number;
  meshletAt: (id: number) => d.InferGPU<typeof Meshlet>;
  vertexAt: (index: number) => d.InferGPU<typeof Vertex>;
}

export async function loadScene(root: TgpuRoot, url: string) {
  const { body } = await fetch(url);
  const unzipped = new Response(body?.pipeThrough(new DecompressionStream('gzip')));
  const file = await unzipped.arrayBuffer();

  return root.enabledWgslLanguageFeatures.has('buffer_view')
    ? sceneFromBytes(root, file)
    : sceneFromStruct(root, file);
}

function sceneFromBytes(root: TgpuRoot, file: ArrayBuffer): Scene {
  const [vertexCount, meshletCount, indexCount] = new Uint32Array(file);
  const firstVertex = d.sizeOf(d.vec4u);
  const firstMeshlet = firstVertex + vertexCount * d.sizeOf(Vertex);
  const firstIndex = firstMeshlet + meshletCount * d.sizeOf(Meshlet);

  const bytes = root.createReadonly(d.buffer(file.byteLength), file);

  return {
    meshletCount,
    indexCount,

    meshletAt: (id) => {
      'use gpu';
      const meshlets = std.bufferView(d.arrayOf(Meshlet), bytes.$, firstMeshlet);
      return Meshlet(meshlets[id]);
    },

    vertexAt: (index) => {
      'use gpu';
      const indices = std.bufferView(d.arrayOf(d.u32), bytes.$, firstIndex);
      const vertices = std.bufferView(d.arrayOf(Vertex), bytes.$, firstVertex);
      return Vertex(vertices[indices[index]]);
    },
  };
}

function sceneFromStruct(root: TgpuRoot, file: ArrayBuffer): Scene {
  const [vertexCount, meshletCount, indexCount] = new Uint32Array(file);

  const File = d.struct({
    counts: d.vec4u,
    vertices: d.arrayOf(Vertex, vertexCount),
    meshlets: d.arrayOf(Meshlet, meshletCount),
    indices: d.arrayOf(d.u32, indexCount),
  });
  const scene = root.createReadonly(File, (buffer) => buffer.write(file));

  return {
    meshletCount,
    indexCount,

    meshletAt: (id) => {
      'use gpu';
      return Meshlet(scene.$.meshlets[id]);
    },

    vertexAt: (index) => {
      'use gpu';
      return Vertex(scene.$.vertices[scene.$.indices[index]]);
    },
  };
}

export function repeat(scene: Scene, count: number, offsetOf: (copy: number) => d.v3f): Scene {
  return {
    meshletCount: scene.meshletCount * count,
    indexCount: scene.indexCount * count,

    meshletAt: (id) => {
      'use gpu';
      const copy = std.intdiv(id, d.u32(scene.meshletCount));
      const offset = offsetOf(copy);

      const meshlet = scene.meshletAt(id % scene.meshletCount);
      meshlet.center += offset;
      meshlet.coneTip += offset;
      meshlet.firstIndex += copy * scene.indexCount;
      return meshlet;
    },

    vertexAt: (index) => {
      'use gpu';
      const vertex = scene.vertexAt(index % scene.indexCount);
      vertex.position += offsetOf(std.intdiv(index, d.u32(scene.indexCount)));
      return vertex;
    },
  };
}
