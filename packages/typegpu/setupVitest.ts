import { setup } from '@ark/attest';
import { fileURLToPath } from 'node:url';
import { type } from 'arktype';

const truthyString = type('"0"|"1"|"true"|"false"').pipe.try(
  (value) => value === '1' || value === 'true',
);

const ProcessEnvType = type({
  'ENABLE_ATTEST?': type.or(truthyString, 'undefined'),
});

const env = ProcessEnvType.assert(process.env);

export default () => {
  return setup({
    formatCmd: 'pnpm fix',
    // Only this package's tests use attest, so there's no need to type-check the whole repo
    tsconfig: fileURLToPath(new URL('tsconfig.json', import.meta.url)),
    // Skipping type tests by default
    skipTypes: !env.ENABLE_ATTEST,
  });
};
