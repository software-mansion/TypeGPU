import type { Flavor } from './index.ts';

// A syntactic expression macro for exercising the same host as TypeGPU.
export default {
  macros: {
    sourceLine(call, { source }) {
      if (call.arguments.length) throw new Error('sourceLine() takes no arguments.');
      return String(source.slice(0, call.start).split(/\r\n|[\r\n\u2028\u2029]/).length);
    },
  },
} satisfies Flavor;
