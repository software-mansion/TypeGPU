import { ComptimeResourceAccessError, ExecutionError, GpuOnlyAccessError } from '../errors.ts';
import { getResolutionCtx, inCodegenMode, isInsideTgpuFn } from '../execMode.ts';

/**
 * Whether we're executing JS as part of a resolution (e.g. a `tgpu.lazy` or `tgpu.comptime` body),
 * where values are read on the CPU, and GPU resources can only be referenced.
 */
export function isComptimeExecution(): boolean {
  return getResolutionCtx() !== undefined && !inCodegenMode();
}

/**
 * Throws when a GPU-only resource is read with `.$` outside of shader code.
 *
 * @param resource The resource being read.
 * @param createError Creates the error to throw when not executing at comptime.
 */
export function throwGpuOnlyAccess(resource: object, createError: () => GpuOnlyAccessError): never {
  if (isComptimeExecution()) {
    throw new ComptimeResourceAccessError({
      holder: resource,
      resource,
      insideTgpuFn: isInsideTgpuFn(),
    });
  }
  throw createError();
}

/**
 * Reads `holder.$` at comptime. If it fails because the value comes from a GPU-only resource,
 * the error points at `holder`, since that's what was read. Other errors are passed through.
 *
 * Reads nest (a slot holding an accessor holding a uniform), so the outermost holder is the one
 * the error ends up pointing at.
 */
export function readAtComptime<T>(holder: object, read: () => T): T {
  try {
    return read();
  } catch (error) {
    const comptimeError = findComptimeAccessError(error);
    if (comptimeError && comptimeError === error && comptimeError.holder === holder) {
      // Already points at `holder` (e.g. a resource read directly)
      throw error;
    }
    if (comptimeError) {
      throw new ComptimeResourceAccessError({
        holder,
        resource: comptimeError.resource,
        insideTgpuFn: isInsideTgpuFn(),
        cause: error,
      });
    }
    throw error;
  }
}

/**
 * Writes to `resource.$` at comptime. If it fails because the resource is GPU-only, the error
 * says that it can only be written to in shader code. Other errors are passed through.
 */
export function writeAtComptime(resource: object, write: () => void): void {
  try {
    write();
  } catch (error) {
    if (error instanceof GpuOnlyAccessError) {
      throw new ComptimeResourceAccessError({
        holder: resource,
        resource,
        access: 'write',
        insideTgpuFn: isInsideTgpuFn(),
        cause: error,
      });
    }
    throw error;
  }
}

/**
 * Finds the error raised by reading a GPU-only resource at comptime, either thrown directly, or
 * by a TypeGPU function executed along the way. Errors raised while resolving or computing other
 * items (e.g. a lazy value's body) are not considered, as they are reported by those items.
 */
function findComptimeAccessError(error: unknown): ComptimeResourceAccessError | undefined {
  let current = error;
  while (current instanceof ExecutionError) {
    current = current.cause;
  }
  return current instanceof ComptimeResourceAccessError ? current : undefined;
}
