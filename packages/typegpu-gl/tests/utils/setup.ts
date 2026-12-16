import { afterAll, expect } from 'vitest';
import { glslTarget } from '../../src/index.ts';
import { compileRecorded, recordDeclarations } from './glslCompiler.ts';

// Everything `tgpu.resolve(..., glOptions())` produces gets compiled at the end of each file
const flatten = glslTarget.flatten;
(glslTarget as { flatten: typeof flatten }).flatten = (module, state) => {
  const result = flatten(module, state);
  recordDeclarations(result.code, state.scope ?? state);
  return result;
};

afterAll(() => {
  const failures = compileRecorded();
  if (failures === undefined) {
    console.warn('No WebGL 2 implementation found, the generated GLSL was not compiled.');
    return;
  }
  expect(failures).toEqual([]);
});
