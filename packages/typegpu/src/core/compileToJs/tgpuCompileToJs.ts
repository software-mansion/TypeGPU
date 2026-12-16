import { mat2x2f, mat3x3f, mat4x4f } from '../../data/matrix.ts';
import {
  vec2b,
  vec2f,
  vec2h,
  vec2i,
  vec2u,
  vec3b,
  vec3f,
  vec3h,
  vec3i,
  vec3u,
  vec4b,
  vec4f,
  vec4h,
  vec4i,
  vec4u,
} from '../../data/vector.ts';
import { getName } from '../../shared/meta.ts';
import type { AnyFn, InferImplSchema } from '../function/fnTypes.ts';
import { isGenericFn, isTgpuFn, type TgpuFn } from '../function/tgpuFn.ts';
import { resolveToIR } from '../resolve/tgpuResolve.ts';
import { compileJs, type Boundary } from '../../wgsir/flattenJs.ts';
import * as wgsir from '../../wgsir/index.ts';
import { lowerRaw } from '../../wgsir/parseWgsl.ts';

export interface CompileToJsOptions {
  /**
   * Rounds the result of every `f32` operation to 32 bits, the way the GPU computes.
   * With `false`, `f32` arithmetic runs on JS doubles (faster, but results can differ from
   * the GPU's in the last bits). Integer arithmetic always wraps like it does in WGSL.
   * @default true
   */
  exactF32?: boolean;
  /**
   * How vectors and matrices cross the boundary of the compiled function.
   * - `'typegpu'`: arguments and results are TypeGPU instances (`d.vec3f(...)`, `d.mat4x4f(...)`),
   *   just like when calling the function directly. Every vector or matrix in the result is a new
   *   instance, which costs about as much as a small function body. Vector arguments can also be
   *   plain arrays.
   * - `'arrays'`: arguments are arrays or typed arrays, and results are plain arrays. Matrices are
   *   flat, column-major, without padding (a `mat3x3f` is 9 numbers). The fastest option, as long
   *   as the arguments aren't TypeGPU instances (reading those by index is slow).
   * @default 'typegpu'
   */
  vectors?: 'typegpu' | 'arrays';
}

const typegpuSchemas = {
  vec2f,
  vec3f,
  vec4f,
  vec2h,
  vec3h,
  vec4h,
  vec2i,
  vec3i,
  vec4i,
  vec2u,
  vec3u,
  vec4u,
  vec2b,
  vec3b,
  vec4b,
  mat2x2f,
  mat3x3f,
  mat4x4f,
};

type VectorFactory = (...lanes: unknown[]) => unknown;

let typegpuFactories: Record<string, VectorFactory> | undefined;

function typegpuKey(type: wgsir.VectorTypeNode | wgsir.MatrixTypeNode): string | undefined {
  const suffix = { [wgsir.f32]: 'f', [wgsir.f16]: 'h', [wgsir.i32]: 'i', [wgsir.u32]: 'u' }[
    type[1] as number
  ];
  if (wgsir.isVectorType(type)) {
    return `vec${type[0] - wgsir.vec2Kind + 2}${type[1] === wgsir.bool ? 'b' : suffix}`;
  }
  // TypeGPU only has square matrices of f32
  const columns = Math.floor((type[0] - wgsir.mat2x2Kind) / 3) + 2;
  const rows = ((type[0] - wgsir.mat2x2Kind) % 3) + 2;
  return columns === rows && type[1] === wgsir.f32 ? `mat${columns}x${rows}f` : undefined;
}

/**
 * Creates vectors without running their constructor, which casts every component through the
 * element schema and costs more than the rest of a small compiled function. The lanes coming out
 * of the JS target already have the right type. If the shortcut doesn't produce the same object
 * as the constructor (e.g. the vector classes changed), it falls back to the constructor.
 */
