// Import just the hook and validator. Loading the whole internal API here would initialize
// TypeGPU before test files can install their mocks.
import { INTERNAL_setModuleHook } from '../src/core/resolve/moduleHook.ts';
import { assertValidModule } from '../src/wgsir/meta.ts';

INTERNAL_setModuleHook(assertValidModule);
