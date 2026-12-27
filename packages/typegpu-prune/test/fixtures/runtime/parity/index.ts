import { tgpu } from 'typegpu';
import { app } from './app.ts';

const { values, state, names, schemas, order } = app(await tgpu.init());

const before = state.get();
state.set(7);

(globalThis as { result?: unknown }).result = {
  values: values(),
  state: [before, state.get(), state.named(), state.namespaced('square'), state.self(state.get)],
  names: [names.c(4), names.generated(), names.globals()],
  schemas: [
    schemas.is(schemas.Particle),
    schemas.copies(),
    schemas.defaults(),
    schemas.vectors(),
    schemas.scalars(),
  ],
  order: order(),
};
