declare const process: { env: { NODE_ENV?: string | undefined } };

/**
 * This can be used to branch functionality between "dev" and "prod" modes, so that our
 * library can omit doing unnecessary work once it's out in the wild.
 *
 * `true` when running in development or in tests, since tests should exercise the same
 * checks and warnings that developers see.
 *
 * Even though the value of this constant uses Node.js specific APIs, pretty much every
 * bundler replaces `process.env.NODE_ENV` with either `development` or `production`
 */
export const DEV = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';

/**
 * `true` only when running in tests. Prefer `DEV` unless the behavior is specific to tests.
 */
export const TEST = process.env.NODE_ENV === 'test';

/**
 * If source maps are available, locations are included in error messages in
 * accordance to this variable. Use {@link setGlobalErrorSourcePreference} to
 * change it.
 */
export let ERROR_SOURCE_PREFERENCE: ErrorSourcePreference = 'filepath-and-location';

export type ErrorSourcePreference =
  | 'none'
  | 'filename'
  | 'filepath'
  | 'filename-and-location'
  | 'filepath-and-location';

/**
 * Controls how source locations are included in resolution error messages.
 * Defaults to `'filepath-and-location'`.
 * Not relevant when `unstable_sourceMaps` is not enabled in `unplugin-typegpu`.
 *
 * @returns The previous preference, useful for restoring it later.
 */
export function setGlobalErrorSourcePreference(
  preference: ErrorSourcePreference,
): ErrorSourcePreference {
  const previous = ERROR_SOURCE_PREFERENCE;
  ERROR_SOURCE_PREFERENCE = preference;
  return previous;
}
