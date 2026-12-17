import { WebGLFallbackUnsupportedError } from './errors.ts';
import { WebGLTextureImpl, type WebGLTextureRenderView } from './webglTexture.ts';

type Canvas = HTMLCanvasElement | OffscreenCanvas;

const COPY_VERTEX_SHADER = `#version 300 es
void main() {
  // A triangle that covers the whole viewport
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

const COPY_FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform highp sampler2D source;
out vec4 color;
void main() {
  // Rendered textures store the top row first, GL's window Y points up
  ivec2 texel = ivec2(gl_FragCoord.xy);
  color = texelFetch(source, ivec2(texel.x, textureSize(source, 0).y - 1 - texel.y), 0);
}`;

interface CanvasTarget {
  readonly texture: WebGLTextureImpl;
  readonly view: WebGLTextureRenderView;
}

/**
 * Canvases can't be rendered into directly: nothing can be attached to the default
 * framebuffer, so depth textures, multiple render targets and depth pre-passes wouldn't
 * work with them. Instead, every canvas gets a hidden color texture of its size, which
 * passes render into like into any other texture, and which gets copied into the default
 * framebuffer of the context's canvas when presenting. When that's the target canvas
 * itself, the browser then presents it as it does for any WebGL canvas. Otherwise, the
 * context belongs to an `OffscreenCanvas`, and the result is transferred onto the target
 * canvas.
 *
 * Presenting is deferred to a microtask, so that every draw recorded in one synchronous
 * block of code (like a `requestAnimationFrame` callback) lands in one image. The hidden
 * textures keep their contents after being presented, so passes that load what earlier
 * ones drew (`loadOp: 'load'`) see them even across an `await`, or after drawing into
 * other canvases.
 *
 * Every root created with the same WebGL context shares one drawing buffer, so they
 * also share one presenter (see {@link CanvasPresenter.for}).
 */
export class CanvasPresenter {
  static readonly #presenters = new WeakMap<Canvas, CanvasPresenter>();

  /**
   * Returns the presenter of the drawing buffer that `gl` renders into.
   */
  static for(gl: WebGL2RenderingContext): CanvasPresenter {
    let presenter = CanvasPresenter.#presenters.get(gl.canvas);
    if (!presenter) {
      presenter = new CanvasPresenter(gl);
      CanvasPresenter.#presenters.set(gl.canvas, presenter);
    }
    return presenter;
  }

  readonly #gl: WebGL2RenderingContext;
  /** The canvas of the WebGL context */
  readonly #glCanvas: Canvas;
  readonly #bitmapContexts = new WeakMap<Canvas, ImageBitmapRenderingContext>();
  readonly #targets = new Map<Canvas, CanvasTarget>();
  readonly #pending = new Set<Canvas>();
  #copyProgram: { program: WebGLProgram; source: WebGLUniformLocation | null } | null = null;

  private constructor(gl: WebGL2RenderingContext) {
    this.#gl = gl;
    this.#glCanvas = gl.canvas;
  }

  /**
   * Acquires the context used to present onto `canvas`. Called when the canvas gets
   * configured, so that a canvas that can't be presented onto fails right away, rather
   * than in a microtask, where the error couldn't be caught.
   */
  register(canvas: Canvas): void {
    if (canvas === this.#glCanvas) {
      this.#assertNotMixingCanvases(true);
      return;
    }
    if (this.#bitmapContexts.has(canvas)) {
      return;
    }
    this.#assertNotMixingCanvases(false);
    const bitmapCtx = canvas.getContext('bitmaprenderer');
    if (!bitmapCtx) {
      throw new Error(
        "Could not get a 'bitmaprenderer' context of the target canvas. The WebGL fallback presents through it, so the canvas cannot have another type of context.",
      );
    }
    this.#bitmapContexts.set(canvas, bitmapCtx);
  }

  #usesGlCanvas = false;
  #usesOtherCanvases = false;

