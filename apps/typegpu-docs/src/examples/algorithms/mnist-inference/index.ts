import { tgpu, common, d, std } from 'typegpu';
import type { LayerData, Network } from './data.ts';
import { downloadLayers } from './helpers.ts';
import { defineControls } from '../../common/defineControls.ts';

const SIZE = 28;
const WORKGROUP_SIZE = 64;

const root = await tgpu.init({
  device: { optionalFeatures: ['timestamp-query', 'subgroups', 'shader-f16'] },
});
const hasTimestampQuery = root.enabledFeatures.has('timestamp-query');
const hasSubgroups = root.enabledFeatures.has('subgroups');
const hasShaderF16 = root.enabledFeatures.has('shader-f16');
let useSubgroups = hasSubgroups;

const float = hasShaderF16 ? d.f16 : d.f32;

const ioLayout = tgpu.bindGroupLayout({
  input: { storage: d.arrayOf(float) },
  output: {
    storage: d.arrayOf(float),
    access: 'mutable',
  },
});

const weightsBiasesLayout = tgpu.bindGroupLayout({
  weights: { storage: d.arrayOf(float) },
  biases: { storage: d.arrayOf(float) },
});

const canvasData = Array.from({ length: SIZE ** 2 }, () => 0);

// Shaders

function relu(x: number): number {
  'use gpu';
  return std.max(0, x);
}

const defaultCompute = tgpu.computeFn({
  in: { gid: d.builtin.globalInvocationId },
  workgroupSize: [WORKGROUP_SIZE],
})(({ gid }) => {
  const i = gid.x;
  const outLen = ioLayout.$.output.length;
  if (i >= outLen) {
    return;
  }

  const inputSize = ioLayout.$.input.length;
  const weightsOffset = i * inputSize;
  let sum = float();

  for (let j = d.u32(0); j < inputSize; j++) {
    sum = std.fma(ioLayout.$.input[j], weightsBiasesLayout.$.weights[weightsOffset + j], sum);
  }

  const total = sum + weightsBiasesLayout.$.biases[i];
  ioLayout.$.output[i] = relu(total);
});

const subgroupCompute = tgpu.computeFn({
  in: {
    wid: d.builtin.workgroupId,
    sid: d.builtin.subgroupInvocationId,
    sgid: d.builtin.subgroupId,
    subgroupSize: d.builtin.subgroupSize,
  },
  workgroupSize: [WORKGROUP_SIZE],
})(({ wid, sid, sgid, subgroupSize }) => {
  const outLen = ioLayout.$.output.length;
  const inputSize = ioLayout.$.input.length;

  const neuronIndex = wid.x;
  const valid = sgid === 0 && neuronIndex < outLen;

  let partial = float(0);

  if (valid) {
    const weightsOffset = neuronIndex * inputSize;

    for (let j = sid; j < inputSize; j += subgroupSize) {
      partial = std.fma(
        ioLayout.$.input[j],
        weightsBiasesLayout.$.weights[weightsOffset + j],
        partial,
      );
    }
  }

  const sum = std.subgroupAdd(partial);

  if (valid && std.subgroupElect()) {
    ioLayout.$.output[neuronIndex] = relu(sum + weightsBiasesLayout.$.biases[neuronIndex]);
  }
});

const pipelines = {
  default: root.createComputePipeline({ compute: defaultCompute }),
  subgroup: root.enabledFeatures.has('subgroups')
    ? root.createComputePipeline({ compute: subgroupCompute })
    : null,
};
const pipelinePromises = [pipelines.default.initAsync(), pipelines.subgroup?.initAsync()];

// Definitions for the network

const querySet = hasTimestampQuery ? root.createQuerySet('timestamp', 2) : null;

/**
 * Creates a network from a list of pairs of weights and biases
 *
 * It automates the creation of state buffers that are used to store the intermediate results of the network
 * as well as the input layer buffer
 *
 * It provides an inference function that takes an array of input data and returns an array of output data
 */
