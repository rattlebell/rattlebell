# Releasing the CLI

A release of `rattlebell` to npm, which the Homebrew tap and the install script follow by themselves. A tag publishes to npm through the workflow `Publish CLI`, `.github/workflows/publish-cli.yml`; the publish by hand stays as the fallback.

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

## 1. The version and the changelog

Set `version` in `apps/cli/package.json` to the new version, and merge it into main through a pull request. `bell --version` prints this field.

When a command was added, removed, or its summary changed, the table of `README.md` follows `bell --help` in the same pull request, since npm shows the README and cannot run the CLI.

In the same pull request, renew the digest of each image in the table below. Renew the checker image when a newer version of the [platform checker](../../docs/platform-checker.md) is published. Run this command with the image and tag of a row. It names a digest beside `Platform: linux/amd64`; take that digest, never the digest of the index above it:

```sh
docker buildx imagetools inspect <image>:<tag>
```

| Serves                                                    | Constant                                                            | Image and tag                                                        | Run on a Mac before the release, when the digest changed |
| --------------------------------------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------- |
| [Build in Docker](../../docs/building.md#build-in-docker) | `COMPILER_CONTAINER_IMAGE` in `src/toolchain/compiler/container.ts` | `gcr.io/distroless/static-debian13:latest`                           | `bell build` of an example                               |
| [Check in Docker](../../docs/checking.md#check-in-docker) | `BAZEL_CONTAINER_IMAGE` in `src/toolchain/bazel/container-plan.ts`  | `ghcr.io/rattlebell/checker:<version>`, the newest published version | `bell check` of an example                               |

When a digest differs from the pinned one, replace the constant of its row, then run the command of its row on a Mac before the release. Never delete a version of the checker image a released CLI pins: every `bell check` in Docker of that CLI would fail.

Last in that pull request, write the section of the version into `CHANGELOG.md`, from the root of the repository:

```sh
git fetch origin
node apps/cli/release/write-changelog.ts
```

It prints the section and puts it first in the file: a line for every pull request merged into `origin/main` whose title [the changelog](#the-changelog) reads and which `CHANGELOG.md` does not name yet. A line names its pull request by the `(#<number>)` that ends it. Edit the section where a release needs more words, such as the steps after a breaking change, and keep that ending of each line, by which the next run knows the pull request. Where one line takes up a second pull request, such as the fix of a feature the same release brings, drop the line of the second and end the first with both, as `(#12, #14)`: a pull request that no line names comes back with the next run. The heading of the section may go on after the version, such as with a date.

Where `CHANGELOG.md` already holds the section of the version, the script writes nothing: it prints what the file does not name yet, for you to copy into the section by hand, or says that the file names every pull request. So a pull request that merges after the run reaches the section through a second run, and else the section of the next version.

## 2. The publish

On main, at the merged commit of the version, from the root of the repository:

```sh
git tag cli-v<version>
git push origin cli-v<version>
```

The tag starts a run of `Publish CLI` under Actions of the repository. It runs `pnpm run check`, checks the tag, and stages the version. Then approve the stage at the same commit, from a machine logged in with `pnpm login` and `gh auth login`:

```sh
node apps/cli/release/approve-stage.ts
```

The script opens the picker of `pnpm stage approve`, waits until npm serves the version, and starts the update of [the tap](#3-the-tap). When you approved the stage on npmjs.com under Staged Packages, run it all the same: it then only starts the update.

A version with a prerelease part, such as `0.2.0-beta.1`, takes the dist-tag `next`; every other version takes `latest`, which npm installs when no version is named.

The run fails before it packs anything when:

- the tag names another version than `version` in `apps/cli/package.json` at its commit: delete the tag, and tag the commit that holds the version;
- the commit of the tag is not part of main: tag the merged commit on main;
- the version is not written as semver prints it, such as `v0.2.0` or `0.2.0+build.1`: npm publishes neither a leading v nor build metadata, so the version and its tag leave both out;
- `CHANGELOG.md` holds no section of the version: delete the tag, write the section through a pull request, and tag its merged commit;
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

`pnpm login` runs once per machine. The dry run lists the files of the package: `package.json`, `README.md`, and what `files` of `apps/cli/package.json` names; nothing else.

### With pnpm

Both ways publish with pnpm, never with `npm publish`:

- pnpm rewrites the `workspace:*` ranges of the dev dependencies into versions; npm leaves them in the published manifest, where nothing outside the workspace resolves them.
- pnpm refuses a publish from a dirty tree, and on a machine from a branch other than main.

The script `prepack` bundles `dist/bell.mjs` anew, copies `LICENSE` and `NOTICE` from the root of the repository, and writes `THIRD-PARTY-NOTICES` before each pack, so a publish never ships a stale bundle or a stale licence.

## 3. The tap

The Homebrew tap `homebrew-rattlebell` takes each release from npm by itself. Its workflow `Update formula` points `Formula/rattlebell.rb` at the latest release, installs and tests the formula on macOS and Linux, and commits it. A prerelease never reaches the tap.

`approve-stage.ts` starts that workflow. Its hourly schedule is the fallback for a release approved without the script, and GitHub may run it hours late. Check a release with `brew upgrade rattlebell` and `brew test rattlebell`.

## 4. The install script

`install.sh`, which the website serves as `https://rattlebell.com/install`, asks npm for the latest release each time it runs, so a release needs no step for it. A change of the script itself reaches users with the next deploy of the website that takes the commit.

The script pins the Node.js it installs. When `.tool-versions` moves to another Node.js, set `NODE_VERSION` in the same pull request, and replace `NODE_CHECKSUMS` with the lines of the same archives in `https://nodejs.org/dist/v<version>/SHASUMS256.txt`. The workflow `Install script`, `.github/workflows/install-script.yml`, fails while they differ, and runs the script on macOS and Linux.

## The changelog

`CHANGELOG.md` lists what a user of `bell` notices, release by release, and ships in the package. Its lines are the titles of the merged pull requests, which every merge commit on main carries, so nobody writes a line per pull request.

A title has the form `<type>(<scope>): <summary>` with exactly one scope, and the workflow `Pull request title`, `.github/workflows/pull-request-title.yml`, refuses any other; `release/pull-request-title.ts` holds the form and its types. The scope `cli` says that a user of `bell` notices the change, wherever its code lies: a fix in `packages/archive` that a user notices is `fix(cli): ...`. Work on the CLI that no user notices takes a type the changelog does not read, such as `refactor(cli): ...`; `release/changelog.ts` holds which types it reads and the heading of each. A `!` before the colon puts a title of the scope `cli` under the breaking changes, whatever its type.

GitHub proposes `Revert "..."` as the title of a revert, which the workflow refuses: write it as `revert(<scope>): ...`, or, where a user of `bell` notices the revert, as the `fix(cli): ...` or `feat(cli): ...` that says what changes for them.

## The licence

The repository is licensed under Apache-2.0. `LICENSE` and `NOTICE` stand at its root, and `license` in `apps/cli/package.json` and the `license` line of the formula in the tap name the SPDX id. The build copies both files into `apps/cli`, where git ignores them, so npm ships them beside the bundle.

The bundle holds the code of other packages, so the build also writes `THIRD-PARTY-NOTICES` into `apps/cli`, ignored by git too: the name, the version, the licence id, and the licence text of each package the bundle holds. It reads them from the metafile of esbuild and from the source map of a prebundle such as the one of `tar`. A package that ships no licence file takes its notice from `packages/release/src/pinned-notices.ts`. The build fails without writing the file when a bundled package has no notice, or declares a dependency the bundle does not show.