  /**
   * Presenting onto another canvas takes away the drawing buffer of the context's own
   * canvas (and resizing it for another canvas clears it), so a root can only do one.
   */
  #assertNotMixingCanvases(glCanvas: boolean): void {
    if (glCanvas ? this.#usesOtherCanvases : this.#usesGlCanvas) {
      throw new WebGLFallbackUnsupportedError(
        'rendering into both the canvas of the WebGL context and other canvases',
        "presenting onto other canvases takes the context canvas' drawing buffer away",
      );
    }
    if (glCanvas) {
      this.#usesGlCanvas = true;
    } else {
      this.#usesOtherCanvases = true;
    }
  }

  /**
   * Returns the view of the hidden texture that passes drawing into `canvas` render into.
   * It's recreated whenever the canvas changes size, like the textures a WebGPU canvas
   * context hands out.
   */
  beginDraw(canvas: Canvas): WebGLTextureRenderView {
    const width = Math.max(1, canvas.width);
    const height = Math.max(1, canvas.height);
    const existing = this.#targets.get(canvas);
    if (existing && existing.texture.width === width && existing.texture.height === height) {
      return existing.view;
    }

    // Releases the framebuffers and implicit depth buffers that use the old texture
    existing?.texture.destroy();
    const texture = new WebGLTextureImpl(this.#gl, {
      size: [width, height],
      format: 'rgba8unorm',
    }).$usage('render');
    const view = texture.renderView;
    this.#targets.set(canvas, { texture, view });
    return view;
  }

  /**
   * Schedules presenting what was drawn into `canvas`.
   */
  endDraw(canvas: Canvas): void {
    if (this.#pending.size === 0) {
      queueMicrotask(() => this.flush());
    }
    this.#pending.add(canvas);
  }

  /**
   * Presents every pending canvas right away.
   */
  flush(): void {
    const pending = [...this.#pending];
    this.#pending.clear();
    if (this.#gl.isContextLost()) {
      // Nothing to present, the canvases keep their last image until it gets restored
      return;
    }

    for (const canvas of pending) {
      const target = this.#targets.get(canvas);
      // `transferToImageBitmap()` throws for an empty drawing buffer
      if (!target || canvas.width === 0 || canvas.height === 0) continue;

      if (canvas === this.#glCanvas) {
        // The browser presents the default framebuffer
        this.#copyToDrawingBuffer(target.texture);
        continue;
      }

      // Resizing clears the drawing buffer, which is about to be overwritten anyway
      const offscreen = this.#glCanvas as OffscreenCanvas;
      if (offscreen.width !== target.texture.width) {
        offscreen.width = target.texture.width;
      }
      if (offscreen.height !== target.texture.height) {
        offscreen.height = target.texture.height;
      }
      this.#copyToDrawingBuffer(target.texture);

      this.register(canvas);
      // oxlint-disable-next-line typescript/no-non-null-assertion -- registered above
      this.#bitmapContexts.get(canvas)!.transferFromImageBitmap(offscreen.transferToImageBitmap());
    }
  }

  /**
   * Draws `texture` into the default framebuffer. A draw rather than `blitFramebuffer`,
   * since the default framebuffer is multisampled when the context has antialiasing on
   * (the default), and WebGL 2 can't blit into multisampled framebuffers. Pipelines set
   * all the state they depend on before every draw, so none of it is restored.
   */
  #copyToDrawingBuffer(texture: WebGLTextureImpl): void {
    const gl = this.#gl;
    const copy = this.#getCopyProgram();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, texture.width, texture.height);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.colorMask(true, true, true, true);
    gl.useProgram(copy.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture.raw);
    gl.bindSampler(0, null);
    gl.uniform1i(copy.source, 0);
    gl.bindVertexArray(null);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  #getCopyProgram(): { program: WebGLProgram; source: WebGLUniformLocation | null } {
    if (this.#copyProgram) {
      return this.#copyProgram;
    }
    const gl = this.#gl;
    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type);
      if (!shader) throw new Error('Failed to create WebGL shader');
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      return shader;
    };
    const vertex = compile(gl.VERTEX_SHADER, COPY_VERTEX_SHADER);
    const fragment = compile(gl.FRAGMENT_SHADER, COPY_FRAGMENT_SHADER);
    const program = gl.createProgram();
    if (!program) throw new Error('Failed to create WebGL program');
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program);
      gl.deleteProgram(program);
      throw new Error(`Failed to link the program that presents canvases: ${log}`);
    }
    this.#copyProgram = { program, source: gl.getUniformLocation(program, 'source') };
    return this.#copyProgram;
  }

  /**
   * Presents every pending canvas, then releases the hidden textures and the copy program.
   * They get recreated if another root of the same context draws into a canvas again.
   */
  release(): void {
    this.flush();
    for (const { texture } of this.#targets.values()) {
      texture.destroy();
    }
    this.#targets.clear();
    if (this.#copyProgram) {
      this.#gl.deleteProgram(this.#copyProgram.program);
      this.#copyProgram = null;
    }
  }
}