function vectorFactory(Class: new (...lanes: unknown[]) => unknown): VectorFactory {
  const reference = new Class(1, 2, 3, 4) as unknown[] & Record<string, unknown>;
  const n = reference.length;
  const fields = Array.from({ length: n }, (_, i) => `e${i}`);
  // One function per class, so that the property stores stay monomorphic. The compiled function
  // itself is made with `new Function` too, so this doesn't add a requirement.
  // oxlint-disable-next-line typescript-eslint/no-implied-eval
  const fast = new Function(
    'Class',
    `return (${fields.join(', ')}) => {
      const v = Reflect.construct(Array, [${n}], Class);
      ${fields.map((f) => `v.${f} = ${f};`).join(' ')}
      return v;
    };`,
  )(Class) as VectorFactory;

  const candidate = fast(...reference) as unknown[] & Record<string, unknown>;
  const same =
    Object.getPrototypeOf(candidate) === Object.getPrototypeOf(reference) &&
    candidate.length === n &&
    JSON.stringify(Object.keys(candidate)) === JSON.stringify(Object.keys(reference)) &&
    reference.every((x, i) => candidate[i] === x && candidate[`e${i}`] === x);

  return same ? fast : (...lanes) => new Class(...lanes);
}

/**
 * Vectors and matrices cross the boundary as TypeGPU instances. The classes are taken from
 * instances, and only once a function is compiled, so that importing this module costs nothing.
 */
function typegpuBoundary(exact: boolean): Boundary & { host: unknown } {
  typegpuFactories ??= Object.fromEntries(
    Object.entries(typegpuSchemas).map(([key, schema]) => {
      const Class = schema().constructor as new (...lanes: unknown[]) => unknown;
      return [
        key,
        key.startsWith('mat') ? (...lanes: unknown[]) => new Class(...lanes) : vectorFactory(Class),
      ];
    }),
  );

  return {
    host: typegpuFactories,
    read(type, arg) {
      // Vector components live in own fields (e0, e1, ...). Their numeric indices and x/y/z/w are
      // getters on the prototype, which V8 handles as slow element accessors. Plain arrays still
      // work, through the fallback. A matrix's numeric indices also include the padding of its
      // columns (a mat3x3f has 12 of them), so its columns are read instead.
      if (wgsir.isVectorType(type)) {
        return Array.from(
          { length: type[0] - wgsir.vec2Kind + 2 },
          (_, i) => `(${arg}.e${i} ?? ${arg}[${i}])`,
        );
      }
      if (typegpuKey(type) === undefined) {
        return undefined;
      }
      const columns = Math.floor((type[0] - wgsir.mat2x2Kind) / 3) + 2;
      const rows = ((type[0] - wgsir.mat2x2Kind) % 3) + 2;
      return Array.from(
        { length: columns * rows },
        (_, i) => `${arg}.columns[${Math.floor(i / rows)}].e${i % rows}`,
      );
    },
    build(type, lanes) {
      const key = typegpuKey(type);
      // Without exactF32, f32 lanes are doubles, but a vec3f only ever holds f32 values
      const values =
        !exact && type[1] === wgsir.f32 ? lanes.map((x) => `Math.fround(${x})`) : lanes;
      return key && `$host.${key}(${values.join(', ')})`;
    },
  };
}

const gpuOnlyBuiltin =
  /^(texture|dpd[xy]|fwidth|workgroupBarrier|storageBarrier|workgroupUniformLoad|subgroup|quad|atomic)/;

function isTextureOrSampler(type: unknown): boolean {
  const kind = Array.isArray(type) ? type[0] : type;
  return (
    typeof kind === 'number' &&
    ((kind >= wgsir.texture1dKind && kind <= wgsir.textureExternal) ||
      (kind >= wgsir.textureStorage1dKind && kind <= wgsir.textureStorage3dKind) ||
      kind === wgsir.sampler ||
      kind === wgsir.samplerComparison)
  );
}

/**
 * Lists everything in the module that can't run on the CPU, so that the error names all of it
 * at once, instead of whatever the JS target happens to reach first.
 */
