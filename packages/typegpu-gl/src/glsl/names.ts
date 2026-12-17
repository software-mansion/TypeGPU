/**
 * Keywords and reserved words of GLSL ES 3.00 (section 3.7 of the spec), plus the reserved words
 * of later versions, so shaders keep compiling on drivers that are less strict about the version.
 */
const keywords = `const uniform layout centroid flat smooth break continue do for while switch case default
if else in out inout float int void bool true false invariant discard return mat2 mat3 mat4 mat2x2
mat2x3 mat2x4 mat3x2 mat3x3 mat3x4 mat4x2 mat4x3 mat4x4 vec2 vec3 vec4 ivec2 ivec3 ivec4 bvec2 bvec3
bvec4 uint uvec2 uvec3 uvec4 lowp mediump highp precision sampler2D sampler3D samplerCube
sampler2DShadow samplerCubeShadow sampler2DArray sampler2DArrayShadow isampler2D isampler3D
isamplerCube isampler2DArray usampler2D usampler3D usamplerCube usampler2DArray struct attribute
varying coherent volatile restrict readonly writeonly resource atomic_uint noperspective patch sample
subroutine common partition active asm class union enum typedef template this goto inline noinline
public static extern external interface long short double half fixed unsigned superp input output
hvec2 hvec3 hvec4 dvec2 dvec3 dvec4 fvec2 fvec3 fvec4 sampler3DRect filter image1D image2D image3D
imageCube iimage1D iimage2D iimage3D iimageCube uimage1D uimage2D uimage3D uimageCube image1DArray
image2DArray iimage1DArray iimage2DArray uimage1DArray uimage2DArray imageBuffer iimageBuffer
uimageBuffer sampler1D sampler1DShadow sampler1DArray sampler1DArrayShadow isampler1D isampler1DArray
usampler1D usampler1DArray sampler2DRect sampler2DRectShadow isampler2DRect usampler2DRect
samplerBuffer isamplerBuffer usamplerBuffer sampler2DMS isampler2DMS usampler2DMS sampler2DMSArray
isampler2DMSArray usampler2DMSArray sizeof cast namespace using`;

/**
 * Built-in functions of GLSL ES 3.00 (section 8). ES 3.00 forbids redeclaring or overloading them,
 * so no user declaration may take one of these names.
 */
const builtinFunctions = `radians degrees sin cos tan asin acos atan sinh cosh tanh asinh acosh atanh
pow exp log exp2 log2 sqrt inversesqrt abs sign floor trunc round roundEven ceil fract mod min max
clamp mix step smoothstep isnan isinf floatBitsToInt floatBitsToUint intBitsToFloat uintBitsToFloat
packSnorm2x16 unpackSnorm2x16 packUnorm2x16 unpackUnorm2x16 packHalf2x16 unpackHalf2x16 length
distance dot cross normalize faceforward reflect refract matrixCompMult outerProduct transpose
determinant inverse lessThan lessThanEqual greaterThan greaterThanEqual equal notEqual any all not
textureSize texture textureProj textureLod textureOffset texelFetch texelFetchOffset
textureProjOffset textureLodOffset textureProjLod textureProjLodOffset textureGrad
textureGradOffset textureProjGrad textureProjGradOffset dFdx dFdy fwidth`;

const reserved = new Set([...keywords.split(/\s+/), ...builtinFunctions.split(/\s+/)]);

/**
 * Whether an identifier can't be declared in GLSL ES 3.00. Besides keywords and built-in
 * functions, names starting with `gl_` and names containing `__` are reserved.
 */
export function isReservedInGlsl(name: string): boolean {
  return reserved.has(name) || name.startsWith('gl_') || name.includes('__');
}

/** A GLSL identifier made from a name hint: ASCII letters, digits and single underscores */
export function glslBase(hint: string | undefined): string {
  if (hint === undefined) {
    return 'item';
  }
  if (hint.startsWith('gl_')) {
    throw new Error(`Identifiers starting with 'gl_' are reserved in GLSL ('${hint}')`);
  }
  let base = hint.replace(/[^A-Za-z0-9_]/g, '_').replace(/_{2,}/g, '_');
  if (base === '' || base === '_') {
    return 'item';
  }
  if (/^[0-9]/.test(base)) {
    base = `_${base}`;
  }
  return base;
}
