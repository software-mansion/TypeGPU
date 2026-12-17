import type { Flavor } from 'tsflavor';
import { transform } from './transform.ts';

export default {
  directives: {
    'use gpu'(fn) {
      if (fn.async || fn.generator)
        throw new Error('Shaders must be synchronous and cannot yield.');
      // unplugin-typegpu already handles this directive at build time.
    },
  },
  project(source, { lang }, program) {
    return transform(source, lang, program);
  },
} satisfies Flavor;
