# Releasing the CLI

A tag is the whole release: it starts the workflow `Publish CLI`, `.github/workflows/publish-cli.yml`, which publishes `rattlebell` to npm, makes the release on GitHub with `bell` as one file for each system, points Nix and Scoop at it, and updates the Homebrew tap. The install script follows npm by itself, and mise the releases on GitHub. winget follows through a pull request [by hand](#winget). The publish by hand stays as the fallback.

## Once: the trusted publisher

npm takes the version from the workflow through trusted publishing, with no npm token stored anywhere. In the settings of the package `rattlebell` on npmjs.com, under Trusted Publisher, add a publisher of the kind GitHub Actions with these values:

| Field                | Value                 |
| -------------------- | --------------------- |
| Organization or user | `rattlebell`          |
| Repository           | `rattlebell`          |
| Workflow filename    | `publish-cli.yml`     |
| Environment name     | left empty            |
| Allowed actions      | `npm publish` checked |

A tag alone publishes, with no approval on npmjs.com behind it. npm trusts the file of the workflow on any branch and tag, so whoever may push to the repository may release `bell`.

npm expires a trusted publisher whose first publish does not come within 2 days of saving it. Push the first tag within 2 days; else delete the expired publisher and add it again.

npm edits no trusted publisher. When the repository is renamed on GitHub or moves to another owner, delete it and add it again with the new names; `repository.url` in `apps/cli/package.json` names the repository too and follows in the same change.

## Once: the token for the tap

The token GitHub gives a run reaches its own repository alone, so the workflow starts the update of [the tap](#3-the-tap) with a token of its own. Make a fine-grained personal access token with the resource owner `rattlebell`, the one repository `homebrew-rattlebell`, and the one permission Actions, read and write. Then save it as a secret of this repository; the command asks for the value:

```sh
gh secret set HOMEBREW_TAP_TOKEN --repo rattlebell/rattlebell
```

The token expires on the day you choose. Without a valid one, the job `homebrew-tap` fails, and the tap follows by its schedule.

## 1. The version and the changelog

Set `version` in `apps/cli/package.json` to the new version, and merge it into main through a pull request. `bell --version` prints this field.

In the same pull request, renew the digest in `reference` of `compilerImage` in `src/toolchain/compiler-image.ts`, the image in which `bell` runs the compiler in Docker; see [Build in Docker](../../docs/building.md#build-in-docker). Ask its registry for the manifests behind the tag:

```sh
curl -s -H 'Accept: application/vnd.oci.image.index.v1+json' https://gcr.io/v2/distroless/python3-debian13/manifests/latest
```

Take the `digest` of the entry whose `platform` is `linux` with the architecture `amd64`, never the digest of the index itself. When it differs from the pinned one, replace it, and run the three commands in an example on a Mac before the release. The image must keep Python 3.11 or later at `pythonPath`.

Check that the new image still reports the active CPU features that `src/toolchain/project-image.ts` reads before a download. With the new image reference in `$image`, the following command should print a line beginning with `x86.cpu_features.features[0x1].active[0x1]=0x`.

```sh
docker run --rm --platform linux/amd64 --network none --read-only \
  --entrypoint /lib64/ld-linux-x86-64.so.2 "$image" --list-diagnostics \
  | grep -F 'x86.cpu_features.features[0x1].active[0x1]='
```

Never delete a published version of `ghcr.io/rattlebell/checker`: a `bell` before 0.9.0 runs its `bell check` in Docker in the one it pins, and would fail.

Draw the terminal picture of the README anew, from the root of the repository, look at both files it writes into `.github/assets`, and commit them. It records a session of the real `bell`, so it needs the network and a machine that runs `bell check`:

```sh
node apps/cli/terminal-picture/draw.ts
```

Where the pictures show another version or another command than before, correct the `alt` text of the picture in `README.md` and `SESSION_TITLE` in `apps/cli/terminal-picture/session.ts` too, since both tell the session in words.

Last in that pull request, write the section of the version into `CHANGELOG.md`, from the root of the repository:

```sh
git fetch origin
node apps/cli/release/write-changelog.ts
```

It prints the section and puts it first in the file: a line for every pull request merged into `origin/main` whose title [the changelog](#the-changelog) reads and which `CHANGELOG.md` does not name yet. A line names its pull request by the `(#<number>)` that ends it. Edit the section where a release needs more words, such as the steps after a breaking change, and keep that ending of each line, by which the next run knows the pull request. Where one line takes up a second pull request, such as the fix of a feature the same release brings, drop the line of the second and end the first with both, as `(#12, #14)`: a pull request that no line names comes back with the next run. The heading of the section may go on after the version, such as with a date.

Where `CHANGELOG.md` already holds the section of the version, the script writes nothing: it prints what the file does not name yet, for you to copy into the section by hand, or says that the file names every pull request. So a pull request that merges after the run reaches the section through a second run, and else the section of the next version.

## 2. The publish

Push no tag for a `bell` that takes a key of a published `rattlebell.json` the registry in production does not know yet, such as `readme`. That registry refuses a manifest with a key it does not know, so every publish of a package that names the key would fail.

No pull request and no push to main runs a check, so the tag is the first to run them all. To find a fault before the tag, start the two that hold a publish back, and the build of [the binaries](#5-the-binaries), by hand on main:

```sh
gh workflow run ci.yml --ref main
gh workflow run docker-on-windows.yml --ref main
gh workflow run binaries.yml --ref main
```

On main, at the merged commit of the version, from the root of the repository:

```sh
git tag cli-v<version>
git push origin cli-v<version>
```

The tag starts a run of `Publish CLI` under Actions of the repository. Its jobs:

- `pack` runs `pnpm run check`, checks the tag, and packs the version.
- `ci` and `docker-on-windows` call the workflows `CI` and `Docker on Windows`, which test the commit of the tag.
- `install-script`, `nix`, and `wsl2` call the workflows of these names. They also rest on what is published already, so they hold nothing back.
- `binaries` calls the workflow `Binaries`, `.github/workflows/binaries.yml`, which builds and checks [the binaries](#5-the-binaries), writes `SHA256SUMS`, and attests the archives.
- `npm` publishes the package of `pack`.
- `github-release` makes the release `bell <version>` on GitHub, with the section of the version in `CHANGELOG.md` as its text, and attaches the archives and `SHA256SUMS`.
- `package-manifests` writes what [the package managers](#6-the-package-managers) read of the release.
- `package-managers` waits until npm serves the package, and commits those files to `packaging` on main.
- `homebrew-tap` waits until npm serves the version, and starts the update of [the tap](#3-the-tap).

A failure in `ci` or `docker-on-windows`, or of the binary of one system, holds the whole publish back: nothing reaches npm before all of them pass. The last three jobs hold nothing back.

When a job after `pack` fails, run it again through "Re-run failed jobs". Where a check or a binary fails because of the code, that does not help: delete the tag, fix the code through a pull request, and tag its merged commit. Once npm holds the version, "Re-run all jobs" ends at the check of the tag.

A version with a prerelease part, such as `0.2.0-beta.1`, takes the dist-tag `next`; every other version takes `latest`, which npm installs when no version is named. On GitHub, the first is marked as a prerelease, and the other as the latest release.

The run fails before it packs anything when:

- the tag names another version than `version` in `apps/cli/package.json` at its commit: delete the tag, and tag the commit that holds the version;
- the commit of the tag is not part of main: tag the merged commit on main;
- the version is not written as semver prints it, such as `v0.2.0` or `0.2.0+build.1`: npm publishes neither a leading v nor build metadata, so the version and its tag leave both out;
- `CHANGELOG.md` holds no section of the version: delete the tag, write the section through a pull request, and tag its merged commit;
- npm already holds the version: raise the version through a pull request and tag anew, since nothing publishes over a version npm holds.

For a stable release, `pack` also checks that the version is newer than `latest` on npm. The job `npm` checks that `latest` still has the same value just before publishing, including on a rerun of that job alone. If npm cannot give the version, try again when it answers. If `latest` changed, rerun all jobs only for a newer version.

Push one tag at a time. One publish runs at a time, and GitHub keeps one more run waiting. A later tag cancels the waiting run. Leave a cancelled stable release alone if npm already has a newer one.

Until the trusted publisher stands, the publish fails: the workflow holds no token to fall back on.

### By hand

When the workflow cannot run, publish from a machine: on main, with a clean tree at the merged commit, from the root of the repository:

```sh
pnpm login
pnpm --filter rattlebell publish --dry-run
pnpm --filter rattlebell publish
```

`pnpm login` runs once per machine. The dry run lists the files of the package: `package.json`, `README.md`, and what `files` of `apps/cli/package.json` names; nothing else.

Then push the tag of the version, whose run ends at its check, since npm holds the version. Build the binaries for the pushed tag, which attests them too; `gh auth login` runs once per machine:

```sh
gh workflow run binaries.yml --ref cli-v<version>
gh run list --workflow binaries.yml --branch cli-v<version>
```

The list names the id of the run. Once it passed, download its files, make the release on GitHub with them, and once npm serves the version, start the update of the tap:

```sh
gh run watch <run id> --exit-status &&
  gh run download <run id> --name binaries --dir /tmp/bell-<version>
node apps/cli/release/print-changelog-section.ts <version> > /tmp/release-notes.md &&
  gh release create cli-v<version> /tmp/bell-<version>/* --verify-tag --latest --title 'bell <version>' --notes-file /tmp/release-notes.md
gh workflow run update-formula.yml --repo rattlebell/homebrew-rattlebell --field version=<version>
```

Last, write the files of [the package managers](#6-the-package-managers), and merge them into main through a pull request:

```sh
(cd /tmp/bell-<version> && npm pack rattlebell@<version> && sha256sum rattlebell-<version>.tgz >> SHA256SUMS)
node apps/cli/release/write-package-manifests.ts <version> /tmp/bell-<version>/SHA256SUMS packaging
```

A prerelease takes `--tag next` at its publish and `--prerelease` in place of `--latest`, and never the update of the tap or of the package managers. Make no release without the binaries: `releases/latest/download/<file>` is the address the docs give for each, and it reads the latest release alone.

### With pnpm

Both ways publish with pnpm, never with `npm publish`:

- pnpm rewrites the `workspace:*` ranges of the dev dependencies into versions; npm leaves them in the published manifest, where nothing outside the workspace resolves them.
- On a machine, pnpm refuses a publish from a dirty tree and from a branch other than main. The workflow leaves these checks out, because a tag is checked out on no branch, and its check of the tag holds the commit to main.

The script `prepack` bundles `dist/bell.mjs` anew, copies `LICENSE` and `NOTICE` from the root of the repository, and writes `THIRD-PARTY-NOTICES` before each pack, so a publish never ships a stale bundle or a stale licence.

## 3. The tap

The workflow `Update formula` of the Homebrew tap `homebrew-rattlebell` points `Formula/rattlebell.rb` at the latest release, installs and tests the formula on macOS and Linux, and commits it. A prerelease never reaches the tap.

The job `homebrew-tap` starts that workflow. Its hourly schedule is the fallback, and GitHub may run it hours late. Check a release with `brew upgrade rattlebell` and `brew test rattlebell`.

## 4. The install scripts

`install.sh`, which the website serves as `https://rattlebell.com/install`, and `install.ps1`, its counterpart for Windows, which the website serves as `https://rattlebell.com/install.ps1`, ask npm for the latest release each time they run, so a release needs no step for them. A change of a script itself reaches users with the next deploy of the website that takes the commit.

The website has to serve `/install.ps1` before a release of `bell` or a deploy of `install.sh` or the docs names it: on Windows, the update notice of `bell` and its error for an unsupported Node.js print that address, and so do `install.sh` and [Install the CLI](../../docs/install-the-cli.md#powershell). The two READMEs, which GitHub shows from the merge on, name npm alone for Windows until the address answers.

Both scripts pin the Node.js they install. When `.tool-versions` moves to another Node.js, change both in the same pull request, with the lines of the same archives in `https://nodejs.org/dist/v<version>/SHASUMS256.txt`: `NODE_VERSION` and `NODE_CHECKSUMS` in `install.sh`, `$nodeVersion` and `$nodeChecksum` in `install.ps1`. The workflow `Install script`, `.github/workflows/install-script.yml`, fails while they differ, and runs the scripts on macOS, Linux, and Windows. It runs for a tag, once a week, and by hand: `gh workflow run install-script.yml --ref <branch>`.

## 5. The binaries

`build:binary` makes `bell` one file as a [single executable application](https://nodejs.org/docs/latest-v24.x/api/single-executable-applications.html) of Node.js: it holds the bundle and the Node.js that `.tool-versions` pins. `check:binary` unpacks the archive and holds its output to that of the npm bundle. The workflow `Binaries` runs both on each of the five systems, for a release and for a start by hand, `gh workflow run binaries.yml --ref <branch>`.

`bun build --compile` was the other way. Both binaries ran `install`, `add`, and `check` like the npm package, but the one of Bun 1.4.5 runs `bell` on another runtime: `bell pack` gave a tarball of another integrity, and four specs failed. The one of Node.js runs on what the npm package runs on, starts about as fast, and its archive is smaller.

When `.tool-versions` moves to another Node.js, watch the job on `macos-15-intel`, by a start by hand. Node.js skips its own tests of the feature on Intel Macs. The program goes into a segment of its own, whose load command needs 152 bytes of free room in the header of the executable. A Node.js without that room gives a `bell` that crashes at its start, as the Intel build of 24.24.0 would, and the job fails: stay with a Node.js whose job passes.

## 6. The package managers

`write-package-manifests.ts` writes every file a package manager reads of a release into `packaging`, from the version and the checksums of the release, so nobody copies a hash. The release commits them to main itself. When the job `package-managers` fails, main keeps the files of the release before, which still install; run it again through "Re-run failed jobs". It fails on purpose when a newer release came out since.

`check:package-managers` installs and updates the archive of `build:binary` through the real mise, Scoop, and winget, from a stand-in of the release on the same machine. It cannot try `winget upgrade`, which finds only what came from a source of winget. The workflow `Binaries` runs it on each system for a start by hand, and never for a tag, so no package manager holds a publish back.

### Nix

`flake.nix` builds the npm package that `packaging/nix/release.json` names. It takes neither the binary, which would need a patch on NixOS, nor the sources, whose build would start code no release holds.

A release needs no step. `flake.lock` pins nixpkgs, and with it the Node.js that runs `bell`; renew it now and then through a pull request, and check its branch with the workflow `Nix`, `.github/workflows/nix.yml`:

```sh
nix flake update
gh workflow run nix.yml --ref <branch>
```

### Scoop

People install `packaging/scoop/rattlebell.json` by its address on main, and `scoop update` reads it there again, so a release needs no step.

A bucket is better a repository of its own than a folder here: `scoop update` clones a bucket whole and prints each of its new commits, which here are all of the development. Such a bucket copies the file from main on a schedule. The file carries `checkver` and `autoupdate` for a bucket that renews its manifests itself, such as the ones of ScoopInstaller.

### mise

mise reads the releases on GitHub itself, so nothing here is written for it. It knows a release of `bell` by the prefix `cli-v` of its tag, and the archives by the system in their names: keep both.

### winget

winget takes a version through a pull request to [microsoft/winget-pkgs](https://github.com/microsoft/winget-pkgs). Copy the three files of `packaging/winget` into `manifests/r/rattlebell/rattlebell/<version>/` of a fork, and check them on Windows before you open it:

```powershell
winget settings --enable LocalManifestFiles
winget validate --manifest manifests/r/rattlebell/rattlebell/<version>
winget install --manifest manifests/r/rattlebell/rattlebell/<version>
```

`winget settings` needs an administrator, once per machine. One pull request holds one version.

## The changelog

`CHANGELOG.md` lists what a user of `bell` notices, release by release, and ships in the package. The script follows the first parents of `origin/main`. It reads the title from a GitHub merge commit or from a commit whose subject ends in `(#123)`. Where several commits name the same pull request, it takes the newest title that belongs in the changelog.

Where a rebase left no number, add the full id on main of the commit that carries the title and the pull request number to `rebasedPullRequestNumbers` in [changelog.ts](release/changelog.ts). The id before the rebase may differ. The script can then find it offline, including when a release left the change for a later one.

A title has the form `<type>(<scope>): <summary>` with exactly one scope, and `node apps/cli/release/check-pull-request-title.ts '<title>'` refuses any other. No workflow runs it, so look at the title before you merge; `release/pull-request-title.ts` holds the form and its types. The scope `cli` says that a user of `bell` notices the change, wherever its code lies: a fix in `packages/archive` that a user notices is `fix(cli): ...`. Work on the CLI that no user notices takes a type the changelog does not read, such as `refactor(cli): ...`; `release/changelog.ts` holds which types it reads and the heading of each. A `!` before the colon puts a title of the scope `cli` under the breaking changes, whatever its type.

GitHub proposes `Revert "..."` as the title of a revert, which that check refuses: write it as `revert(<scope>): ...`, or, where a user of `bell` notices the revert, as the `fix(cli): ...` or `feat(cli): ...` that says what changes for them.

## The licence

The repository is licensed under Apache-2.0. `LICENSE` and `NOTICE` stand at its root, and `license` in `apps/cli/package.json` and the `license` line of the formula in the tap name the SPDX id. The build copies both files into `apps/cli`, where git ignores them, so npm ships them beside the bundle.

The bundle holds the code of other packages, so the build also writes `THIRD-PARTY-NOTICES` into `apps/cli`, ignored by git too: the name, the version, the licence id, and the licence text of each package the bundle holds. It reads them from the metafile of esbuild and from the source map of a prebundle such as the one of `tar`. A package that ships no licence file takes its notice from `packages/release/src/pinned-notices.ts`. The build fails without writing the file when a bundled package has no notice, or declares a dependency the bundle does not show.

The archive of a binary holds the same three files, and the licence of the Node.js in it as `LICENSE-node`.
