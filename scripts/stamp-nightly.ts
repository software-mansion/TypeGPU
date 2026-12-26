#!/usr/bin/env bun

import { $ } from 'bun';
import { join } from 'node:path';
import { getPackages } from './_utils.ts';

async function main() {
  const packages = (await getPackages()).filter((pkg) => !pkg.private);

  // Stamped from the last commit that touched public packages, so `publish.ts` skips unchanged nights
  const paths = [...packages.map((pkg) => pkg.dir), 'pnpm-workspace.yaml'];
  const log =
    await $`TZ=UTC git log -1 --first-parent --abbrev=9 --date=format-local:%Y%m%d%H%M%S --format=%cd-%h -- ${paths}`.text();
  const stamp = log.trim();

  for (const { dir, version } of packages) {
    const [major, minor] = version.split('.');
    const nightlyVersion = `${major}.${Number(minor) + 1}.0-nightly-${stamp}`;

    const manifest = Bun.file(join(dir, 'package.json'));
    const source = await manifest.text();
    await manifest.write(
      source.replace(`"version": "${version}"`, `"version": "${nightlyVersion}"`),
    );
  }
}

await main();