function createNetwork(layers: [LayerData, LayerData][]): Network {
  const buffers = layers.map(([weights, biases]) => {
    if (weights.shape[1] !== biases.shape[0]) {
      throw new Error(`Shape mismatch: ${weights.shape} and ${biases.shape}`);
    }

    return {
      weights: weights.buffer,
      biases: biases.buffer,
      state: root.createBuffer(d.arrayOf(float, biases.shape[0])).$usage('storage'),
    };
  });

  const input = root.createBuffer(d.arrayOf(float, layers[0][0].shape[0])).$usage('storage');
  const output = buffers[buffers.length - 1].state;

  const ioBindGroups = buffers.map((_, i) =>
    root.createBindGroup(ioLayout, {
      input: i === 0 ? input : buffers[i - 1].state,
      output: buffers[i].state,
    }),
  );

  const weightsBindGroups = buffers.map((layer) =>
    root.createBindGroup(weightsBiasesLayout, {
      weights: layer.weights,
      biases: layer.biases,
    }),
  );

  async function inference(data: number[]): Promise<number[]> {
    // verify the length of the data matches the input layer
    if (data.length !== layers[0][0].shape[0]) {
      throw new Error(
        `Data length ${data.length} does not match input shape ${layers[0][0].shape[0]}`,
      );
    }
    input.write(data);

    const subgroupPipeline = useSubgroups ? pipelines.subgroup : null;
    const pipeline = subgroupPipeline ?? pipelines.default;

    // Run the network
    for (let i = 0; i < buffers.length; i++) {
      const isFirstLayer = i === 0;
      const isLastLayer = i === buffers.length - 1;

      let boundPipeline = pipeline.with(ioBindGroups[i]).with(weightsBindGroups[i]);

      if (querySet && (isFirstLayer || isLastLayer)) {
        const descriptor = {
          querySet,
          beginningOfPassWriteIndex: isFirstLayer ? 0 : undefined,
          endOfPassWriteIndex: isLastLayer ? 1 : undefined,
        };
        boundPipeline = boundPipeline.withTimestampWrites(descriptor);
      }

      const outputCount = buffers[i].biases.dataType.elementCount;
      boundPipeline.dispatchWorkgroups(
        subgroupPipeline ? outputCount : Math.ceil(outputCount / WORKGROUP_SIZE),
      );
    }

    if (querySet?.available) {
      querySet.resolve();
      const results = await querySet.read();
      const inferenceTimeMs = Number(results[1] - results[0]) / 1_000_000;

      inferenceTimeEl.textContent = `${inferenceTimeMs.toFixed(2)} ms`;
    } else {
      inferenceTimeEl.textContent = 'N/A';
    }

    // Read the output
    return await output.read();
  }

  return {
    layers: buffers,
    input,
    output,
    inference,
  };
}

const network = createNetwork(await downloadLayers(root, float));
await Promise.all(pipelinePromises);

// #region Example controls and cleanup

const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const context = canvas.getContext('2d') as CanvasRenderingContext2D;

const bars = Array.from(document.querySelectorAll('.bar')) as HTMLDivElement[];
const subgroupsEl = document.getElementById('subgroups-status') as HTMLSpanElement;
const precisionEl = document.getElementById('precision-status') as HTMLSpanElement;
const inferenceTimeEl = document.getElementById('inference-time') as HTMLSpanElement;

const uiState = {
  isDrawing: false,
  lastPos: null as { x: number; y: number } | null,
  isBlank: true,
};

function resetDrawing() {
  uiState.lastPos = null;
  canvasData.fill(0);
  uiState.isBlank = true;

  for (const bar of bars) {
    bar.style.setProperty('--bar-width', '0');
  }
}

let animationFrameId: number;

function run() {
  const scale = canvas.width / SIZE;

  context.clearRect(0, 0, canvas.width, canvas.height);

  // draw grid
  context.strokeStyle = '#ccc';
  for (let i = 0; i < SIZE; i++) {
    for (let j = 0; j < SIZE; j++) {
      context.strokeRect(j * scale, i * scale, scale, scale);
    }
  }

  for (let i = 0; i < SIZE; i++) {
    for (let j = 0; j < SIZE; j++) {
      const value = canvasData[i * SIZE + j];
      if (value > 0) {
        const inverted = 255 - value;
        context.fillStyle = `rgb(${inverted}, ${inverted}, ${inverted})`;
        context.fillRect(j * scale, i * scale, scale, scale);
      }
    }
  }

  if (uiState.isBlank) {
    context.font = `${Math.min(40, Math.round(canvas.width / 12))}px Aeonik`;
    context.textAlign = 'center';
    context.fillStyle = '#000';
    context.fillText('draw here 🖌️', canvas.width / 2, canvas.height / 2);
  }
  animationFrameId = requestAnimationFrame(run);
}

document.querySelector('.loading')?.classList.add('loaded');

function updateSubgroupsStatus() {
  const text = !hasSubgroups ? 'Not Supported' : useSubgroups ? 'Enabled' : 'Disabled';
  const cls = !hasSubgroups || !useSubgroups ? 'disabled' : 'enabled';
  subgroupsEl.textContent = text;
  subgroupsEl.className = cls;
}

updateSubgroupsStatus();
precisionEl.textContent = hasShaderF16 ? 'f16' : 'f32';
precisionEl.className = hasShaderF16 ? 'enabled' : 'disabled';

run();

const autoResizer = common.attachAutoResizer({ root, canvas });

canvas.addEventListener('mousedown', () => {
  uiState.isDrawing = true;
});

const mouseUpEventListener = () => {
  uiState.isDrawing = false;
  uiState.lastPos = null;
};
window.addEventListener('mouseup', mouseUpEventListener);

const touchEndEventListener = () => {
  uiState.lastPos = null;
};
window.addEventListener('touchend', touchEndEventListener);