function findGpuOnlyUses(module: wgsir.Module): string[] {
  const problems = new Set<string>();
  const seen = new Set<unknown>();

  function visit(node: unknown, fnName: string | undefined) {
    if (!Array.isArray(node) || seen.has(node)) {
      return;
    }
    seen.add(node);

    const kind = node[0];
    if (kind === wgsir.fnKind && node.length === 7) {
      fnName = node[2] ?? '<unnamed>';
    } else if (kind === wgsir.builtinCallKind && typeof node[2] === 'string') {
      if (gpuOnlyBuiltin.test(node[2])) {
        problems.add(`calls '${node[2]}' (in '${fnName}')`);
      }
    } else if (kind === wgsir.globalVarKind && node.length === 7) {
      const [, type, name, space] = node;
      if (space === 'handle' || isTextureOrSampler(type)) {
        problems.add(`uses the texture or sampler '${name}'`);
      } else if (space === 'uniform' || space === 'storage' || space === 'immediate') {
        problems.add(`uses the ${space} buffer '${name}'`);
      }
    }

    for (const child of node) {
      visit(child, fnName);
    }
  }

  for (const root of module.roots) {
    visit(root, undefined);
  }
  return [...problems];
}

/**
 * **NOTE: This is an unstable API and may change in the future.**
 *
 * Compiles a TypeGPU function into a plain JS function, with the semantics of WGSL: `f32`
 * arithmetic rounds to 32 bits, integers wrap, `i32` and `u32` division truncates, and so on.
 * The result has the same call signature as the TypeGPU function, but unlike calling the
 * TypeGPU function directly, it doesn't allocate a vector for every intermediate result.
 *
 * Functions implemented in WGSL, functions they call, constants, slots and private variables are
 * all supported. Textures, samplers, derivatives, barriers, atomics and buffers aren't, and
 * functions using them are rejected with an error that names them.
 *
 * Private variables keep their values between calls of the same compiled function.
 *
 * @example
 * const lerp = tgpu.fn([d.vec3f, d.vec3f, d.f32], d.vec3f)((a, b, t) => std.mix(a, b, t));
 * const lerpJs = tgpu['~unstable'].compileToJs(lerp);
 * lerpJs(d.vec3f(0), d.vec3f(2), 0.5); // vec3f(1, 1, 1)
 */
export function compileToJs<ImplSchema extends AnyFn>(
  fn: TgpuFn<ImplSchema>,
  options?: CompileToJsOptions & { vectors?: 'typegpu' },
): InferImplSchema<ImplSchema>;
export function compileToJs(
  fn: TgpuFn,
  options: CompileToJsOptions & { vectors: 'arrays' },
): (...args: unknown[]) => unknown;
export function compileToJs(
  fn: TgpuFn,
  options: CompileToJsOptions = {},
): (...args: unknown[]) => unknown {
  if (!isTgpuFn(fn)) {
    throw new Error(
      isGenericFn(fn)
        ? 'compileToJs needs the argument and return types of the function. Wrap it in a shell, e.g. tgpu.fn([d.f32], d.f32)(myFn)'
        : 'compileToJs expects a function created with tgpu.fn(argTypes, returnType)',
    );
  }

  const name = getName(fn) ?? '<unnamed>';
  let module: wgsir.Module;
  try {
    module = lowerRaw(resolveToIR([fn]));
  } catch (error) {
    throw new Error(
      `compileToJs couldn't generate code for '${name}': ${(error as Error).message}`,
      {
        cause: error,
      },
    );
  }

  const problems = findGpuOnlyUses(module);
  if (problems.length > 0) {
    throw new Error(
      `'${name}' can't run on the CPU, because it ${problems.join(', ')}. compileToJs only supports functions that don't touch GPU resources.`,
    );
  }

  const root = module.roots[0];
  if (root?.[0] !== wgsir.fnKind) {
    throw new Error(`compileToJs couldn't find the function '${name}' in the generated code`);
  }
  const pointerParam = root[3].find((p) => typeof p[1] === 'object' && p[1][0] === wgsir.ptrKind);
  if (pointerParam) {
    throw new Error(
      `'${name}' takes a pointer ('${pointerParam[2]}'), which can't be passed from JS. Call it from another function that takes the value instead.`,
    );
  }

  const exact = options.exactF32 ?? true;
  try {
    return compileJs(module, {
      exactF32: exact,
      ...(options.vectors === 'arrays' ? {} : { boundary: typegpuBoundary(exact) }),
    }).get(root);
  } catch (error) {
    throw new Error(`compileToJs couldn't compile '${name}': ${(error as Error).message}`, {
      cause: error,
    });
  }
}
