import ecTwoSlash from 'expressive-code-twoslash';
import ts from 'typescript';

// Shared between code blocks, so the TypeScript environment is built once instead of per block
const twoslashEnvCache = new Map();

/** @type {import('@astrojs/starlight/expressive-code').StarlightExpressiveCodeOptions} */
export default {
  plugins: [
    ecTwoSlash({
      twoslashOptions: {
        cache: twoslashEnvCache,
        compilerOptions: {
          moduleResolution: ts.ModuleResolutionKind.Bundler,
          strict: true,
          exactOptionalPropertyTypes: true,
        },
        extraFiles: {
          'global.d.ts': `
            /// <reference lib="dom" />
            /// <reference types="@webgpu/types" />
          `,
        },
      },
    }),
  ],
};
