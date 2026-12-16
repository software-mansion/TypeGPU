import { d, readFromArrayBuffer, type TgpuTexture } from 'typegpu';
import { findHeadlessShell, runPage } from './glslCompiler.ts';

/**
 * Runs the WebGL root for real, and reads back what it rendered.
 *
 * The root runs in Node, as in every other test, against a WebGL 2 context that only records
 * what it's asked to do. The recording is then replayed on a real WebGL 2 implementation
 * (Chromium's headless shell, through ANGLE on SwiftShader), which reads the pixels back. So the
 * whole root is exercised (uniform uploads, texture bindings, framebuffers), not a stand-in for
 * it, without bundling TypeGPU into a page.
 *
 * Queries can't wait for the replay, so the recording context answers them optimistically
 * (shaders compile, framebuffers are complete, every uniform exists). The replay checks each of
 * those answers, and `gl.getError()` after every call, and reports what didn't hold.
 */

interface WebGLInterface {
  constants: Record<string, number>;
  methods: string[];
}

const binary = findHeadlessShell();

let webglInterface: WebGLInterface | undefined;

/** Constants and method names of `WebGL2RenderingContext`, asked of the browser once */
function getWebGLInterface(): WebGLInterface {
  if (webglInterface === undefined) {
    if (binary === undefined) {
      throw new Error('No headless shell to replay WebGL calls in.');
    }
    webglInterface = runPage(
      binary,
      `<!doctype html><html><body><script>
const constants = {};
const methods = [];
for (const key of Object.getOwnPropertyNames(WebGL2RenderingContext.prototype)) {
  const value = Object.getOwnPropertyDescriptor(WebGL2RenderingContext.prototype, key);
  if (/^[A-Z0-9_]+$/.test(key)) constants[key] = WebGL2RenderingContext[key];
  else if (typeof value.value === 'function' && key !== 'constructor') methods.push(key);
}
document.body.textContent = JSON.stringify({ constants, methods });
</script></body></html>`,
    ) as WebGLInterface;
  }
  return webglInterface;
}

/** Whether pixel checks can run here. Without a headless shell, tests that need one skip. */
export const canReplay = binary !== undefined;

class Handle {
  readonly id: number;
  constructor(id: number) {
    this.id = id;
  }
}

type Encoded =
  | number
  | string
  | boolean
  | null
  | { $h: number }
  | { $t: string; d: (number | string)[] }
  | { $n: string }
  | Encoded[];

type Call = [method: string, args: Encoded[], result?: number];

const encodeNumber = (value: number): number | { $n: string } =>
  Number.isFinite(value) ? value : { $n: String(value) };

function encode(value: unknown): Encoded {
  if (value === undefined || value === null) return null;
  if (value instanceof Handle) return { $h: value.id };
  if (typeof value === 'number') return encodeNumber(value);
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (value instanceof ArrayBuffer) return { $t: 'Uint8Array', d: [...new Uint8Array(value)] };
  if (ArrayBuffer.isView(value)) {
    // Copied now: the root reuses its scratch arrays between calls
    const values = Array.from(value as unknown as ArrayLike<number>, (v) =>
      Number.isFinite(v) ? v : String(v),
    );
    return { $t: value.constructor.name, d: values };
  }
  if (Array.isArray(value)) return value.map(encode);
  throw new Error(`Can't record ${Object.prototype.toString.call(value)} as a WebGL argument.`);
}

export interface Pixels {
  readonly width: number;
  readonly height: number;
  /**
   * The texel at (x, y), with y going down from the top, like WebGPU's texel coordinates (and
   * whatever WebGL stored bottom-up is flipped back to that). Components as stored: 0-255 for
   * 8-bit normalized formats, floats for float formats.
   */
  at(x: number, y: number): [number, number, number, number];
  /** Like {@link at}, with 8-bit components divided by 255 */
  normalized(x: number, y: number): [number, number, number, number];
}

interface PendingRead {
  fill(data: number[]): void;
}

