# Releasing the CLI

A release of `rattlebell` to npm and to the Homebrew tap, in this order. A tag publishes to npm through the workflow `Publish CLI`, `.github/workflows/publish-cli.yml`; the publish by hand stays as the fallback.

## Once: the trusted publisher

npm takes the version from the workflow through trusted publishing, with no npm token stored anywhere. In the settings of the package `rattlebell` on npmjs.com, under Trusted Publisher, add a publisher of the kind GitHub Actions with these values:

| Field                | Value                                            |
| -------------------- | ------------------------------------------------ |
| Organization or user | `rattlebell`                                     |
| Repository           | `rattlebell`                                     |
| Workflow filename    | `publish-cli.yml`                                |
| Environment name     | left empty                                       |
| Allowed actions      | neither `npm publish` nor `npm dist-tag` checked |

`npm stage publish` is always allowed, so the workflow stages each version, and only your approval on npmjs.com, with 2FA, puts it live: a tag alone never publishes. No GitHub environment gates the run, since the approval of the stage is that gate.

npm expires a trusted publisher whose first publish does not come within 2 days of saving it, and with the stage alone allowed, it is open whether the stage or only its approval counts. Push the first tag and approve its stage within 2 days; else delete the expired publisher and add it again.

npm edits no trusted publisher. When the repository is renamed on GitHub or moves to another owner, delete it and add it again with the new names; `repository.url` in `apps/cli/package.json` names the repository too and follows in the same change.

## 1. The version

Set `version` in `apps/cli/package.json` to the new version, and merge it into main through a pull request. `bell --version` prints this field.

When a command was added, removed, or its summary changed, the table of `README.md` follows `bell --help` in the same pull request, since npm shows the README and cannot run the CLI.

## 2. The publish

On main, at the merged commit of the version, from the root of the repository:

```sh
git tag cli-v<version>
git push origin cli-v<version>
```

The tag starts a run of `Publish CLI` under Actions of the repository. It runs `pnpm run check`, checks the tag, and stages the version. Then approve the stage on npmjs.com under Staged Packages, or from a machine logged in with `pnpm login`:

```sh
pnpm stage approve
```

A version with a prerelease part, such as `0.2.0-beta.1`, takes the dist-tag `next`; every other version takes `latest`, which npm installs when no version is named.

The run fails before it packs anything when:

- the tag names another version than `version` in `apps/cli/package.json` at its commit: delete the tag, and tag the commit that holds the version;
- the commit of the tag is not part of main: tag the merged commit on main;
- the version is not written as semver prints it, such as `v0.2.0` or `0.2.0+build.1`: npm publishes neither a leading v nor build metadata, so the version and its tag leave both out;
- npm already holds the version: raise the version through a pull request and tag anew, since nothing publishes over a version npm holds.

A stage that waits for its approval is no version npm holds yet, so the check lets a second run of the same version through. Before you run a failed run again or push its tag again, look under Staged Packages and reject a stage of that version that still waits.

Push one tag at a time. One publish runs at a time, and GitHub keeps one more run waiting: a later tag cancels the waiting run, which then runs again through "Re-run all jobs".

Until the trusted publisher stands, the stage fails: the workflow holds no token to fall back on.

### By hand

When the workflow cannot run, publish from a machine: on main, with a clean tree at the merged commit, from the root of the repository:

```sh
pnpm login
pnpm --filter rattlebell publish --dry-run
pnpm --filter rattlebell publish
```

`pnpm login` runs once per machine. The dry run lists the files of the package: `dist/bell.mjs`, `package.json`, `README.md`, `LICENSE`, and `NOTICE`; nothing else.

### With pnpm

Both ways publish with pnpm, never with `npm publish`:

- pnpm rewrites the `workspace:*` ranges of the dev dependencies into versions; npm leaves them in the published manifest, where nothing outside the workspace resolves them.
- pnpm refuses a publish from a dirty tree, and on a machine from a branch other than main.

The script `prepack` bundles `dist/bell.mjs` anew and copies `LICENSE` and `NOTICE` from the root of the repository before each pack, so a publish never ships a stale bundle or a stale licence.

## 3. The formula

The formula `resources/homebrew/rattlebell.rb` takes two values of each release; Homebrew reads the version from the URL.

- `url`: `https://registry.npmjs.org/rattlebell/-/rattlebell-<version>.tgz`
- `sha256`: the SHA-256 of that tarball:

```sh
curl --fail --silent --location https://registry.npmjs.org/rattlebell/-/rattlebell-<version>.tgz | shasum -a 256
```

Copy the formula with both values to `Formula/rattlebell.rb` of the tap `homebrew-rattlebell`, push the tap, then check it with `brew upgrade rattlebell` and `brew test rattlebell`. The file here keeps its placeholder values; the tap holds the copy of the latest release.

## The licence

The repository is licensed under Apache-2.0. `LICENSE` and `NOTICE` stand at its root, and `license` in `apps/cli/package.json` and the `license` line of the formula name the SPDX id. The build copies both files into `apps/cli`, where git ignores them, so npm ships them beside the bundle.
