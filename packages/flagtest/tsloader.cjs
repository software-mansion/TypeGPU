const { createRequire } = require('node:module'); const fs = require('node:fs');
const P = __dirname + '/../../node_modules/.pnpm/';
const esbuild = require(require.resolve('esbuild', { paths: [P + fs.readdirSync(P).find(d => d.startsWith('esbuild@0.25')) + '/node_modules'] }));
module.exports = function (src) { return esbuild.transformSync(src, { loader: 'ts', format: 'esm', target: 'es2022' }).code; };