/** The contents of a buffer, read back from its data texture */
export interface BufferContents<T> {
  /** The values, decoded like `buffer.read()` would */
  readonly value: T;
}

/** The parts of a WebGL root's buffer (or a view of it) that are read back */
interface DataTextureOwner {
  readonly buffer?: DataTextureOwner;
  readonly dataType: d.AnyWgslData;
  readonly dataTexture?: unknown;
  readonly dataTextureSize?: readonly [number, number];
}

export interface ReplayResult {
  /** Failed compilations and links, incomplete framebuffers, `gl.getError()`s, by call */
  readonly errors: string[];
}

export interface Replay {
  /** A WebGL 2 context to give to `initWithGL` */
  readonly gl: WebGL2RenderingContext;
  /** A canvas to render to through `root.configureContext({ canvas })` */
  createCanvas(width: number, height: number): HTMLCanvasElement;
  /** Reads a texture (its first mip level) back, as it is at this point of the recording */
  read(texture: TgpuTexture | HTMLCanvasElement): Pixels;
  /**
   * Reads a storage buffer back from its data texture, as it is at this point of the recording
   * (`buffer.read()` would read back too, but the recording can't answer `readPixels`)
   */
  readBuffer<T>(buffer: { read(): Promise<T> }): BufferContents<T>;
  /** Replays everything recorded so far, and fills in the pixels read */
  run(): ReplayResult;
}

