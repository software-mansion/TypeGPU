import ecTwoSlash from 'expressive-code-twoslash';
import ts from 'typescript';

/** @type {import('@astrojs/starlight/expressive-code').StarlightExpressiveCodeOptions} */
export default {
  plugins: [
    ecTwoSlash({
      twoslashOptions: {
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
