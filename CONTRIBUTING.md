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

If the job stops halfway, run it again. It continues where it stopped.

npm trusts that job, so nobody types a token or a code. It adds provenance, which shows on npm which commit a version was built from.

### A new package

npm can only trust a workflow for a package that exists. Publish the first version by hand from its folder, with an npm account that has write access to `@openprim`, and then let npm trust the workflow. The first automatic release has to follow within two days, or npm forgets the setting.

```sh
pnpm publish --access public
npm trust github @openprim/<name> --repo openprim/openprim --file checks.yml --allow-publish
```

### A security fix

Publish it by hand from a private checkout before its commit is public, then merge the commit here. The `release` job sees that npm has the version and only adds the tag and the release.

## Dependency updates

[Dependabot](.github/dependabot.yml) opens one pull request a week for minor and patch updates of npm packages. It merges itself when the checks pass. Look at major versions and at updates of GitHub Actions yourself. Add a Changeset when an update changes the `dependencies` or `peerDependencies` of a published package.
