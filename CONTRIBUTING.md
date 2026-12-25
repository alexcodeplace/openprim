# Contributing

Run `pnpm gate` to check the workspace. Add a Changeset for changes that affect a published package. Select the affected packages and describe the change from the consumer’s perspective.

Give every package a `homepage` of `https://openprim.net/packages/<name>` and at least 6 `keywords` that people search npm for.

Run `pnpm gen:registry` after changing package descriptions, exports or dependency declarations. It also writes the package list in the README. The package versioning command refreshes the registry when applying Changesets.

Use typed inputs, outputs, and errors at package boundaries. Keep application policy in the host application and provider configuration in adapters. Include tests for behavior changes, including invalid inputs and failures where applicable.

Use reserved domains such as `example.com`, `example.test`, and `example.invalid` in examples and fixtures. Use infrastructure and credentials you control for deployment tests.

Report security problems by email, as [SECURITY.md](SECURITY.md) says, and not in an issue or a pull request.

## npm releases

1. Run `pnpm changeset:version` on a branch, and open a pull request with the result.
2. Merge it. When the checks on `main` pass, the `release` job of [checks.yml](.github/workflows/checks.yml) publishes every version that npm doesn't have yet. It tags each package as `@openprim/<name>@<version>` and writes a [GitHub release](https://github.com/openprim/openprim/releases).

A release has to include every waiting Changeset. If one was merged in the meantime, the `pack` job stops and names it.

If a job stops halfway, run it again. It continues where it stopped. When GitHub refuses the release because a workflow file has changed since, the next push to `main` completes it.

npm trusts that job, so nobody types a token or a code. It adds provenance, which shows on npm which commit a version was built from.

### A new package

npm can only trust a workflow for a package that exists. Before you merge a new package, publish its first version by hand, with an npm account that has write access to `@openprim`. Then let npm trust the workflow. npm forgets this unless an automatic release of the package follows within two days.

```sh
pnpm install && pnpm run build
cd packages/<name>
pnpm publish --access public --publish-branch <your branch>
npm trust github @openprim/<name> --repo openprim/openprim --file checks.yml --allow-publish
```

### A security fix

Build it and publish it by hand from a private checkout before its commit is public, then merge the commit here. The `release` job sees that npm has the version and only adds the tag and the release.

## Dependency updates

[Dependabot](.github/dependabot.yml) opens one pull request a week for minor and patch updates of npm packages. It merges itself when the checks pass, and the next push to `main` checks the result again.

Major versions, updates of GitHub Actions and the packages under `exclude-patterns` wait for a person. Add a Changeset when one of them changes the `dependencies` or `peerDependencies` of a published package. When you give a published package an exact or 0.x range, add it to `exclude-patterns`.