function centerImage(data: number[]) {
  const mass = data.reduce((acc, value) => acc + value, 0);
  const x = data.reduce((acc, value, i) => acc + value * (i % SIZE), 0) / mass;
  const y = data.reduce((acc, value, i) => acc + value * Math.floor(i / SIZE), 0) / mass;

  const offsetX = Math.round(SIZE / 2 - x);
  const offsetY = Math.round(SIZE / 2 - y);

  const newData = Array.from({ length: SIZE * SIZE }, () => 0);
  for (let i = 0; i < SIZE; i++) {
    for (let j = 0; j < SIZE; j++) {
      const index = i * SIZE + j;
      const newIndex = (i + offsetY) * SIZE + j + offsetX;
      if (newIndex >= 0 && newIndex < SIZE * SIZE) {
        newData[newIndex] = data[index];
      }
    }
  }

  return newData;
}

const interpolate = (start: number, end: number, steps: number) => {
  const step = (end - start) / steps;
  return Array.from({ length: steps + 1 }, (_, i) => start + step * i);
};

async function handleDrawing(x: number, y: number): Promise<void> {
  if (!uiState.lastPos) {
    uiState.lastPos = { x, y };
  }

  uiState.isBlank = false;

  if (x === uiState.lastPos.x && y === uiState.lastPos.y) {
    return;
  }

  const steps = Math.max(Math.abs(x - uiState.lastPos.x), Math.abs(y - uiState.lastPos.y));
  const xPoints = interpolate(uiState.lastPos.x, x, steps);
  const yPoints = interpolate(uiState.lastPos.y, y, steps);

  for (let k = 0; k < xPoints.length; k++) {
    const newX = Math.round(xPoints[k]);
    const newY = Math.round(yPoints[k]);

    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const adjX = newX + i;
        const adjY = newY + j;
        if (adjX >= 0 && adjX < SIZE && adjY >= 0 && adjY < SIZE) {
          const distance = Math.abs(i) + Math.abs(j);
          const add = distance === 0 ? 128 : distance === 1 ? 32 : 16;
          const value = canvasData[adjY * SIZE + adjX];
          canvasData[adjY * SIZE + adjX] = Math.min(value + add, 255);
        }
      }
    }
  }

  uiState.lastPos = { x, y };

  const certainties = await network.inference(
    // scale the values from [0, 255] to [-0.42, 2.82]
    centerImage(canvasData).map((x) => (x / 255) * 3.24 - 0.42),
  );

  const max = Math.max(...certainties);
  const index = certainties.indexOf(max);
  const sum = certainties.reduce((a, b) => a + b, 0);
  const normalized = certainties.map((x) => x / sum);

  bars.forEach((bar, i) => {
    bar.style.setProperty('--bar-width', `${normalized[i]}`);
    bar.style.setProperty('--highlight-opacity', i === index ? '1' : '0');
  });
}

canvas.addEventListener('mousemove', (event) => {
  if (!uiState.isDrawing) {
    return;
  }
  const cellSize = canvas.width / SIZE;
  const x = Math.floor((event.offsetX * window.devicePixelRatio) / cellSize);
  const y = Math.floor((event.offsetY * window.devicePixelRatio) / cellSize);
  void handleDrawing(x, y);
});

canvas.addEventListener(
  'touchmove',
  (event) => {
    event.preventDefault();
    const canvasPos = canvas.getBoundingClientRect();
    const touch = event.touches[0];
    const cellSize = canvas.width / SIZE;
    const x = Math.floor(((touch.clientX - canvasPos.left) * window.devicePixelRatio) / cellSize);
    const y = Math.floor(((touch.clientY - canvasPos.top) * window.devicePixelRatio) / cellSize);
    void handleDrawing(x, y);
  },
  { passive: false },
);

export const controls = defineControls({
  Reset: {
    onButtonClick: resetDrawing,
  },
  'Use Subgroups': hasSubgroups && {
    initial: hasSubgroups,
    onToggleChange: (value: boolean) => {
      useSubgroups = value;
      updateSubgroupsStatus();
    },
  },
  'Test Resolution': import.meta.env.DEV && {
    onButtonClick: () =>
      [defaultCompute, ...(hasSubgroups ? [subgroupCompute] : [])]
        .map((fn) =>
          tgpu.resolve([fn], {
            enableExtensions: [
              ...(hasSubgroups ? ['subgroups' as const] : []),
              ...(hasShaderF16 ? ['f16' as const] : []),
            ],
          }),
        )
        .map((r) => root.device.createShaderModule({ code: r })),
  },
});

export function onCleanup() {
  cancelAnimationFrame(animationFrameId);
  window.removeEventListener('mouseup', mouseUpEventListener);
  window.removeEventListener('touchend', touchEndEventListener);
  autoResizer.detach();
  root.destroy();
}

// #endregion
