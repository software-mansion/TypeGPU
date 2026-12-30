import type { d, TgpuUniform } from 'typegpu';

/** Replace the whole value through this handle; direct buffer writes aren't tracked. */
export function getSharedValue<T extends d.BaseData>(uniform: TgpuUniform<T>, initial: d.Infer<T>) {
  let current = initial;
  uniform.write(initial);

  return {
    get value(): Readonly<d.Infer<T>> {
      return current;
    },
    set value(next: d.Infer<T>) {
      uniform.write(next);
      current = next;
    },
  };
}