export function createReplay({ width = 1, height = 1 } = {}): Replay {
  const { constants, methods } = getWebGLInterface();
  const calls: Call[] = [];
  const reads: PendingRead[] = [];
  let nextId = 1;

  const record = (method: string, args: unknown[], result?: Handle) => {
    calls.push(result ? [method, args.map(encode), result.id] : [method, args.map(encode)]);
    return result;
  };

  const handle = () => new Handle(nextId++);

  // The canvas of the root's context. Its size is set before drawing to the canvas of a context.
  let size: [number, number] = [width, height];
  const offscreen = {
    get width() {
      return size[0];
    },
    set width(value: number) {
      size = [value, size[1]];
      record('#canvasSize', size);
    },
    get height() {
      return size[1];
    },
    set height(value: number) {
      size = [size[0], value];
      record('#canvasSize', size);
    },
    transferToImageBitmap: () => record('#transferToImageBitmap', [], handle()),
    getContext: () => gl,
  };

  const answers: Record<string, (...args: unknown[]) => unknown> = {
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getShaderInfoLog: () => '',
    getProgramInfoLog: () => '',
    checkFramebufferStatus: () => constants.FRAMEBUFFER_COMPLETE,
    isContextLost: () => false,
    getError: () => constants.NO_ERROR,
  };

  // The extensions SwiftShader has. The root's behavior depends on whether it gets them.
  const extensions: Record<string, Record<string, number>> = {
    EXT_color_buffer_float: {},
    EXT_color_buffer_half_float: {},
    OES_texture_float_linear: {},
    EXT_float_blend: {},
  };

  const recorders = new Map<string, (...args: unknown[]) => unknown>();
  for (const method of methods) {
    recorders.set(method, (...args: unknown[]) => {
      if (method === 'getExtension') {
        const name = args[0] as string;
        const extension = extensions[name];
        if (extension === undefined) return null;
        record(method, args);
        return extension;
      }
      const answer = answers[method];
      if (answer !== undefined) {
        record(method, args);
        return answer(...args);
      }
      if (method.startsWith('create') || method === 'getUniformLocation') {
        return record(method, args, handle());
      }
      if (method.startsWith('get') || method.startsWith('is')) {
        throw new Error(`The recording WebGL context can't answer '${method}' before the replay.`);
      }
      record(method, args);
      return undefined;
    });
  }

  const gl = new Proxy(
    {},
    {
      get(_target, key) {
        if (typeof key !== 'string') return undefined;
        if (key === 'canvas') return offscreen;
        if (key in constants) return constants[key];
        return recorders.get(key);
      },
    },
  ) as WebGL2RenderingContext;

  const canvases = new Map<object, number>();

  function pendingRead(width: number, height: number, flipY: boolean, float: boolean): Pixels {
    let pixels: number[] | undefined;
    const at = (x: number, y: number): [number, number, number, number] => {
      if (pixels === undefined) {
        throw new Error('The pixels are only known once the recording has been replayed.');
      }
      if (x < 0 || y < 0 || x >= width || y >= height) {
        throw new Error(`(${x}, ${y}) is outside of the ${width}x${height} image.`);
      }
      const row = flipY ? height - 1 - y : y;
      const start = (row * width + x) * 4;
      return pixels.slice(start, start + 4) as [number, number, number, number];
    };
    const read: Pixels & PendingRead = {
      width,
      height,
      at,
      normalized: (x, y) =>
        at(x, y).map((v) => (float ? v : v / 255)) as [number, number, number, number],
      fill(data) {
        pixels = data;
      },
    };
    reads.push(read);
    return read;
  }

  return {
    gl,

    createCanvas(width, height) {
      const id = nextId++;
      const canvas = {
        width,
        height,
        getContext: (type: string) =>
          type === 'bitmaprenderer'
            ? {
                transferFromImageBitmap: (bitmap: Handle) =>
                  record('#present', [id, bitmap, canvas.width, canvas.height]),
              }
            : null,
      };
      canvases.set(canvas, id);
      return canvas as unknown as HTMLCanvasElement;
    },

    read(target) {
      const canvas = canvases.get(target);
      if (canvas !== undefined) {
        const { width, height } = target as HTMLCanvasElement;
        record('#readCanvas', [canvas]);
        return pendingRead(width, height, false, false);
      }
      const texture = target as unknown as {
        raw: Handle;
        width: number;
        height: number;
        props: { format: string };
        needsYFlipWhenSampling: boolean;
      };
      const float = /16float|32float/.test(texture.props.format);
      record('#readTexture', [texture.raw, texture.width, texture.height, float]);
      // What WebGL rendered is stored bottom-up, what was uploaded is top-down
      return pendingRead(texture.width, texture.height, texture.needsYFlipWhenSampling, float);
    },

    readBuffer<T>(view: { read(): Promise<T> }) {
      const target = view as unknown as DataTextureOwner;
      const buffer = target.buffer ?? target;
      if (buffer.dataTexture === undefined || buffer.dataTextureSize === undefined) {
        throw new Error(
          'Only buffers made by the WebGL root, read on the GPU before, can be read back.',
        );
      }
      const [width, height] = buffer.dataTextureSize;
      record('#readUintTexture', [buffer.dataTexture, width, height]);
      let value: T | undefined;
      let filled = false;
      reads.push({
        fill(data) {
          const bytes = new Uint8Array(new Uint32Array(data).buffer);
          const size = Math.ceil(d.sizeOf(buffer.dataType) / 4) * 4;
          value = readFromArrayBuffer(bytes.slice(0, size).buffer, buffer.dataType) as T;
          filled = true;
        },
      });
      return {
        get value(): T {
          if (!filled)
            throw new Error('The buffer is only known once the recording has been replayed.');
          return value as T;
        },
      };
    },

    run() {
      const done = reads.length;
      const result = runPage(binary as string, replayPage(width, height, calls)) as {
        errors: string[];
        reads: number[][];
      };
      if (result.reads.length !== done) {
        throw new Error(`Expected ${done} reads, the replay made ${result.reads.length}.`);
      }
      result.reads.forEach((data, i) => reads[i]?.fill(data));
      return { errors: result.errors };
    },
  };
}

