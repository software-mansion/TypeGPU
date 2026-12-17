export function required<T>(
  value: T | undefined | null,
  message = 'Missing syntax tree element',
): T {
  if (value == null) throw new Error(message);
  return value;
}
