// Uses TypeGPU next to a plain function, so importing the latter would bring TypeGPU along
import { tgpu, d } from 'typegpu';

export const helperLayout = tgpu.bindGroupLayout({ value: { uniform: d.f32 } });

const half = (value: number) => value / 2;

export function halves(values: number[]) {
  return values.map((value) => half(value));
}