const replayPage = (
  width: number,
  height: number,
  calls: Call[],
) => `<!doctype html><html><body><script>
const calls = ${JSON.stringify(calls).replaceAll('</', '<\\/')};
const canvas = new OffscreenCanvas(${width}, ${height});
const gl = canvas.getContext('webgl2', { antialias: false, premultipliedAlpha: false, preserveDrawingBuffer: true });
const handles = new Map();
const errors = [];
const reads = [];
const presented = new Map();

function decode(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(decode);
  if ('$h' in value) return handles.get(value.$h);
  if ('$n' in value) return Number(value.$n);
  return new globalThis[value.$t](value.d.map(Number));
}

function readFramebuffer(width, height, float) {
  const data = float ? new Float32Array(width * height * 4) : new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, float ? gl.FLOAT : gl.UNSIGNED_BYTE, data);
  return [...data].map((v) => (Number.isFinite(v) ? v : String(v)));
}

function run() {
  if (!gl) {
    errors.push('No WebGL 2 context');
    return;
  }
  calls.forEach(([method, rawArgs, result], index) => {
    const args = rawArgs.map(decode);
    const where = '#' + index + ' ' + method;
    switch (method) {
      case '#canvasSize':
        canvas.width = args[0];
        canvas.height = args[1];
        return;
      case '#transferToImageBitmap':
        handles.set(result, canvas.transferToImageBitmap());
        return;
      case '#present': {
        const [id, bitmap, width, height] = args;
        const target = new OffscreenCanvas(width, height);
        const ctx = target.getContext('2d');
        ctx.drawImage(bitmap, 0, 0);
        presented.set(id, ctx.getImageData(0, 0, width, height));
        return;
      }
      case '#readCanvas': {
        const image = presented.get(args[0]);
        if (!image) {
          errors.push(where + ': nothing was presented to the canvas');
          reads.push([]);
          return;
        }
        reads.push([...image.data]);
        return;
      }
      case '#readUintTexture': {
        const [texture, width, height] = args;
        const previous = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
        const framebuffer = gl.createFramebuffer();
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        const data = new Uint32Array(width * height * 4);
        gl.readPixels(0, 0, width, height, gl.RGBA_INTEGER, gl.UNSIGNED_INT, data);
        reads.push([...data]);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, previous);
        gl.deleteFramebuffer(framebuffer);
        const error = gl.getError();
        if (error !== gl.NO_ERROR) errors.push(where + ': GL error ' + error + ' while reading the buffer back');
        return;
      }
      case '#readTexture': {
        const [texture, width, height, float] = args;
        // Reading floats back needs it. Asked for only here, so that rendering to float
        // textures depends on the root asking for it.
        if (float) gl.getExtension('EXT_color_buffer_float');
        const previous = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
        const framebuffer = gl.createFramebuffer();
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        reads.push(readFramebuffer(width, height, float));
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, previous);
        gl.deleteFramebuffer(framebuffer);
        const error = gl.getError();
        if (error !== gl.NO_ERROR) errors.push(where + ': GL error ' + error + ' while reading the texture back');
        return;
      }
    }

    const value = gl[method](...args);
    if (result !== undefined) handles.set(result, value);

    if (method === 'compileShader' && !gl.getShaderParameter(args[0], gl.COMPILE_STATUS)) {
      errors.push(where + ': ' + gl.getShaderInfoLog(args[0]) + '\\n' + gl.getShaderSource(args[0]));
    }
    if (method === 'linkProgram' && !gl.getProgramParameter(args[0], gl.LINK_STATUS)) {
      errors.push(where + ': ' + gl.getProgramInfoLog(args[0]));
    }
    if (method === 'checkFramebufferStatus' && value !== gl.FRAMEBUFFER_COMPLETE) {
      errors.push(where + ': framebuffer incomplete (' + value + ')');
    }
    const error = gl.getError();
    if (error !== gl.NO_ERROR) {
      errors.push(where + '(' + JSON.stringify(rawArgs).slice(0, 200) + '): GL error ' + error);
    }
  });
}

try {
  run();
} catch (e) {
  errors.push('Replay threw: ' + (e && e.stack || e));
}
document.body.textContent = JSON.stringify({ errors, reads });
</script></body></html>`;
