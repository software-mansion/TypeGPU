# Contributing

## Reporting Issues and Suggesting Features

If you encounter what you believe is a bug, please
[report an issue](https://github.com/software-mansion/TypeGPU/issues/new). For
suggesting new features, you should first
[start a discussion](https://github.com/software-mansion/TypeGPU/discussions/new/choose)
if one does not already exist. Feel free to also join and comment on
[existing discussions](https://github.com/software-mansion/TypeGPU/discussions).

## Development

To contribute by resolving an open issue or developing a new feature, please
adhere to the following workflow:

1. Fork this repository.
2. Create a new feature branch from the `main` branch.
3. **(tip)** Run the `pnpm dev` to start a local dev-server for the
   docs/examples/benchmarking app
4. If your PR introduces a breaking change, add a section to the next minor
   version's draft [migration guide](apps/typegpu-docs/src/content/docs/migrations/)
   in the same PR. Explain who needs to update their code and how. Include a
   short before-and-after diff where useful.
5. Stage your changes and commit them. We recommend following the
   [Conventional Commit Specification](https://www.conventionalcommits.org/en/v1.0.0/)
   for commit messages.
6. Make sure all the tests pass when running `pnpm test`.
7. Submit the PR for review.

After your pull request is submitted, we will review it at as soon as possible.
We may suggest changes or request additional improvements, so please enable
[Allow edits from maintainers](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/proposing-changes-to-your-work-with-pull-requests/creating-a-pull-request-from-a-fork)
on your PR.

## Release Checklist

1. Create new branch, update version string in package.json, run `pnpm install`
   - When bumping `typegpu` to a new `0.x` minor version, review that version's
     migration guide, remove `draft: true` and add it at the top of the
     Migrations sidebar in [astro.config.mjs](apps/typegpu-docs/astro.config.mjs).
   - In the same minor version bump, create a draft for the **next** minor
     version in [migrations](apps/typegpu-docs/src/content/docs/migrations/).
     For example, when releasing `0.13.0`, create `0-14.mdx` with the title
     `Migrating to 0.14` and `draft: true` in the frontmatter. Leave it out of
     the sidebar so PRs can add migration notes before the release.
2. Take the Continuous Release build and test the changes on StackBlitz
   (optional)
3. Merge to main
4. Prepare the package for publishing

```bash
cd packages/typegpu
pnpm publish --dry-run # (if alpha, --tag alpha)
```

5. If everything looks okay, then `pnpm publish` (if alpha, `--tag alpha`)

> **Tip:** If you already know all prepublish checks pass (tests, types, publish tag validation), you can skip them to speed up
> publishing:
>
> ```bash
> SKIP_TESTS=true pnpm publish # (if alpha, --tag alpha)
> ```

6. Rebase _release_ branch on _main_
7. Generate and edit release notes on GitHub
8. Run `npx automd@latest`
