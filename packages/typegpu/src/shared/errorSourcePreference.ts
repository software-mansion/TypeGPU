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
