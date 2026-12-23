import { type } from 'arktype';
import { readPackageJSON } from 'pkg-types';

const PublishTags = ['alpha', 'beta', 'rc', 'nightly'] as const;

const PublishTag = type.or('undefined', ...PublishTags.map((tag) => `"${tag}"` as const));

const packageJSON = await readPackageJSON();
const chosenPublishTag = PublishTag.assert(process.env.pnpm_config_tag);

export function verifyPublishTag() {
  let tagVerified = false;
  for (const tag of PublishTags) {
    if (new RegExp(`-${tag}[.-]`).test(packageJSON.version ?? '')) {
      if (tag !== chosenPublishTag) {
        throw new Error(
          `Publishing under a mismatched tag "${chosenPublishTag}" for version ${packageJSON.version}. Use pnpm_config_tag=${tag} pnpm publish`,
        );
      }

      tagVerified = true;
      break;
    }
  }

  if (!tagVerified && chosenPublishTag !== undefined) {
    throw new Error(
      `Publishing under a mismatched tag "${chosenPublishTag}" for version ${packageJSON.version}.`,
    );
  }
}
