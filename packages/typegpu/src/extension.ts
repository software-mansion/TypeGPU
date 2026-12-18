import { DEV } from './shared/env.ts';
import { getName } from './shared/meta.ts';

// #region Shared usage extensions

export interface StorageFlag {
  usableAsStorage: true;
}

/**
 * @category Errors
 */
export class NotStorageError extends Error {
  constructor(value: object) {
    super(
      `Resource '${
        getName(value) ?? '<unnamed>'
      }' cannot be bound as 'storage'.${DEV ? " Use .$usage('storage') to allow it." : ''}`,
    );

    // Set the prototype explicitly.
    Object.setPrototypeOf(this, NotStorageError.prototype);
  }
}

// #endregion
